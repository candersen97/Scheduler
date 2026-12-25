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

// The host, Chad, is free all day from Dec 20 to Dec 28: those are the days guests can pick.
const RANGE = ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'];
async function newEvent(extra = {}) {
  const r = await call('POST', '/api/events', {
    title: 'Christmas', description: 'Potluck', creatorName: 'Chad', isHost: true,
    days: Object.fromEntries(RANGE.map((d) => [d, {}])), ...extra,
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

test('creating checks the name, title and days', async () => {
  const bad = async (body, msg) => {
    const r = await call('POST', '/api/events', { title: 'T', dates: ['2026-01-01'], creatorName: 'C', ...body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.body.error, msg);
  };
  await bad({ title: ' ' }, /name/);
  await bad({ creatorName: '' }, /your name/);
  await bad({ dates: [] }, /at least one/);
  await bad({ dates: undefined }, /at least one/);
  await bad({ dates: ['2026-01-01', '2027-06-01'] }, /within a year/);
  await bad({ dates: ['soon'] }, /doesn't look right/);
  await bad({ isHost: true, days: {} }, /at least one/);
  await bad({ isHost: true, days: { '2026-01-01': { start: 900, end: 600 } } }, /start time/);
});

test('someone organizing for others picks the possible days; guests can only pick those', async () => {
  const r = await call('POST', '/api/events', { title: 'Reunion', creatorName: 'Pat', dates: ['2026-07-04', '2026-06-27', '2026-07-04'] });
  assert.equal(r.status, 201);
  const ev = r.body;
  assert.equal(ev.participant, null, "the organizer isn't one of the guests");
  let s = (await call('GET', `/api/events/${ev.id}`)).body;
  assert.deepEqual(s.dates, ['2026-06-27', '2026-07-04']);
  assert.deepEqual(s.participants, []);
  assert.equal(s.event.hostId, null);
  assert.equal(s.event.startDate, '2026-06-27');
  assert.equal(s.event.endDate, '2026-07-04');

  const ann = (await call('POST', `/api/events/${ev.id}/join`, { name: 'Ann' })).body.participant;
  const day = (d) => call('PUT', `/api/events/${ev.id}/participants/${ann.id}/days/${d}`, {}, as(ann));
  assert.equal((await day('2026-06-28')).status, 400, 'a day in between is not a choice');
  assert.equal((await day('2026-07-04')).status, 200);

  // The organizer can change the days.
  s = (await call('PATCH', `/api/events/${ev.id}`, { dates: ['2026-07-04', '2026-07-11'] }, admin(ev))).body;
  assert.deepEqual(s.dates, ['2026-07-04', '2026-07-11']);
  assert.equal(s.event.endDate, '2026-07-11');
  assert.equal((await call('POST', `/api/events/${ev.id}/finalize`, { date: '2026-06-27' }, admin(ev))).status, 400);
});

test("a host's days are the choices, and follow the host's own calendar", async () => {
  const r = await call('POST', '/api/events', {
    title: 'BBQ', creatorName: 'Chad', isHost: true, durationMin: 180,
    days: { '2026-08-08': { start: 960, end: 1440 }, '2026-08-01': {} },
  });
  assert.equal(r.status, 201);
  const ev = r.body, host = ev.participant;
  assert.equal(host.name, 'Chad');
  const get = async () => (await call('GET', `/api/events/${ev.id}`)).body;
  let s = await get();
  assert.deepEqual(s.dates, ['2026-08-01', '2026-08-08']);
  assert.equal(s.event.hostId, host.id);
  assert.deepEqual(s.participants[0].days['2026-08-08'], { note: '', start: 960, end: 1440 });
  assert.deepEqual(s.best.dates, ['2026-08-01']);

  const day = (p, d, method = 'PUT', body = {}) => call(method, `/api/events/${ev.id}/participants/${p.id}/days/${d}`, method === 'PUT' ? body : undefined, as(p));
  const ann = (await call('POST', `/api/events/${ev.id}/join`, { name: 'Ann' })).body.participant;
  assert.equal((await day(ann, '2026-08-15')).status, 400);

  // The host adds a day on their calendar: now everyone can pick it.
  s = (await day(host, '2026-08-15')).body;
  assert.deepEqual(s.dates, ['2026-08-01', '2026-08-08', '2026-08-15']);
  assert.equal(s.event.endDate, '2026-08-15');
  assert.equal((await day(ann, '2026-08-15')).status, 200);
  assert.equal((await day(host, '2028-01-01')).status, 400, 'still within a year');

  // ...and removes one: it stops being a choice (Ann's answer is hidden, not lost).
  s = (await day(host, '2026-08-15', 'DELETE')).body;
  assert.deepEqual(s.dates, ['2026-08-01', '2026-08-08']);
  assert.equal(s.event.endDate, '2026-08-08');
  assert.deepEqual(s.participants.find((p) => p.id === ann.id).days, {}, 'hidden answers are not counted');

  // A guest can't continue as the host; a device with the organizer key can.
  assert.equal((await call('POST', `/api/events/${ev.id}/join`, { name: 'chad' })).status, 403);
  assert.equal((await call('POST', `/api/events/${ev.id}/join`, { name: 'chad' }, admin(ev))).body.participant.id, host.id);

  // The host can't remove the locked-in date or the very last day.
  await call('POST', `/api/events/${ev.id}/finalize`, { date: '2026-08-08' }, admin(ev));
  assert.match((await day(host, '2026-08-08', 'DELETE')).body.error, /locked-in/);
  await call('POST', `/api/events/${ev.id}/reopen`, undefined, admin(ev));
  assert.equal((await day(host, '2026-08-01', 'DELETE')).status, 200);
  assert.match((await day(host, '2026-08-08', 'DELETE')).body.error, /at least one day/);

  // The organizer page's day picker edits the host's days too: new days are "all day".
  s = (await call('PATCH', `/api/events/${ev.id}`, { dates: ['2026-08-08', '2026-08-22'] }, admin(ev))).body;
  assert.deepEqual(s.dates, ['2026-08-08', '2026-08-22']);
  assert.deepEqual(s.participants.find((p) => p.id === host.id).days, {
    '2026-08-08': { note: '', start: 960, end: 1440 }, '2026-08-22': { note: '', start: null, end: null },
  });

  // Removing the host keeps their days as the choices.
  s = (await call('DELETE', `/api/events/${ev.id}/participants/${host.id}`, undefined, admin(ev))).body;
  assert.deepEqual(s.dates, ['2026-08-08', '2026-08-22']);
  assert.equal(s.event.hostId, null);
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

  const edited = await call('PATCH', `/api/events/${ev.id}`, { title: 'Christmas 2026', dates: [...RANGE, '2026-12-29', '2026-12-30'] }, admin(ev));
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

  // The days can't drop the locked-in date.
  assert.equal((await call('PATCH', `/api/events/${ev.id}`, { dates: ['2026-12-27'] }, admin(ev))).status, 400);

  const open = await call('POST', `/api/events/${ev.id}/reopen`, undefined, admin(ev));
  assert.equal(open.body.event.finalDate, null);
  assert.equal(open.body.event.finalTime, null);

  assert.equal((await call('DELETE', `/api/events/${ev.id}`, undefined, admin(ev))).status, 200);
  assert.equal((await call('GET', `/api/events/${ev.id}`)).status, 404);
});

test('shared links carry a preview with the event name and picture', async () => {
  const ev = await newEvent({ title: 'Mom & Dad\'s "50th" <b>$&' });
  const html = await (await fetch(`${base}/e/${ev.id}`)).text();
  assert.match(html, /<meta property="og:title" content="Mom &#38; Dad&#39;s &#34;50th&#34; &#60;b&#62;\$&#38;">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/gather\.test\/share\.png">/);
  assert.equal(html.includes(ev.adminKey), false);
  assert.equal((await fetch(`${base}/share.png`)).headers.get('content-type'), 'image/png');
  assert.match(await (await fetch(`${base}/e/gone`)).text(), /og:title" content="Gather: find the day/);
});

test('creating events is rate limited per address', async () => {
  let status = 201;
  for (let i = 0; i < 25 && status === 201; i++) {
    status = (await call('POST', '/api/events', { title: 'T', dates: ['2026-01-01'], creatorName: 'C' })).status;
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
