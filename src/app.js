import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tx } from './db.js';
import { computeBest, datesInRange, daysBetween, isValidDate } from './scheduling.js';
import { finalEmail, inviteEmail, organizerEmail } from './mailer.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MAX_RANGE_DAYS = 366;
const MAX_INVITES = 500;
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

const randomId = (bytes) => crypto.randomBytes(bytes).toString('base64url');
const clean = (s, max) => String(s ?? '').trim().slice(0, max);
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function normalizeEmails(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const email = String(raw ?? '').trim().toLowerCase();
    if (!email) continue;
    if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, `"${email}" doesn't look like an email address.`);
    if (!seen.has(email)) { seen.add(email); out.push(email); }
  }
  if (out.length > MAX_INVITES) throw new HttpError(400, `You can invite up to ${MAX_INVITES} people at once.`);
  return out;
}

export function createApp({ db, mailer, env = process.env }) {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '200kb' }));

  const baseUrl = (req) => (env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const eventLink = (req, id, invite) => `${baseUrl(req)}/e/${id}${invite ? `?i=${invite}` : ''}`;
  const adminLink = (req, ev) => `${baseUrl(req)}/e/${ev.id}/admin#key=${ev.admin_key}`;

  // ---------- statements ----------
  const q = {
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
      LEFT JOIN contacts c ON c.email = i.email WHERE i.event_id = ? ORDER BY i.id`),
    inviteByToken: db.prepare('SELECT * FROM invites WHERE event_id = ? AND token = ?'),
    insertInvite: db.prepare('INSERT OR IGNORE INTO invites (event_id, email, token) VALUES (?, ?, ?)'),
    inviteByEmail: db.prepare('SELECT * FROM invites WHERE event_id = ? AND email = ?'),
    linkInvite: db.prepare('UPDATE invites SET participant_id = ? WHERE id = ? AND participant_id IS NULL'),
    markSent: db.prepare("UPDATE invites SET sent_at = datetime('now') WHERE id = ?"),
    contacts: db.prepare('SELECT id, email, name FROM contacts ORDER BY COALESCE(name, email) COLLATE NOCASE'),
    upsertContact: db.prepare(`INSERT INTO contacts (email, name) VALUES (?, ?)
      ON CONFLICT (email) DO UPDATE SET name = COALESCE(NULLIF(excluded.name, ''), contacts.name)`),
    contactByEmail: db.prepare('SELECT * FROM contacts WHERE email = ?'),
    deleteContact: db.prepare('DELETE FROM contacts WHERE id = ?'),
    logEmail: db.prepare('INSERT INTO email_log (event_id, kind, to_email, subject, status, error) VALUES (?, ?, ?, ?, ?, ?)'),
  };

  // ---------- helpers ----------
  function loadEvent(id) {
    const ev = q.event.get(id);
    if (!ev) throw new HttpError(404, 'That event could not be found. Check the link?');
    return ev;
  }

  function requireAdmin(req, ev) {
    if (!safeEqual(req.get('x-admin-key'), ev.admin_key)) throw new HttpError(403, 'This organizer link is not valid.');
  }

  function requireOrganizerPasscode(req) {
    if (env.ORGANIZER_PASSCODE && !safeEqual(req.get('x-passcode'), env.ORGANIZER_PASSCODE)) {
      throw new HttpError(401, 'Passcode required.');
    }
  }

  function requireParticipant(req, ev) {
    const p = q.participant.get(Number(req.params.pid), ev.id);
    if (!p || !safeEqual(req.get('x-participant-token'), p.token)) {
      throw new HttpError(403, "You can only change your own days. Try entering your name again.");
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
        q.upsertContact.run(email, null);
        const r = q.insertInvite.run(ev.id, email, randomId(12));
        if (r.changes) added.push(email);
      }
      return added;
    });
  }

  const route = (fn) => (req, res, next) => (async () => fn(req, res))().catch(next);

  // ---------- config ----------
  app.get('/api/config', (req, res) => {
    res.json({ passcodeRequired: Boolean(env.ORGANIZER_PASSCODE), mailConfigured: mailer.configured });
  });

  // ---------- contacts (the shared address book) ----------
  app.get('/api/contacts', route((req, res) => {
    requireOrganizerPasscode(req);
    res.json({ contacts: q.contacts.all() });
  }));

  app.post('/api/contacts', route((req, res) => {
    requireOrganizerPasscode(req);
    const [email] = normalizeEmails([req.body?.email]);
    if (!email) throw new HttpError(400, 'Enter an email address.');
    q.upsertContact.run(email, clean(req.body?.name, 60) || null);
    res.status(201).json({ contact: q.contactByEmail.get(email) });
  }));

  app.delete('/api/contacts/:cid', route((req, res) => {
    requireOrganizerPasscode(req);
    q.deleteContact.run(Number(req.params.cid));
    res.json({ ok: true });
  }));

  // ---------- events ----------
  app.post('/api/events', route(async (req, res) => {
    requireOrganizerPasscode(req);
    const b = req.body ?? {};
    const title = clean(b.title, 120);
    const creatorName = clean(b.creatorName, 60);
    const description = clean(b.description, 2000);
    const startDate = b.startDate, endDate = b.endDate;
    if (!title) throw new HttpError(400, 'Give your event a name.');
    if (!creatorName) throw new HttpError(400, 'Enter your name.');
    if (!isValidDate(startDate) || !isValidDate(endDate)) throw new HttpError(400, 'Choose a start and end date.');
    if (endDate < startDate) throw new HttpError(400, 'The end date must be on or after the start date.');
    if (daysBetween(startDate, endDate) >= MAX_RANGE_DAYS) throw new HttpError(400, 'Keep the date range under a year.');
    const [creatorEmail] = normalizeEmails(b.creatorEmail ? [b.creatorEmail] : []);
    const invitees = normalizeEmails(b.invitees);

    const id = randomId(6);
    const adminKey = randomId(18);
    tx(db, () => {
      db.prepare(`INSERT INTO events (id, admin_key, title, description, start_date, end_date, creator_name, creator_email)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, adminKey, title, description, startDate, endDate, creatorName, creatorEmail ?? null);
      if (creatorEmail) q.upsertContact.run(creatorEmail, creatorName);
    });
    const ev = loadEvent(id);
    addInvites(ev, invitees.filter((e) => e !== creatorEmail));

    // The organizer is the first participant, so their own days count too.
    const creatorToken = randomId(18);
    const pr = q.insertParticipant.run(ev.id, creatorName, creatorToken, creatorEmail ?? null);

    const delivery = await sendInvites(req, ev, invitees.filter((e) => e !== creatorEmail));
    if (creatorEmail) {
      await deliver(ev.id, 'organizer', creatorEmail,
        organizerEmail({ event: ev, adminLink: adminLink(req, ev), shareLink: eventLink(req, ev.id) }));
    }
    res.status(201).json({
      id,
      adminKey,
      adminUrl: adminLink(req, ev),
      shareUrl: eventLink(req, ev.id),
      participant: { id: Number(pr.lastInsertRowid), name: creatorName, token: creatorToken },
      delivery,
    });
  }));

  app.get('/api/events/:id', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const state = publicState(ev);
    if (req.query.invite) {
      const inv = q.inviteByToken.get(ev.id, String(req.query.invite));
      if (inv) {
        const contact = q.contactByEmail.get(inv.email);
        state.invite = { suggestedName: contact?.name || '', linked: Boolean(inv.participant_id) };
      }
    }
    res.json(state);
  }));

  // Enter your name. If that name is already on this event, you continue as
  // that person: no passwords, so a new phone never locks anyone out.
  app.post('/api/events/:id/join', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const invite = req.body?.invite ? q.inviteByToken.get(ev.id, String(req.body.invite)) : null;
    let p = invite?.participant_id ? q.participant.get(invite.participant_id, ev.id) : null;

    if (!p) {
      const name = clean(req.body?.name, 60).replace(/\s+/g, ' ');
      if (!name) throw new HttpError(400, 'Enter your name.');
      p = q.participantByName.get(ev.id, name);
      if (!p) {
        const r = q.insertParticipant.run(ev.id, name, randomId(18), invite?.email ?? null);
        p = q.participant.get(Number(r.lastInsertRowid), ev.id);
      }
      if (invite) {
        q.linkInvite.run(p.id, invite.id);
        q.setParticipantEmail.run(invite.email, p.id);
        q.upsertContact.run(invite.email, p.name);
      }
    }
    res.json({ participant: { id: p.id, name: p.name, token: p.token } });
  }));

  app.put('/api/events/:id/participants/:pid/days/:date', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const p = requireParticipant(req, ev);
    const date = req.params.date;
    if (!isValidDate(date) || date < ev.start_date || date > ev.end_date) throw new HttpError(400, "That day isn't in this event's range.");
    q.upsertDay.run(p.id, date, clean(req.body?.note, 200));
    res.json(publicState(ev));
  }));

  app.delete('/api/events/:id/participants/:pid/days/:date', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const p = requireParticipant(req, ev);
    q.deleteDay.run(p.id, req.params.date);
    res.json(publicState(ev));
  }));

  // ---------- organizer ----------
  app.get('/api/events/:id/admin', route((req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    const people = q.participants.all(ev.id);
    const nameOf = new Map(people.map((p) => [p.id, p.name]));
    res.json({
      ...publicState(ev),
      shareUrl: eventLink(req, ev.id),
      creatorEmail: ev.creator_email,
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
    const [email] = normalizeEmails([req.body?.email]);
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
    res.json({ ok: true });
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
    const message = clean(req.body?.message, 4000);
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
  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: '1h' }));
  app.get(['/', '/new', '/e/:id', '/e/:id/admin'], (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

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
