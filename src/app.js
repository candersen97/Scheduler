import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tx } from './db.js';
import { computeBest, datesInRange, daysBetween, isValidDate } from './scheduling.js';
import { finalEmail, inviteEmail, signInEmail } from './mailer.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MAX_RANGE_DAYS = 366;
const MAX_INVITES = 500;
const SIGNIN_LINK_MINUTES = 60;
const SESSION_IDLE_DAYS = 365;
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

const randomId = (bytes) => crypto.randomBytes(bytes).toString('base64url');
const hash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const clean = (s, max) => String(s ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const cleanText = (s, max) => String(s ?? '').trim().slice(0, max);
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function normalizeEmail(raw) {
  const email = String(raw ?? '').trim().toLowerCase();
  if (!email) return '';
  if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, `"${email}" doesn't look like an email address.`);
  return email;
}

function normalizeEmails(list) {
  if (!Array.isArray(list)) return [];
  const out = [...new Set(list.map(normalizeEmail).filter(Boolean))];
  if (out.length > MAX_INVITES) throw new HttpError(400, `You can invite up to ${MAX_INVITES} people at once.`);
  return out;
}

/** A small in-memory limiter so the sign-in form can't be used to flood someone's inbox. */
function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= max) return false;
    list.push(now);
    hits.set(key, list);
    if (hits.size > 10000) hits.clear();
    return true;
  };
}

export function createApp({ db, mailer, env = process.env }) {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '200kb' }));

  const baseUrl = (req) => (env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const eventLink = (req, id, invite) => `${baseUrl(req)}/e/${id}${invite ? `?i=${invite}` : ''}`;
  const perEmail = limiter(5, 60 * 60 * 1000);
  const perIp = limiter(30, 60 * 60 * 1000);

  // ---------- statements ----------
  const q = {
    // events and answers
    event: db.prepare('SELECT * FROM events WHERE id = ?'),
    participants: db.prepare('SELECT id, name, email, created_at FROM participants WHERE event_id = ? ORDER BY created_at, id'),
    participant: db.prepare('SELECT * FROM participants WHERE id = ? AND event_id = ?'),
    participantByName: db.prepare('SELECT * FROM participants WHERE event_id = ? AND name = ? COLLATE NOCASE'),
    insertParticipant: db.prepare('INSERT INTO participants (event_id, name, token, email) VALUES (?, ?, ?, ?)'),
    setParticipantEmail: db.prepare('UPDATE participants SET email = COALESCE(email, ?) WHERE id = ?'),
    availability: db.prepare(`SELECT a.participant_id, a.date, a.note FROM availability a
      JOIN participants p ON p.id = a.participant_id WHERE p.event_id = ? ORDER BY a.date`),
    upsertDay: db.prepare(`INSERT INTO availability (participant_id, date, note) VALUES (?, ?, ?)
      ON CONFLICT (participant_id, date) DO UPDATE SET note = excluded.note, updated_at = datetime('now')`),
    deleteDay: db.prepare('DELETE FROM availability WHERE participant_id = ? AND date = ?'),
    invites: db.prepare(`SELECT i.*, c.name AS contact_name FROM invites i
      JOIN events e ON e.id = i.event_id
      LEFT JOIN contacts c ON c.circle_id = e.circle_id AND c.email = i.email
      WHERE i.event_id = ? ORDER BY i.id`),
    inviteByToken: db.prepare('SELECT * FROM invites WHERE event_id = ? AND token = ?'),
    insertInvite: db.prepare('INSERT OR IGNORE INTO invites (event_id, email, token) VALUES (?, ?, ?)'),
    inviteByEmail: db.prepare('SELECT * FROM invites WHERE event_id = ? AND email = ?'),
    linkInvite: db.prepare('UPDATE invites SET participant_id = ? WHERE id = ? AND participant_id IS NULL'),
    markSent: db.prepare("UPDATE invites SET sent_at = datetime('now') WHERE id = ?"),
    logEmail: db.prepare('INSERT INTO email_log (event_id, kind, to_email, subject, status, error) VALUES (?, ?, ?, ?, ?, ?)'),

    // organizers and sign-in
    organizer: db.prepare('SELECT id, email, name FROM organizers WHERE id = ?'),
    organizerByEmail: db.prepare('SELECT id, email, name FROM organizers WHERE email = ?'),
    insertOrganizer: db.prepare('INSERT INTO organizers (email, name) VALUES (?, ?)'),
    setOrganizerName: db.prepare('UPDATE organizers SET name = ? WHERE id = ?'),
    insertLink: db.prepare("INSERT INTO login_links (token_hash, organizer_id, expires_at) VALUES (?, ?, datetime('now', ?))"),
    useLink: db.prepare(`UPDATE login_links SET used_at = datetime('now')
      WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now') RETURNING organizer_id`),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, organizer_id) VALUES (?, ?)'),
    session: db.prepare(`SELECT s.organizer_id, s.last_used_at FROM sessions s
      WHERE s.token_hash = ? AND s.last_used_at > datetime('now', '-${SESSION_IDLE_DAYS} days')`),
    touchSession: db.prepare("UPDATE sessions SET last_used_at = datetime('now') WHERE token_hash = ? AND last_used_at < datetime('now', '-1 hour')"),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),

    // circles
    circle: db.prepare('SELECT * FROM circles WHERE id = ?'),
    isMember: db.prepare('SELECT 1 FROM circle_organizers WHERE circle_id = ? AND organizer_id = ?'),
    myCircles: db.prepare(`SELECT c.id, c.name,
        (SELECT COUNT(*) FROM events e WHERE e.circle_id = c.id) AS event_count,
        (SELECT COUNT(*) FROM contacts k WHERE k.circle_id = c.id) AS contact_count
      FROM circles c JOIN circle_organizers co ON co.circle_id = c.id
      WHERE co.organizer_id = ? ORDER BY c.name COLLATE NOCASE`),
    circleOrganizers: db.prepare(`SELECT o.id, o.email, o.name FROM organizers o
      JOIN circle_organizers co ON co.organizer_id = o.id WHERE co.circle_id = ? ORDER BY co.added_at`),
    addOrganizer: db.prepare('INSERT OR IGNORE INTO circle_organizers (circle_id, organizer_id) VALUES (?, ?)'),
    removeOrganizer: db.prepare('DELETE FROM circle_organizers WHERE circle_id = ? AND organizer_id = ?'),
    circleEvents: db.prepare(`SELECT e.id, e.title, e.start_date, e.end_date, e.final_date, e.created_at,
        (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id) AS responses,
        (SELECT COUNT(*) FROM invites i WHERE i.event_id = e.id) AS invited
      FROM events e WHERE e.circle_id = ? ORDER BY e.created_at DESC`),

    // address book and groups (always scoped to a circle)
    contacts: db.prepare('SELECT id, email, name FROM contacts WHERE circle_id = ? ORDER BY COALESCE(name, email) COLLATE NOCASE'),
    contact: db.prepare('SELECT * FROM contacts WHERE id = ? AND circle_id = ?'),
    contactByEmail: db.prepare('SELECT * FROM contacts WHERE circle_id = ? AND email = ?'),
    // Fills in a name only when we don't have one, so guests can't overwrite the organizer's names.
    upsertContact: db.prepare(`INSERT INTO contacts (circle_id, email, name) VALUES (?, ?, NULLIF(?, ''))
      ON CONFLICT (circle_id, email) DO UPDATE SET name = COALESCE(contacts.name, excluded.name)`),
    setContactName: db.prepare('UPDATE contacts SET name = NULLIF(?, \'\') WHERE id = ? AND circle_id = ?'),
    deleteContact: db.prepare('DELETE FROM contacts WHERE id = ? AND circle_id = ?'),
    groups: db.prepare('SELECT id, name FROM groups WHERE circle_id = ? ORDER BY name COLLATE NOCASE'),
    group: db.prepare('SELECT * FROM groups WHERE id = ? AND circle_id = ?'),
    insertGroup: db.prepare('INSERT INTO groups (circle_id, name) VALUES (?, ?)'),
    renameGroup: db.prepare('UPDATE groups SET name = ? WHERE id = ? AND circle_id = ?'),
    deleteGroup: db.prepare('DELETE FROM groups WHERE id = ? AND circle_id = ?'),
    memberships: db.prepare(`SELECT gm.group_id, gm.contact_id FROM group_members gm
      JOIN groups g ON g.id = gm.group_id WHERE g.circle_id = ?`),
    clearMemberships: db.prepare('DELETE FROM group_members WHERE contact_id = ?'),
    addMembership: db.prepare('INSERT OR IGNORE INTO group_members (group_id, contact_id) VALUES (?, ?)'),
  };

  // ---------- auth ----------
  function sessionToken(req) {
    const m = String(req.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
    return m ? m[1] : null;
  }

  function currentOrganizer(req) {
    if (req._organizer !== undefined) return req._organizer;
    const token = sessionToken(req);
    const s = token ? q.session.get(hash(token)) : null;
    if (s) q.touchSession.run(hash(token));
    req._organizer = s ? q.organizer.get(s.organizer_id) : null;
    return req._organizer;
  }

  function requireOrganizer(req) {
    const o = currentOrganizer(req);
    if (!o) throw new HttpError(401, 'Please sign in.');
    return o;
  }

  function requireCircle(req, circleId = req.params.cid) {
    const o = requireOrganizer(req);
    const circle = q.circle.get(circleId);
    if (!circle || !q.isMember.get(circle.id, o.id)) throw new HttpError(404, "That circle doesn't exist, or you're not one of its organizers.");
    return { organizer: o, circle };
  }

  /** Organizers of the event's circle can manage it; so can anyone holding an old-style organizer link. */
  function canManage(req, ev) {
    if (req.get('x-admin-key') && safeEqual(req.get('x-admin-key'), ev.admin_key)) return true;
    const o = currentOrganizer(req);
    return Boolean(o && ev.circle_id && q.isMember.get(ev.circle_id, o.id));
  }

  function requireAdmin(req, ev) {
    if (!canManage(req, ev)) {
      throw new HttpError(currentOrganizer(req) ? 403 : 401,
        currentOrganizer(req) ? "You're not an organizer of this event's circle." : 'Sign in as an organizer to manage this event.');
    }
  }

  function startSession(organizerId) {
    const token = randomId(32);
    q.insertSession.run(hash(token), organizerId);
    return token;
  }

  async function sendSignInLink(req, organizer, extra = {}) {
    const token = randomId(32);
    q.insertLink.run(hash(token), organizer.id, `+${SIGNIN_LINK_MINUTES} minutes`);
    const link = `${baseUrl(req)}/signin#t=${token}`;
    return deliver(null, 'signin', organizer.email, signInEmail({ link, ...extra }));
  }

  function findOrCreateOrganizer(email, name) {
    let o = q.organizerByEmail.get(email);
    if (!o) {
      q.insertOrganizer.run(email, name || null);
      o = q.organizerByEmail.get(email);
    } else if (!o.name && name) {
      q.setOrganizerName.run(name, o.id);
      o.name = name;
    }
    return o;
  }

  // ---------- event helpers ----------
  function loadEvent(id) {
    const ev = q.event.get(id);
    if (!ev) throw new HttpError(404, 'That event could not be found. Check the link?');
    return ev;
  }

  function requireParticipant(req, ev) {
    const p = q.participant.get(Number(req.params.pid), ev.id);
    if (!p || !safeEqual(req.get('x-participant-token'), p.token)) {
      throw new HttpError(403, 'You can only change your own days. Try choosing your name again.');
    }
    return p;
  }

  function publicState(ev) {
    const dates = datesInRange(ev.start_date, ev.end_date);
    const people = q.participants.all(ev.id);
    const avail = q.availability.all(ev.id);
    const byPerson = new Map(people.map((p) => [p.id, {}]));
    for (const a of avail) byPerson.get(a.participant_id)[a.date] = a.note;
    const invites = q.invites.all(ev.id);
    return {
      event: {
        id: ev.id,
        circleId: ev.circle_id,
        title: ev.title,
        description: ev.description,
        startDate: ev.start_date,
        endDate: ev.end_date,
        creatorName: ev.creator_name,
        finalDate: ev.final_date,
        finalMessage: ev.final_message,
        finalizedAt: ev.finalized_at,
      },
      dates,
      participants: people.map((p) => ({ id: p.id, name: p.name, days: byPerson.get(p.id) })),
      best: computeBest(dates, people, avail),
      invitedCount: invites.length,
      awaitingCount: invites.filter((i) => !i.participant_id).length,
    };
  }

  async function deliver(eventId, kind, to, message) {
    try {
      const status = await mailer.send({ to, ...message });
      q.logEmail.run(eventId, kind, to, message.subject, status, null);
      return { to, status };
    } catch (err) {
      console.error(`Email to ${to} failed: ${err.message || err}`);
      q.logEmail.run(eventId, kind, to, message.subject, 'failed', String(err.message || err));
      return { to, status: 'failed', error: String(err.message || err) };
    }
  }

  async function sendInvites(req, ev, emails) {
    const results = [];
    // Small batches keep big families from tripping SMTP rate limits.
    for (let i = 0; i < emails.length; i += 10) {
      const batch = emails.slice(i, i + 10).map(async (email) => {
        const inv = q.inviteByEmail.get(ev.id, email);
        const r = await deliver(ev.id, 'invite', email, inviteEmail({ event: ev, link: eventLink(req, ev.id, inv.token) }));
        if (r.status !== 'failed') q.markSent.run(inv.id);
        return r;
      });
      results.push(...(await Promise.all(batch)));
    }
    return summarize(results);
  }

  function summarize(results) {
    return {
      sent: results.filter((r) => r.status === 'sent').length,
      logged: results.filter((r) => r.status === 'logged').length,
      failed: results.filter((r) => r.status === 'failed').map((r) => ({ to: r.to, error: r.error })),
    };
  }

  function addInvites(ev, emails) {
    return tx(db, () => {
      const added = [];
      for (const email of emails) {
        q.upsertContact.run(ev.circle_id, email, '');
        if (q.insertInvite.run(ev.id, email, randomId(12)).changes) added.push(email);
      }
      return added;
    });
  }

  function circleState(circle) {
    const groupIdsByContact = new Map();
    for (const m of q.memberships.all(circle.id)) {
      if (!groupIdsByContact.has(m.contact_id)) groupIdsByContact.set(m.contact_id, []);
      groupIdsByContact.get(m.contact_id).push(m.group_id);
    }
    return {
      circle: { id: circle.id, name: circle.name },
      organizers: q.circleOrganizers.all(circle.id),
      groups: q.groups.all(circle.id),
      contacts: q.contacts.all(circle.id).map((c) => ({ ...c, groupIds: groupIdsByContact.get(c.id) || [] })),
      events: q.circleEvents.all(circle.id).map((e) => ({
        id: e.id, title: e.title, startDate: e.start_date, endDate: e.end_date, finalDate: e.final_date,
        responses: e.responses, invited: e.invited, createdAt: e.created_at,
      })),
    };
  }

  function setGroups(circleId, contactId, groupIds) {
    if (!Array.isArray(groupIds)) return;
    q.clearMemberships.run(contactId);
    for (const gid of groupIds) {
      if (q.group.get(Number(gid), circleId)) q.addMembership.run(Number(gid), contactId);
    }
  }

  const route = (fn) => (req, res, next) => (async () => fn(req, res))().catch(next);

  // ---------- config ----------
  app.get('/api/config', (req, res) => {
    res.json({ passcodeRequired: Boolean(env.ORGANIZER_PASSCODE), mailConfigured: mailer.configured });
  });

  // ---------- sign-in (emailed links, no passwords) ----------
  app.post('/api/auth/request', route(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!email) throw new HttpError(400, 'Enter your email address.');
    if (!perEmail(email) || !perIp(req.ip)) throw new HttpError(429, 'Too many sign-in emails. Please wait a while and try again.');
    const o = q.organizerByEmail.get(email);
    // Same answer either way, so the form can't be used to find out who organizes here.
    if (o) await sendSignInLink(req, o);
    res.json({ ok: true });
  }));

  app.post('/api/auth/verify', route((req, res) => {
    const row = q.useLink.get(hash(req.body?.token));
    if (!row) throw new HttpError(400, 'That sign-in link has expired or was already used. Enter your email to get a new one.');
    res.json({ session: startSession(row.organizer_id), organizer: q.organizer.get(row.organizer_id) });
  }));

  app.post('/api/auth/signout', route((req, res) => {
    const token = sessionToken(req);
    if (token) q.deleteSession.run(hash(token));
    res.json({ ok: true });
  }));

  app.get('/api/me', route((req, res) => {
    const o = requireOrganizer(req);
    res.json({
      organizer: o,
      circles: q.myCircles.all(o.id).map((c) => ({ id: c.id, name: c.name, eventCount: c.event_count, contactCount: c.contact_count })),
    });
  }));

  app.patch('/api/me', route((req, res) => {
    const o = requireOrganizer(req);
    const name = clean(req.body?.name, 60);
    if (!name) throw new HttpError(400, 'Enter your name.');
    q.setOrganizerName.run(name, o.id);
    res.json({ organizer: q.organizer.get(o.id) });
  }));

  // ---------- circles ----------
  app.post('/api/circles', route(async (req, res) => {
    if (env.ORGANIZER_PASSCODE && !safeEqual(req.body?.passcode, env.ORGANIZER_PASSCODE)) {
      throw new HttpError(401, "That passcode isn't right. Ask whoever runs this site for it.");
    }
    const name = clean(req.body?.name, 80);
    if (!name) throw new HttpError(400, 'Give your circle a name, like "Andersen family".');
    let organizer = currentOrganizer(req);
    let session = null;
    let signInSent = false;
    if (!organizer) {
      const email = normalizeEmail(req.body?.email);
      const yourName = clean(req.body?.yourName, 60);
      if (!yourName) throw new HttpError(400, 'Enter your name.');
      if (!email) throw new HttpError(400, 'Enter your email address. It is how you sign in later.');
      const existing = q.organizerByEmail.get(email);
      organizer = findOrCreateOrganizer(email, yourName);
      // A brand-new organizer is signed in straight away. An existing one must
      // use the emailed link, so nobody can sign in as someone else.
      if (existing) signInSent = true;
      else session = startSession(organizer.id);
    }
    const id = randomId(6);
    tx(db, () => {
      db.prepare('INSERT INTO circles (id, name) VALUES (?, ?)').run(id, name);
      q.addOrganizer.run(id, organizer.id);
    });
    if (signInSent) await sendSignInLink(req, organizer);
    res.status(201).json({ id, session, signInSent });
  }));

  app.get('/api/circles/:cid', route((req, res) => {
    const { circle } = requireCircle(req);
    res.json({ ...circleState(circle), mailConfigured: mailer.configured });
  }));

  app.patch('/api/circles/:cid', route((req, res) => {
    const { circle } = requireCircle(req);
    const name = clean(req.body?.name, 80);
    if (!name) throw new HttpError(400, 'Give the circle a name.');
    db.prepare('UPDATE circles SET name = ? WHERE id = ?').run(name, circle.id);
    res.json({ ok: true });
  }));

  app.post('/api/circles/:cid/organizers', route(async (req, res) => {
    const { circle, organizer: me } = requireCircle(req);
    const email = normalizeEmail(req.body?.email);
    if (!email) throw new HttpError(400, 'Enter their email address.');
    const o = findOrCreateOrganizer(email, clean(req.body?.name, 60));
    if (q.isMember.get(circle.id, o.id)) throw new HttpError(409, `${o.name || email} is already an organizer.`);
    q.addOrganizer.run(circle.id, o.id);
    const r = await sendSignInLink(req, o, { circleName: circle.name, addedBy: me.name || me.email });
    res.status(201).json({ organizer: o, delivery: summarize([r]) });
  }));

  app.delete('/api/circles/:cid/organizers/:oid', route((req, res) => {
    const { circle } = requireCircle(req);
    if (q.circleOrganizers.all(circle.id).length <= 1) throw new HttpError(400, 'A circle needs at least one organizer.');
    q.removeOrganizer.run(circle.id, Number(req.params.oid));
    res.json({ ok: true });
  }));

  // ---------- address book ----------
  app.post('/api/circles/:cid/contacts', route((req, res) => {
    const { circle } = requireCircle(req);
    const email = normalizeEmail(req.body?.email);
    if (!email) throw new HttpError(400, 'Enter an email address.');
    const name = clean(req.body?.name, 60);
    const contact = tx(db, () => {
      q.upsertContact.run(circle.id, email, name);
      const c = q.contactByEmail.get(circle.id, email);
      if (name && c.name !== name) q.setContactName.run(name, c.id, circle.id);
      if (Array.isArray(req.body?.groupIds) && req.body.groupIds.length) {
        for (const gid of req.body.groupIds) if (q.group.get(Number(gid), circle.id)) q.addMembership.run(Number(gid), c.id);
      }
      return c;
    });
    const out = circleState(circle).contacts.find((c) => c.id === contact.id);
    res.status(201).json({ contact: out });
  }));

  app.patch('/api/circles/:cid/contacts/:id', route((req, res) => {
    const { circle } = requireCircle(req);
    const c = q.contact.get(Number(req.params.id), circle.id);
    if (!c) throw new HttpError(404, 'That person is not in this circle.');
    tx(db, () => {
      if (req.body?.name !== undefined) q.setContactName.run(clean(req.body.name, 60), c.id, circle.id);
      setGroups(circle.id, c.id, req.body?.groupIds);
    });
    res.json({ contact: circleState(circle).contacts.find((x) => x.id === c.id) });
  }));

  app.delete('/api/circles/:cid/contacts/:id', route((req, res) => {
    const { circle } = requireCircle(req);
    q.deleteContact.run(Number(req.params.id), circle.id);
    res.json({ ok: true });
  }));

  app.post('/api/circles/:cid/groups', route((req, res) => {
    const { circle } = requireCircle(req);
    const name = clean(req.body?.name, 40);
    if (!name) throw new HttpError(400, 'Give the group a name.');
    try {
      const r = q.insertGroup.run(circle.id, name);
      res.status(201).json({ group: { id: Number(r.lastInsertRowid), name } });
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) throw new HttpError(409, `There's already a group called "${name}".`);
      throw err;
    }
  }));

  app.patch('/api/circles/:cid/groups/:gid', route((req, res) => {
    const { circle } = requireCircle(req);
    const name = clean(req.body?.name, 40);
    if (!name) throw new HttpError(400, 'Give the group a name.');
    try { q.renameGroup.run(name, Number(req.params.gid), circle.id); }
    catch (err) {
      if (String(err.message).includes('UNIQUE')) throw new HttpError(409, `There's already a group called "${name}".`);
      throw err;
    }
    res.json({ ok: true });
  }));

  app.delete('/api/circles/:cid/groups/:gid', route((req, res) => {
    const { circle } = requireCircle(req);
    q.deleteGroup.run(Number(req.params.gid), circle.id);
    res.json({ ok: true });
  }));

  // ---------- events ----------
  app.post('/api/circles/:cid/events', route(async (req, res) => {
    const { circle, organizer } = requireCircle(req);
    const b = req.body ?? {};
    const title = clean(b.title, 120);
    const description = cleanText(b.description, 2000);
    const startDate = b.startDate, endDate = b.endDate;
    if (!title) throw new HttpError(400, 'Give your event a name.');
    if (!isValidDate(startDate) || !isValidDate(endDate)) throw new HttpError(400, 'Choose a start and end date.');
    if (endDate < startDate) throw new HttpError(400, 'The end date must be on or after the start date.');
    if (daysBetween(startDate, endDate) >= MAX_RANGE_DAYS) throw new HttpError(400, 'Keep the date range under a year.');
    let creatorName = organizer.name;
    if (!creatorName) {
      creatorName = clean(b.creatorName, 60);
      if (!creatorName) throw new HttpError(400, 'Enter your name.');
      q.setOrganizerName.run(creatorName, organizer.id);
    }
    const invitees = normalizeEmails(b.invitees).filter((e) => e !== organizer.email);

    const id = randomId(6);
    db.prepare(`INSERT INTO events (id, admin_key, circle_id, title, description, start_date, end_date, creator_name, creator_email)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, randomId(18), circle.id, title, description, startDate, endDate, creatorName, organizer.email);
    const ev = loadEvent(id);
    addInvites(ev, invitees);

    // The organizer is the first participant, so their own days count too.
    const creatorToken = randomId(18);
    const pr = q.insertParticipant.run(ev.id, creatorName, creatorToken, organizer.email);

    const delivery = await sendInvites(req, ev, invitees);
    res.status(201).json({
      id,
      shareUrl: eventLink(req, ev.id),
      participant: { id: Number(pr.lastInsertRowid), name: creatorName, token: creatorToken },
      delivery,
    });
  }));

  app.get('/api/events/:id', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const state = publicState(ev);
    state.canManage = canManage(req, ev);
    if (req.query.invite) {
      const inv = q.inviteByToken.get(ev.id, String(req.query.invite));
      if (inv) {
        const contact = q.contactByEmail.get(ev.circle_id, inv.email);
        state.invite = { suggestedName: contact?.name || '', linked: Boolean(inv.participant_id) };
      }
    }
    res.json(state);
  }));

  // Pick or type your name. Choosing a name already on this event continues as
  // that person: no passwords, so a new phone never locks anyone out.
  app.post('/api/events/:id/join', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const invite = req.body?.invite ? q.inviteByToken.get(ev.id, String(req.body.invite)) : null;
    let p = invite?.participant_id ? q.participant.get(invite.participant_id, ev.id) : null;

    if (!p) {
      const name = clean(req.body?.name, 60);
      if (!name) throw new HttpError(400, 'Enter your name.');
      p = q.participantByName.get(ev.id, name);
      if (!p) {
        const r = q.insertParticipant.run(ev.id, name, randomId(18), invite?.email ?? null);
        p = q.participant.get(Number(r.lastInsertRowid), ev.id);
      }
      if (invite) {
        q.linkInvite.run(p.id, invite.id);
        q.setParticipantEmail.run(invite.email, p.id);
        if (ev.circle_id) q.upsertContact.run(ev.circle_id, invite.email, p.name);
      }
    }
    res.json({ participant: { id: p.id, name: p.name, token: p.token } });
  }));

  app.put('/api/events/:id/participants/:pid/days/:date', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const p = requireParticipant(req, ev);
    const date = req.params.date;
    if (!isValidDate(date) || date < ev.start_date || date > ev.end_date) throw new HttpError(400, "That day isn't in this event's range.");
    q.upsertDay.run(p.id, date, cleanText(req.body?.note, 200));
    res.json(publicState(ev));
  }));

  app.delete('/api/events/:id/participants/:pid/days/:date', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const p = requireParticipant(req, ev);
    q.deleteDay.run(p.id, req.params.date);
    res.json(publicState(ev));
  }));

  // ---------- event organizer tools ----------
  app.get('/api/events/:id/admin', route((req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    const people = q.participants.all(ev.id);
    const nameOf = new Map(people.map((p) => [p.id, p.name]));
    const circle = ev.circle_id ? q.circle.get(ev.circle_id) : null;
    res.json({
      ...publicState(ev),
      circle: circle ? { id: circle.id, name: circle.name } : null,
      isCircleOrganizer: Boolean(circle && currentOrganizer(req) && q.isMember.get(circle.id, currentOrganizer(req).id)),
      shareUrl: eventLink(req, ev.id),
      mailConfigured: mailer.configured,
      invites: q.invites.all(ev.id).map((i) => ({
        email: i.email,
        name: i.participant_id ? nameOf.get(i.participant_id) : i.contact_name,
        responded: Boolean(i.participant_id),
        sentAt: i.sent_at,
      })),
      participantEmails: Object.fromEntries(people.filter((p) => p.email).map((p) => [p.id, p.email])),
    });
  }));

  app.patch('/api/events/:id', route((req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    const b = req.body ?? {};
    const title = b.title === undefined ? ev.title : clean(b.title, 120);
    const description = b.description === undefined ? ev.description : cleanText(b.description, 2000);
    const startDate = b.startDate ?? ev.start_date, endDate = b.endDate ?? ev.end_date;
    if (!title) throw new HttpError(400, 'Give your event a name.');
    if (!isValidDate(startDate) || !isValidDate(endDate)) throw new HttpError(400, 'Choose a start and end date.');
    if (endDate < startDate) throw new HttpError(400, 'The end date must be on or after the start date.');
    if (daysBetween(startDate, endDate) >= MAX_RANGE_DAYS) throw new HttpError(400, 'Keep the date range under a year.');
    if (ev.final_date && (ev.final_date < startDate || ev.final_date > endDate)) {
      throw new HttpError(400, 'The locked-in date would fall outside the new range. Reopen voting first.');
    }
    db.prepare('UPDATE events SET title = ?, description = ?, start_date = ?, end_date = ? WHERE id = ?')
      .run(title, description, startDate, endDate, ev.id);
    res.json(publicState(loadEvent(ev.id)));
  }));

  app.post('/api/events/:id/invites', route(async (req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    const emails = normalizeEmails(req.body?.emails);
    if (!emails.length) throw new HttpError(400, 'Pick at least one person to invite.');
    const added = addInvites(ev, emails);
    res.json({ added: added.length, alreadyInvited: emails.length - added.length, delivery: await sendInvites(req, ev, added) });
  }));

  app.post('/api/events/:id/remind', route(async (req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    const pending = q.invites.all(ev.id).filter((i) => !i.participant_id).map((i) => i.email);
    res.json({ reminded: pending.length, delivery: await sendInvites(req, ev, pending) });
  }));

  // Send one person's invite again (e.g. after fixing email settings).
  app.post('/api/events/:id/resend', route(async (req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    const email = normalizeEmail(req.body?.email);
    if (!email || !q.inviteByEmail.get(ev.id, email)) throw new HttpError(404, "That person isn't invited to this event.");
    res.json({ delivery: await sendInvites(req, ev, [email]) });
  }));

  app.delete('/api/events/:id', route((req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    tx(db, () => {
      db.prepare('DELETE FROM email_log WHERE event_id = ?').run(ev.id);
      db.prepare('DELETE FROM events WHERE id = ?').run(ev.id); // cascades to people, days and invites
    });
    res.json({ ok: true, circleId: ev.circle_id });
  }));

  app.delete('/api/events/:id/participants/:pid', route((req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    db.prepare('DELETE FROM participants WHERE id = ? AND event_id = ?').run(Number(req.params.pid), ev.id);
    res.json({ ok: true });
  }));

  app.post('/api/events/:id/finalize', route(async (req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    const date = req.body?.date;
    if (!isValidDate(date) || date < ev.start_date || date > ev.end_date) throw new HttpError(400, 'Pick a date within the event range.');
    const message = cleanText(req.body?.message, 4000);
    db.prepare("UPDATE events SET final_date = ?, final_message = ?, finalized_at = datetime('now') WHERE id = ?").run(date, message, ev.id);
    const updated = loadEvent(ev.id);

    let delivery = null;
    if (req.body?.notify !== false) {
      const recipients = new Set(q.invites.all(ev.id).map((i) => i.email.toLowerCase()));
      for (const p of q.participants.all(ev.id)) if (p.email) recipients.add(p.email.toLowerCase());
      if (ev.creator_email) recipients.add(ev.creator_email.toLowerCase());
      const msg = finalEmail({ event: updated, link: eventLink(req, ev.id) });
      const results = await Promise.all([...recipients].map((to) => deliver(ev.id, 'final', to, msg)));
      delivery = summarize(results);
    }
    res.json({ ok: true, delivery });
  }));

  app.post('/api/events/:id/reopen', route((req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    db.prepare('UPDATE events SET final_date = NULL, final_message = NULL, finalized_at = NULL WHERE id = ?').run(ev.id);
    res.json({ ok: true });
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // ---------- front end ----------
  // maxAge 0: browsers re-check (cheaply, via ETag) so updates show up straight away.
  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: 0 }));
  app.get(['/', '/new', '/signin', '/c/:cid', '/c/:cid/new', '/e/:id', '/e/:id/admin'], (req, res) =>
    res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
    if (String(err.message).includes('UNIQUE constraint failed: participants')) {
      return res.status(409).json({ error: 'Someone just joined with that name. Try again.' });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on our end.' });
  });

  return app;
}
