import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

let server, base;

before(async () => {
  const app = createApp({ db: openDb(':memory:'), env: { BASE_URL: 'https://gather.test', EVENTS_PER_HOUR: '20' } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(method, path, body, headers = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const admin = (ev) => ({ 'X-Admin-Key': ev.adminKey });
const as = (p) => ({ 'X-Participant-Token': p.token });

async function newEvent(extra = {}) {
  const r = await call('POST', '/api/events', {
    title: 'Christmas', description: 'Potluck', startDate: '2026-12-20', endDate: '2026-12-28', creatorName: 'Chad', ...extra,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

test('anyone can create an event and gets a share link and a private organizer link', async () => {
  const ev = await newEvent();
  assert.equal(ev.shareUrl, `https://gather.test/e/${ev.id}`);
  assert.equal(ev.adminUrl, `https://gather.test/e/${ev.id}/admin#key=${ev.adminKey}`);
  assert.equal(ev.participant.name, 'Chad');

  const pub = await call('GET', `/api/events/${ev.id}`);
  assert.equal(pub.body.canManage, false);
  assert.equal(pub.body.adminUrl, undefined, 'guests never see the organizer link');
  assert.equal(pub.body.shareUrl, ev.shareUrl);
  assert.deepEqual(pub.body.participants.map((p) => p.name), ['Chad']);
  assert.equal(JSON.stringify(pub.body).includes(ev.adminKey), false);

  const mine = await call('GET', `/api/events/${ev.id}`, undefined, admin(ev));
  assert.equal(mine.body.canManage, true);
  assert.equal(mine.body.adminUrl, ev.adminUrl);
});

test('creating checks the name, title and dates', async () => {
  const bad = async (body, msg) => {
    const r = await call('POST', '/api/events', { title: 'T', startDate: '2026-01-01', endDate: '2026-01-02', creatorName: 'C', ...body });
    assert.equal(r.status, 400);
    assert.match(r.body.error, msg);
  };
  await bad({ title: ' ' }, /name/);
  await bad({ creatorName: '' }, /your name/);
  await bad({ endDate: '2025-12-31' }, /on or after/);
  await bad({ endDate: '2027-06-01' }, /under a year/);
  await bad({ startDate: 'soon' }, /start and end/);
});

test('guests join by name, mark days with notes, and the best date is computed', async () => {
  const ev = await newEvent();
  const sue = (await call('POST', `/api/events/${ev.id}/join`, { name: 'Aunt Sue' })).body.participant;
  const bob = (await call('POST', `/api/events/${ev.id}/join`, { name: 'Bob' })).body.participant;

  // Picking an existing name (any capitalization) continues as that person.
  const again = (await call('POST', `/api/events/${ev.id}/join`, { name: '  aunt   sue ' })).body.participant;
  assert.equal(again.id, sue.id);
  assert.equal(again.token, sue.token);

  for (const [p, d] of [[ev.participant, '2026-12-24'], [ev.participant, '2026-12-26'], [sue, '2026-12-26'], [bob, '2026-12-26'], [bob, '2026-12-24']]) {
    assert.equal((await call('PUT', `/api/events/${ev.id}/participants/${p.id}/days/${d}`, { note: p === sue ? 'after 4pm' : '' }, as(p))).status, 200);
  }
  const s = (await call('GET', `/api/events/${ev.id}`)).body;
  assert.deepEqual(s.best.dates, ['2026-12-26']);
  assert.equal(s.best.everyone, true);
  assert.deepEqual(s.participants.find((p) => p.id === sue.id).days['2026-12-26'], { note: 'after 4pm', start: null, end: null });

  // You can't change someone else's days, or mark days outside the range.
  assert.equal((await call('PUT', `/api/events/${ev.id}/participants/${sue.id}/days/2026-12-24`, {}, as(bob))).status, 403);
  assert.equal((await call('PUT', `/api/events/${ev.id}/participants/${bob.id}/days/2027-01-05`, {}, as(bob))).status, 400);

  const after = await call('DELETE', `/api/events/${ev.id}/participants/${bob.id}/days/2026-12-24`, undefined, as(bob));
  assert.equal(after.body.participants.find((p) => p.id === bob.id).days['2026-12-24'], undefined);
});

test('hours on a day, the event length, and the suggested start time', async () => {
  const ev = await newEvent({ durationMin: 180 });
  const sue = (await call('POST', `/api/events/${ev.id}/join`, { name: 'Sue' })).body.participant;
  const day = (p, d, body) => call('PUT', `/api/events/${ev.id}/participants/${p.id}/days/${d}`, body, as(p));

  assert.equal((await day(sue, '2026-12-26', { start: 1080, end: 960 })).status, 400, 'end before start');
  assert.equal((await day(sue, '2026-12-26', { start: 965, end: 1440 })).status, 400, 'not on the half hour');
  assert.equal((await day(sue, '2026-12-26', { start: 960 })).status, 400, 'needs both ends');

  await day(ev.participant, '2026-12-26', {});
  const r = await day(sue, '2026-12-26', { start: 960, end: 1440, note: 'after work' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.participants.find((p) => p.id === sue.id).days['2026-12-26'], { note: 'after work', start: 960, end: 1440 });
  assert.equal(r.body.event.durationMin, 180);
  assert.deepEqual(r.body.best.dates, ['2026-12-26']);
  assert.deepEqual(r.body.best.slots['2026-12-26'], { count: 2, start: 960, end: 1440 });

  // Choosing the whole day is stored as "all day".
  const whole = await day(sue, '2026-12-26', { start: 0, end: 1440 });
  assert.deepEqual(whole.body.participants.find((p) => p.id === sue.id).days['2026-12-26'], { note: '', start: null, end: null });

  // The organizer can change or clear the length.
  assert.equal((await call('PATCH', `/api/events/${ev.id}`, { durationMin: 45 }, admin(ev))).status, 400);
  assert.equal((await call('PATCH', `/api/events/${ev.id}`, { durationMin: null }, admin(ev))).body.event.durationMin, null);
});

test('organizer tools need the organizer key', async () => {
  const ev = await newEvent();
  const guest = (await call('POST', `/api/events/${ev.id}/join`, { name: 'Guest' })).body.participant;
  const wrong = { 'X-Admin-Key': 'nope' };
  assert.equal((await call('PATCH', `/api/events/${ev.id}`, { title: 'Hacked' }, wrong)).status, 403);
  assert.equal((await call('POST', `/api/events/${ev.id}/finalize`, { date: '2026-12-25' })).status, 403);
  assert.equal((await call('DELETE', `/api/events/${ev.id}/participants/${guest.id}`, undefined, as(guest))).status, 403);
  assert.equal((await call('DELETE', `/api/events/${ev.id}`)).status, 403);

  const edited = await call('PATCH', `/api/events/${ev.id}`, { title: 'Christmas 2026', endDate: '2026-12-30' }, admin(ev));
  assert.equal(edited.status, 200);
  assert.equal(edited.body.event.title, 'Christmas 2026');
  assert.equal(edited.body.dates.length, 11);

  const removed = await call('DELETE', `/api/events/${ev.id}/participants/${guest.id}`, undefined, admin(ev));
  assert.deepEqual(removed.body.participants.map((p) => p.name), ['Chad']);
});

test('locking in a date, reopening, and deleting', async () => {
  const ev = await newEvent();
  assert.equal((await call('POST', `/api/events/${ev.id}/finalize`, { date: '2027-01-01' }, admin(ev))).status, 400);
  assert.equal((await call('POST', `/api/events/${ev.id}/finalize`, { date: '2026-12-26', time: 1000 }, admin(ev))).status, 400);
  const done = await call('POST', `/api/events/${ev.id}/finalize`, { date: '2026-12-26', time: 16 * 60, message: 'Bring a dish' }, admin(ev));
  assert.equal(done.body.event.finalDate, '2026-12-26');
  assert.equal(done.body.event.finalTime, 960);
  assert.equal(done.body.event.finalMessage, 'Bring a dish');

  // The range can't move away from the locked-in date.
  assert.equal((await call('PATCH', `/api/events/${ev.id}`, { startDate: '2026-12-27' }, admin(ev))).status, 400);

  const open = await call('POST', `/api/events/${ev.id}/reopen`, undefined, admin(ev));
  assert.equal(open.body.event.finalDate, null);
  assert.equal(open.body.event.finalTime, null);

  assert.equal((await call('DELETE', `/api/events/${ev.id}`, undefined, admin(ev))).status, 200);
  assert.equal((await call('GET', `/api/events/${ev.id}`)).status, 404);
});

test('creating events is rate limited per address', async () => {
  let status = 201;
  for (let i = 0; i < 25 && status === 201; i++) {
    status = (await call('POST', '/api/events', { title: 'T', startDate: '2026-01-01', endDate: '2026-01-02', creatorName: 'C' })).status;
  }
  assert.equal(status, 429);
});

test('old circle and sign-in links go to the home page; pages are served', async () => {
  for (const p of ['/signin', '/c/abc']) {
    const res = await fetch(base + p, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/');
  }
  for (const p of ['/', '/new', '/e/x', '/e/x/admin']) assert.equal((await fetch(base + p)).status, 200);
  assert.equal((await call('GET', '/api/nothing')).status, 404);
});
