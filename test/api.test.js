import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

const sent = [];
const mailer = { configured: true, async send(m) { sent.push(m); return 'sent'; } };
let server, base;

before(async () => {
  const app = createApp({ db: openDb(':memory:'), mailer, env: { BASE_URL: 'https://gather.test', ORGANIZER_PASSCODE: 'tinsel' } });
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
const bearer = (session) => ({ Authorization: `Bearer ${session}` });
const lastLinkTo = (email) => {
  const m = [...sent].reverse().find((x) => x.to === email && /#t=/.test(x.text));
  return m && m.text.match(/#t=([\w-]+)/)[1];
};

async function newCircle(name, email, yourName = 'Org') {
  const r = await call('POST', '/api/circles', { name, email, yourName, passcode: 'tinsel' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

test('starting a circle needs the passcode and signs a new organizer in', async () => {
  assert.equal((await call('POST', '/api/circles', { name: 'X', email: 'x@example.com', yourName: 'X' })).status, 401);
  const c = await newCircle('Andersen family', 'chad@example.com', 'Chad');
  assert.ok(c.session);
  const me = (await call('GET', '/api/me', undefined, bearer(c.session))).body;
  assert.equal(me.organizer.email, 'chad@example.com');
  assert.deepEqual(me.circles.map((x) => x.name), ['Andersen family']);
});

test('an existing email must use the emailed link, so nobody can sign in as someone else', async () => {
  await newCircle('First', 'dup@example.com');
  sent.length = 0;
  const r = await call('POST', '/api/circles', { name: 'Sneaky', email: 'dup@example.com', yourName: 'Mallory', passcode: 'tinsel' });
  assert.equal(r.status, 201);
  assert.equal(r.body.session, null);
  assert.equal(r.body.signInSent, true);
  assert.deepEqual(sent.map((m) => m.to), ['dup@example.com']);
});

test('sign-in links: work once, expire, and never reveal who organizes', async () => {
  await newCircle('Smiths', 'sam@example.com', 'Sam');
  sent.length = 0;
  assert.deepEqual((await call('POST', '/api/auth/request', { email: 'nobody@example.com' })).body, { ok: true });
  assert.equal(sent.length, 0);
  assert.deepEqual((await call('POST', '/api/auth/request', { email: 'SAM@example.com' })).body, { ok: true });
  const token = lastLinkTo('sam@example.com');
  assert.ok(token);
  const v = await call('POST', '/api/auth/verify', { token });
  assert.equal(v.status, 200);
  assert.equal(v.body.organizer.email, 'sam@example.com');
  assert.equal((await call('POST', '/api/auth/verify', { token })).status, 400, 'second use refused');
  assert.equal((await call('GET', '/api/me', undefined, bearer(v.body.session))).status, 200);
  await call('POST', '/api/auth/signout', {}, bearer(v.body.session));
  assert.equal((await call('GET', '/api/me', undefined, bearer(v.body.session))).status, 401);
  for (let i = 0; i < 6; i++) await call('POST', '/api/auth/request', { email: 'sam@example.com' });
  assert.equal((await call('POST', '/api/auth/request', { email: 'sam@example.com' })).status, 429);
});

test('circles are private to their organizers', async () => {
  const a = await newCircle('Circle A', 'a@example.com');
  const b = await newCircle('Circle B', 'b@example.com');
  await call('POST', `/api/circles/${a.id}/contacts`, { email: 'secret@example.com', name: 'Secret' }, bearer(a.session));
  assert.equal((await call('GET', `/api/circles/${a.id}`, undefined, bearer(b.session))).status, 404);
  assert.equal((await call('GET', `/api/circles/${a.id}`)).status, 401);
  assert.equal((await call('POST', `/api/circles/${a.id}/contacts`, { email: 'x@example.com' }, bearer(b.session))).status, 404);
  const ev = (await call('POST', `/api/circles/${a.id}/events`, { title: 'A party', startDate: '2026-12-01', endDate: '2026-12-02' }, bearer(a.session))).body;
  assert.equal((await call('GET', `/api/events/${ev.id}/admin`, undefined, bearer(b.session))).status, 403);
  assert.equal((await call('GET', `/api/events/${ev.id}/admin`)).status, 401);
  assert.equal((await call('GET', `/api/events/${ev.id}`, undefined, bearer(b.session))).body.canManage, false);
  assert.equal((await call('GET', `/api/events/${ev.id}`, undefined, bearer(a.session))).body.canManage, true);
});

test('groups, co-organizers and the full event flow', async () => {
  const c = await newCircle('Big family', 'chad2@example.com', 'Chad');
  const auth = bearer(c.session);
  const cid = c.id;

  const cousins = (await call('POST', `/api/circles/${cid}/groups`, { name: 'Cousins' }, auth)).body.group;
  const elders = (await call('POST', `/api/circles/${cid}/groups`, { name: 'Elders' }, auth)).body.group;
  assert.equal((await call('POST', `/api/circles/${cid}/groups`, { name: 'cousins' }, auth)).status, 409);
  const add = (email, name, groupIds = []) => call('POST', `/api/circles/${cid}/contacts`, { email, name, groupIds }, auth);
  const sue = (await add('sue@example.com', 'Aunt Sue', [elders.id])).body.contact;
  await add('bob@example.com', 'Bob', [cousins.id]);
  await add('mia@example.com', 'Mia', [cousins.id]);
  assert.deepEqual(sue.groupIds, [elders.id]);
  // Re-adding with a name updates it; an empty name keeps the old one.
  await add('BOB@example.com', '');
  // Move Sue into both groups.
  const moved = (await call('PATCH', `/api/circles/${cid}/contacts/${sue.id}`, { groupIds: [elders.id, cousins.id] }, auth)).body.contact;
  assert.deepEqual(moved.groupIds.sort(), [cousins.id, elders.id].sort());

  let circle = (await call('GET', `/api/circles/${cid}`, undefined, auth)).body;
  assert.deepEqual(circle.contacts.map((x) => x.name), ['Aunt Sue', 'Bob', 'Mia']);
  assert.deepEqual(circle.contacts.filter((x) => x.groupIds.includes(cousins.id)).map((x) => x.name), ['Aunt Sue', 'Bob', 'Mia']);

  // Co-organizer gets a sign-in email and can then see the circle.
  sent.length = 0;
  const co = await call('POST', `/api/circles/${cid}/organizers`, { email: 'kelsey@example.com', name: 'Kelsey' }, auth);
  assert.equal(co.status, 201);
  assert.match(sent[0].subject, /Chad added you as an organizer of Big family/);
  const kSession = (await call('POST', '/api/auth/verify', { token: lastLinkTo('kelsey@example.com') })).body.session;
  assert.equal((await call('GET', `/api/circles/${cid}`, undefined, bearer(kSession))).status, 200);

  // Create an event inviting the Cousins group.
  sent.length = 0;
  const cousinEmails = circle.contacts.filter((x) => x.groupIds.includes(cousins.id)).map((x) => x.email);
  const created = await call('POST', `/api/circles/${cid}/events`, {
    title: 'Christmas', startDate: '2026-12-18', endDate: '2026-12-28', invitees: [...cousinEmails, 'chad2@example.com'],
  }, auth);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { id, participant: chad } = created.body;
  assert.deepEqual(sent.map((m) => m.to).sort(), ['bob@example.com', 'mia@example.com', 'sue@example.com']);

  // Sue answers through her invite and calls herself "Susan": the organizer's name for her is kept.
  const sueToken = sent.find((m) => m.to === 'sue@example.com').text.match(/\?i=([\w-]+)/)[1];
  const inviteView = (await call('GET', `/api/events/${id}?invite=${sueToken}`)).body;
  assert.equal(inviteView.invite.suggestedName, 'Aunt Sue');
  const susan = (await call('POST', `/api/events/${id}/join`, { name: 'Susan', invite: sueToken })).body.participant;
  circle = (await call('GET', `/api/circles/${cid}`, undefined, auth)).body;
  assert.equal(circle.contacts.find((x) => x.email === 'sue@example.com').name, 'Aunt Sue');

  const bob = (await call('POST', `/api/events/${id}/join`, { name: 'Bob' })).body.participant;
  assert.equal((await call('POST', `/api/events/${id}/join`, { name: ' bob ' })).body.participant.id, bob.id);
  const mark = (p, date, note = '') =>
    call('PUT', `/api/events/${id}/participants/${p.id}/days/${date}`, { note }, { 'X-Participant-Token': p.token });
  await mark(chad, '2026-12-20'); await mark(chad, '2026-12-21');
  await mark(susan, '2026-12-21', 'only after 4pm');
  await mark(bob, '2026-12-20');
  let state = (await mark(bob, '2026-12-21')).body;
  assert.deepEqual(state.best, { total: 3, dates: ['2026-12-21'], count: 3, everyone: true });
  assert.equal((await call('PUT', `/api/events/${id}/participants/${susan.id}/days/2026-12-22`, {}, { 'X-Participant-Token': bob.token })).status, 403);

  // Public view never leaks emails or tokens.
  const pub = JSON.stringify((await call('GET', `/api/events/${id}`)).body);
  assert.ok(!pub.includes('@example.com') && !pub.includes(susan.token));

  // Either organizer can manage it; editing details works and guards the locked date.
  const kAuth = bearer(kSession);
  const admin = (await call('GET', `/api/events/${id}/admin`, undefined, kAuth)).body;
  assert.equal(admin.circle.name, 'Big family');
  assert.deepEqual(admin.invites.map((i) => [i.name, i.responded]), [['Susan', true], ['Bob', false], ['Mia', false]]);
  const edited = await call('PATCH', `/api/events/${id}`, { title: 'Christmas 2026', endDate: '2026-12-24' }, kAuth);
  assert.equal(edited.body.event.title, 'Christmas 2026');
  assert.equal(edited.body.dates.length, 7);

  sent.length = 0;
  assert.equal((await call('POST', `/api/events/${id}/remind`, {}, auth)).body.reminded, 2);
  sent.length = 0;
  await call('POST', `/api/events/${id}/finalize`, { date: '2026-12-21', message: "Grandma's, 2pm" }, auth);
  assert.deepEqual(sent.map((m) => m.to).sort(), ['bob@example.com', 'chad2@example.com', 'mia@example.com', 'sue@example.com']);
  assert.equal((await call('PATCH', `/api/events/${id}`, { startDate: '2026-12-22' }, auth)).status, 400);

  // The circle's event list, then delete.
  circle = (await call('GET', `/api/circles/${cid}`, undefined, auth)).body;
  assert.deepEqual(circle.events.map((e) => [e.title, e.finalDate, e.responses]), [['Christmas 2026', '2026-12-21', 3]]);
  assert.equal((await call('DELETE', `/api/events/${id}`, undefined, kAuth)).status, 200);
  assert.equal((await call('GET', `/api/events/${id}`)).status, 404);

  // Organizers: can't remove the last one.
  const orgs = (await call('GET', `/api/circles/${cid}`, undefined, auth)).body.organizers;
  await call('DELETE', `/api/circles/${cid}/organizers/${orgs[1].id}`, undefined, auth);
  assert.equal((await call('DELETE', `/api/circles/${cid}/organizers/${orgs[0].id}`, undefined, auth)).status, 400);
  assert.equal((await call('GET', `/api/circles/${cid}`, undefined, kAuth)).status, 404);

  // Deleting a group keeps its people.
  await call('DELETE', `/api/circles/${cid}/groups/${cousins.id}`, undefined, auth);
  circle = (await call('GET', `/api/circles/${cid}`, undefined, auth)).body;
  assert.equal(circle.contacts.length, 3);
  assert.deepEqual(circle.groups.map((g) => g.name), ['Elders']);
});

test('validation', async () => {
  const c = await newCircle('Validators', 'v@example.com');
  const bad = (body) => call('POST', `/api/circles/${c.id}/events`, { title: 'x', startDate: '2026-12-01', endDate: '2026-12-02', ...body }, bearer(c.session));
  assert.equal((await bad({ endDate: '2026-11-01' })).status, 400);
  assert.equal((await bad({ startDate: '2026-02-30' })).status, 400);
  assert.equal((await bad({ endDate: '2028-12-01' })).status, 400);
  assert.equal((await bad({ invitees: ['not-an-email'] })).status, 400);
  assert.equal((await bad({ title: '  ' })).status, 400);
  assert.equal((await call('GET', '/api/events/nope')).status, 404);
});

test('failed emails report the reason', async () => {
  const failing = { configured: true, async send() { throw new Error('Missing credentials for "PLAIN"'); } };
  const app = createApp({ db: openDb(':memory:'), mailer: failing, env: {} });
  const s = await new Promise((r) => { const x = app.listen(0, () => r(x)); });
  const url = `http://127.0.0.1:${s.address().port}`;
  const origError = console.error; console.error = () => {};
  const c = await (await fetch(`${url}/api/circles`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'c', email: 'o@example.com', yourName: 'O' }) })).json();
  const body = await (await fetch(`${url}/api/circles/${c.id}/events`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.session}` },
    body: JSON.stringify({ title: 't', startDate: '2026-12-01', endDate: '2026-12-01', invitees: ['a@example.com'] }),
  })).json();
  console.error = origError;
  assert.deepEqual(body.delivery.failed, [{ to: 'a@example.com', error: 'Missing credentials for "PLAIN"' }]);
  s.close();
});
