import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeBest, datesInRange, daysBetween, DAY_MINUTES, isValidDate, isValidTime, STEP } from './scheduling.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MAX_RANGE_DAYS = 366;

const randomId = (bytes) => crypto.randomBytes(bytes).toString('base64url');
const clean = (s, max) => String(s ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const cleanText = (s, max) => String(s ?? '').trim().slice(0, max);
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** A small in-memory limiter so nobody can flood the server with new events. */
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

/** "How long?": null (not set) or a whole number of half hours, up to a day. */
function parseDuration(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!isValidTime(n) || n === 0) throw new HttpError(400, "That event length doesn't look right.");
  return n;
}

/** A day's hours: both null (all day), or from < to on the half hour. */
function parseHours(body) {
  const start = body?.start ?? null, end = body?.end ?? null;
  if (start === null && end === null) return [null, null];
  if (!isValidTime(start) || !isValidTime(end) || end - start < STEP) {
    throw new HttpError(400, 'Pick a start time before the end time.');
  }
  // The whole day is the same as "all day".
  return start === 0 && end === DAY_MINUTES ? [null, null] : [start, end];
}

function checkRange(title, startDate, endDate) {
  if (!title) throw new HttpError(400, 'Give your event a name.');
  if (!isValidDate(startDate) || !isValidDate(endDate)) throw new HttpError(400, 'Choose a start and end date.');
  if (endDate < startDate) throw new HttpError(400, 'The end date must be on or after the start date.');
  if (daysBetween(startDate, endDate) >= MAX_RANGE_DAYS) throw new HttpError(400, 'Keep the date range under a year.');
}

export function createApp({ db, env = process.env }) {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '200kb' }));

  const baseUrl = (req) => (env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const links = (req, ev) => ({
    shareUrl: `${baseUrl(req)}/e/${ev.id}`,
    // The key sits after "#", so browsers never send it to the server in a request line or log.
    adminUrl: `${baseUrl(req)}/e/${ev.id}/admin#key=${ev.admin_key}`,
  });
  const creates = limiter(Number(env.EVENTS_PER_HOUR) || 30, 60 * 60 * 1000);

  const q = {
    event: db.prepare('SELECT * FROM events WHERE id = ?'),
    insertEvent: db.prepare(`INSERT INTO events (id, admin_key, title, description, start_date, end_date, creator_name, duration_min)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    updateEvent: db.prepare('UPDATE events SET title = ?, description = ?, start_date = ?, end_date = ?, duration_min = ? WHERE id = ?'),
    finalize: db.prepare("UPDATE events SET final_date = ?, final_time = ?, final_message = ?, finalized_at = datetime('now') WHERE id = ?"),
    reopen: db.prepare('UPDATE events SET final_date = NULL, final_time = NULL, final_message = NULL, finalized_at = NULL WHERE id = ?'),
    deleteEvent: db.prepare('DELETE FROM events WHERE id = ?'), // cascades to people and their days
    participants: db.prepare('SELECT id, name, created_at FROM participants WHERE event_id = ? ORDER BY created_at, id'),
    participant: db.prepare('SELECT * FROM participants WHERE id = ? AND event_id = ?'),
    participantByName: db.prepare('SELECT * FROM participants WHERE event_id = ? AND name = ? COLLATE NOCASE'),
    insertParticipant: db.prepare('INSERT INTO participants (event_id, name, token) VALUES (?, ?, ?)'),
    deleteParticipant: db.prepare('DELETE FROM participants WHERE id = ? AND event_id = ?'),
    availability: db.prepare(`SELECT a.participant_id, a.date, a.note, a.start_min, a.end_min FROM availability a
      JOIN participants p ON p.id = a.participant_id WHERE p.event_id = ? ORDER BY a.date`),
    upsertDay: db.prepare(`INSERT INTO availability (participant_id, date, note, start_min, end_min) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (participant_id, date) DO UPDATE SET note = excluded.note, start_min = excluded.start_min,
        end_min = excluded.end_min, updated_at = datetime('now')`),
    deleteDay: db.prepare('DELETE FROM availability WHERE participant_id = ? AND date = ?'),
  };

  function loadEvent(id) {
    const ev = q.event.get(id);
    if (!ev) throw new HttpError(404, 'That event could not be found. Check the link?');
    return ev;
  }

  const canManage = (req, ev) => Boolean(req.get('x-admin-key')) && safeEqual(req.get('x-admin-key'), ev.admin_key);

  function requireAdmin(req, ev) {
    if (!canManage(req, ev)) throw new HttpError(403, 'Only the organizer can do that. Open your organizer link first.');
  }

  function requireParticipant(req, ev) {
    const p = q.participant.get(Number(req.params.pid), ev.id);
    if (!p || !safeEqual(req.get('x-participant-token'), p.token)) {
      throw new HttpError(403, 'You can only change your own days. Try choosing your name again.');
    }
    return p;
  }

  function addParticipant(ev, name) {
    const token = randomId(18);
    const r = q.insertParticipant.run(ev.id, name, token);
    return { id: Number(r.lastInsertRowid), name, token };
  }

  function publicState(ev) {
    const dates = datesInRange(ev.start_date, ev.end_date);
    const people = q.participants.all(ev.id);
    const avail = q.availability.all(ev.id);
    const byPerson = new Map(people.map((p) => [p.id, {}]));
    // Each marked day: { note, start, end }. start/end are minutes from midnight, or null for all day.
    for (const a of avail) byPerson.get(a.participant_id)[a.date] = { note: a.note, start: a.start_min, end: a.end_min };
    return {
      event: {
        id: ev.id,
        title: ev.title,
        description: ev.description,
        startDate: ev.start_date,
        endDate: ev.end_date,
        creatorName: ev.creator_name,
        durationMin: ev.duration_min,
        finalDate: ev.final_date,
        finalTime: ev.final_time,
        finalMessage: ev.final_message,
        finalizedAt: ev.finalized_at,
      },
      dates,
      participants: people.map((p) => ({ id: p.id, name: p.name, days: byPerson.get(p.id) })),
      best: computeBest(dates, people, avail, ev.duration_min),
    };
  }

  const route = (fn) => (req, res, next) => (async () => fn(req, res))().catch(next);

  // ---------- events ----------
  app.post('/api/events', route((req, res) => {
    const b = req.body ?? {};
    const title = clean(b.title, 120);
    const description = cleanText(b.description, 2000);
    const creatorName = clean(b.creatorName, 60);
    const duration = parseDuration(b.durationMin);
    checkRange(title, b.startDate, b.endDate);
    if (!creatorName) throw new HttpError(400, 'Enter your name.');
    if (!creates(req.ip)) throw new HttpError(429, 'Too many new events from here. Try again in an hour.');

    const id = randomId(6);
    q.insertEvent.run(id, randomId(18), title, description, b.startDate, b.endDate, creatorName, duration);
    const ev = loadEvent(id);
    // The organizer is the first participant, so their own days count too.
    const participant = addParticipant(ev, creatorName);
    res.status(201).json({ id, adminKey: ev.admin_key, ...links(req, ev), participant });
  }));

  app.get('/api/events/:id', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const state = publicState(ev);
    state.canManage = canManage(req, ev);
    if (state.canManage) Object.assign(state, links(req, ev));
    else state.shareUrl = links(req, ev).shareUrl;
    res.json(state);
  }));

  // Pick or type your name. Choosing a name already on this event continues as
  // that person: no passwords, so a new phone never locks anyone out.
  app.post('/api/events/:id/join', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const name = clean(req.body?.name, 60);
    if (!name) throw new HttpError(400, 'Enter your name.');
    const existing = q.participantByName.get(ev.id, name);
    const participant = existing ? { id: existing.id, name: existing.name, token: existing.token } : addParticipant(ev, name);
    res.json({ participant });
  }));

  app.put('/api/events/:id/participants/:pid/days/:date', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const p = requireParticipant(req, ev);
    const date = req.params.date;
    if (!isValidDate(date) || date < ev.start_date || date > ev.end_date) throw new HttpError(400, "That day isn't in this event's range.");
    const [start, end] = parseHours(req.body);
    q.upsertDay.run(p.id, date, cleanText(req.body?.note, 200), start, end);
    res.json(publicState(ev));
  }));

  app.delete('/api/events/:id/participants/:pid/days/:date', route((req, res) => {
    const ev = loadEvent(req.params.id);
    const p = requireParticipant(req, ev);
    q.deleteDay.run(p.id, req.params.date);
    res.json(publicState(ev));
  }));

  // ---------- organizer tools (need the event's admin key) ----------
  app.patch('/api/events/:id', route((req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    const b = req.body ?? {};
    const title = b.title === undefined ? ev.title : clean(b.title, 120);
    const description = b.description === undefined ? ev.description : cleanText(b.description, 2000);
    const startDate = b.startDate ?? ev.start_date, endDate = b.endDate ?? ev.end_date;
    const duration = b.durationMin === undefined ? ev.duration_min : parseDuration(b.durationMin);
    checkRange(title, startDate, endDate);
    if (ev.final_date && (ev.final_date < startDate || ev.final_date > endDate)) {
      throw new HttpError(400, 'The locked-in date would fall outside the new range. Reopen voting first.');
    }
    q.updateEvent.run(title, description, startDate, endDate, duration, ev.id);
    res.json(publicState(loadEvent(ev.id)));
  }));

  app.post('/api/events/:id/finalize', route((req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    const date = req.body?.date;
    if (!isValidDate(date) || date < ev.start_date || date > ev.end_date) throw new HttpError(400, 'Pick a date within the event range.');
    const time = req.body?.time ?? null;
    if (time !== null && (!isValidTime(time) || time >= DAY_MINUTES)) throw new HttpError(400, "That start time doesn't look right.");
    q.finalize.run(date, time, cleanText(req.body?.message, 4000), ev.id);
    res.json(publicState(loadEvent(ev.id)));
  }));

  app.post('/api/events/:id/reopen', route((req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    q.reopen.run(ev.id);
    res.json(publicState(loadEvent(ev.id)));
  }));

  app.delete('/api/events/:id/participants/:pid', route((req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    q.deleteParticipant.run(Number(req.params.pid), ev.id);
    res.json(publicState(ev));
  }));

  app.delete('/api/events/:id', route((req, res) => {
    const ev = loadEvent(req.params.id);
    requireAdmin(req, ev);
    q.deleteEvent.run(ev.id);
    res.json({ ok: true });
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // ---------- front end ----------
  // maxAge 0: browsers re-check (cheaply, via ETag) so updates show up straight away.
  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: 0 }));
  app.get(['/', '/new', '/e/:id', '/e/:id/admin'], (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
  // Old sign-in and circle links from the previous version land on the home page.
  app.get(['/signin', '/c/:cid', '/c/:cid/new'], (req, res) => res.redirect('/'));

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
