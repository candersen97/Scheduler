import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

const sent = [];
const mailer = { configured: true, async send(m) { sent.push(m); return 'sent'; } };
let server, base;

before(async () => {
  const app = createApp({ db: openDb(':memory:'), mailer, env: { BASE_URL: 'https://gather.test' } });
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

test('full flow: create, invite, respond, pick best, finalize', async () => {
  const created = await call('POST', '/api/events', {
    title: 'Christmas', startDate: '2026-12-18', endDate: '2026-12-28',
    creatorName: 'Chad', creatorEmail: 'chad@example.com',
    invitees: ['sue@example.com', 'BOB@example.com', 'bob@example.com'],
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { id, adminKey, participant: chad } = created.body;
  const admin = { 'X-Admin-Key': adminKey };

  // Two deduped invites plus the organizer's own link email.
  const invites = sent.filter((m) => m.subject.startsWith('Chad invited you'));
  assert.deepEqual(invites.map((m) => m.to).sort(), ['bob@example.com', 'sue@example.com']);
  assert.ok(sent.some((m) => m.to === 'chad@example.com' && m.text.includes(`/e/${id}/admin#key=${adminKey}`)));

  // The address book remembers everyone.
  const contacts = (await call('GET', '/api/contacts')).body.contacts.map((c) => c.email).sort();
  assert.deepEqual(contacts, ['bob@example.com', 'chad@example.com', 'sue@example.com']);

  // Sue follows her invite link.
  const sueToken = invites.find((m) => m.to === 'sue@example.com').text.match(/\?i=([\w-]+)/)[1];
  const sue = (await call('POST', `/api/events/${id}/join`, { name: 'Sue', invite: sueToken })).body.participant;
  // Bob shares the generic link.
  const bob = (await call('POST', `/api/events/${id}/join`, { name: 'Bob' })).body.participant;
  // Typing the same name again continues as that person.
  const bobAgain = (await call('POST', `/api/events/${id}/join`, { name: ' bob ' })).body.participant;
  assert.equal(bobAgain.id, bob.id);

  const mark = (p, date, note = '') =>
    call('PUT', `/api/events/${id}/participants/${p.id}/days/${date}`, { note }, { 'X-Participant-Token': p.token });

  await mark(chad, '2026-12-20');
  await mark(chad, '2026-12-21');
  await mark(sue, '2026-12-21', 'only after 4pm');
  await mark(bob, '2026-12-20');
  let state = (await mark(bob, '2026-12-21')).body;
  assert.equal(state.participants.length, 3);
  assert.deepEqual(state.best, { total: 3, dates: ['2026-12-21'], count: 3, everyone: true });
  assert.equal(state.participants.find((p) => p.name === 'Sue').days['2026-12-21'], 'only after 4pm');
  assert.equal(state.awaitingCount, 1); // Bob used the generic link

  // Nobody can edit someone else's days.
  const forged = await call('PUT', `/api/events/${id}/participants/${sue.id}/days/2026-12-22`, {}, { 'X-Participant-Token': bob.token });
  assert.equal(forged.status, 403);
  // Days outside the range are refused.
  assert.equal((await mark(bob, '2027-01-01')).status, 400);

  // Sue changes her mind: now a tie between the 20th (Chad, Bob) and... the 21st (Chad, Bob).
  state = (await call('DELETE', `/api/events/${id}/participants/${sue.id}/days/2026-12-21`, undefined, { 'X-Participant-Token': sue.token })).body;
  assert.deepEqual(state.best.dates, ['2026-12-20', '2026-12-21']);
  assert.equal(state.best.everyone, false);

  // Public state never leaks emails or tokens.
  const pub = JSON.stringify((await call('GET', `/api/events/${id}`)).body);
  assert.ok(!pub.includes('@example.com') && !pub.includes(sue.token) && !pub.includes(adminKey));

  // Organizer endpoints need the key.
  assert.equal((await call('GET', `/api/events/${id}/admin`)).status, 403);
  const adminView = (await call('GET', `/api/events/${id}/admin`, undefined, admin)).body;
  assert.deepEqual(adminView.invites.map((i) => [i.email, i.responded]), [['sue@example.com', true], ['bob@example.com', false]]);

  sent.length = 0;
  const reminded = (await call('POST', `/api/events/${id}/remind`, {}, admin)).body;
  assert.equal(reminded.reminded, 1);
  assert.deepEqual(sent.map((m) => m.to), ['bob@example.com']);

  sent.length = 0;
  const fin = await call('POST', `/api/events/${id}/finalize`, { date: '2026-12-20', message: "Grandma's, 2pm" }, admin);
  assert.equal(fin.status, 200);
  assert.deepEqual(sent.map((m) => m.to).sort(), ['bob@example.com', 'chad@example.com', 'sue@example.com']);
  assert.match(sent[0].subject, /Christmas on Sunday, December 20, 2026/);
  assert.equal((await call('GET', `/api/events/${id}`)).body.event.finalDate, '2026-12-20');
});

test('validation', async () => {
  const bad = (body) => call('POST', '/api/events', { title: 'x', creatorName: 'y', startDate: '2026-12-01', endDate: '2026-12-02', ...body });
  assert.equal((await bad({ endDate: '2026-11-01' })).status, 400);
  assert.equal((await bad({ startDate: '2026-02-30' })).status, 400);
  assert.equal((await bad({ endDate: '2028-12-01' })).status, 400);
  assert.equal((await bad({ invitees: ['not-an-email'] })).status, 400);
  assert.equal((await bad({ title: '  ' })).status, 400);
  assert.equal((await call('GET', '/api/events/nope')).status, 404);
});

test('optional organizer passcode guards the address book and event creation', async () => {
  const app = createApp({ db: openDb(':memory:'), mailer, env: { ORGANIZER_PASSCODE: 'tinsel' } });
  const s = await new Promise((r) => { const x = app.listen(0, () => r(x)); });
  const url = `http://127.0.0.1:${s.address().port}/api/contacts`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { 'X-Passcode': 'tinsel' } })).status, 200);
  s.close();
});

test('organizer can resend one invite and delete the whole event', async () => {
  const c = (await call('POST', '/api/events', {
    title: 'Delete me', startDate: '2026-12-01', endDate: '2026-12-03', creatorName: 'Org', invitees: ['x@example.com'],
  })).body;
  const admin = { 'X-Admin-Key': c.adminKey };
  sent.length = 0;
  const r = await call('POST', `/api/events/${c.id}/resend`, { email: 'X@example.com' }, admin);
  assert.equal(r.status, 200);
  assert.deepEqual(sent.map((m) => m.to), ['x@example.com']);
  assert.equal((await call('POST', `/api/events/${c.id}/resend`, { email: 'nobody@example.com' }, admin)).status, 404);

  assert.equal((await call('DELETE', `/api/events/${c.id}`)).status, 403);
  assert.equal((await call('DELETE', `/api/events/${c.id}`, undefined, admin)).status, 200);
  assert.equal((await call('GET', `/api/events/${c.id}`)).status, 404);
  // The address book survives.
  assert.ok((await call('GET', '/api/contacts')).body.contacts.some((x) => x.email === 'x@example.com'));
});

test('failed emails report the reason', async () => {
  const failing = { configured: true, async send() { throw new Error('Missing credentials for "PLAIN"'); } };
  const app = createApp({ db: openDb(':memory:'), mailer: failing, env: {} });
  const s = await new Promise((r) => { const x = app.listen(0, () => r(x)); });
  const origError = console.error; console.error = () => {};
  const res = await fetch(`http://127.0.0.1:${s.address().port}/api/events`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 't', creatorName: 'o', startDate: '2026-12-01', endDate: '2026-12-01', invitees: ['a@example.com'] }),
  });
  console.error = origError;
  const body = await res.json();
  assert.deepEqual(body.delivery.failed, [{ to: 'a@example.com', error: 'Missing credentials for "PLAIN"' }]);
  s.close();
});
