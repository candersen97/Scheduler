import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestSlot, computeBest, datesInRange, isValidDate } from '../src/scheduling.js';

const dates = datesInRange('2026-12-18', '2026-12-24');
const people = [{ id: 1 }, { id: 2 }, { id: 3 }];
const av = (pairs) => pairs.map(([participant_id, date]) => ({ participant_id, date }));

test('datesInRange is inclusive and crosses month/DST boundaries', () => {
  assert.deepEqual(datesInRange('2026-02-27', '2026-03-02'), ['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02']);
  assert.equal(datesInRange('2026-03-01', '2026-03-31').length, 31);
  assert.equal(datesInRange('2026-11-01', '2026-11-01').length, 1);
});

test('isValidDate rejects impossible dates', () => {
  assert.ok(isValidDate('2028-02-29'));
  assert.ok(!isValidDate('2026-02-29'));
  assert.ok(!isValidDate('2026-1-01'));
  assert.ok(!isValidDate(undefined));
});

test('no responses means no best date', () => {
  assert.deepEqual(computeBest(dates, [], []).dates, []);
});

test('earliest date that works for everyone wins outright', () => {
  const r = computeBest(dates, people, av([
    [1, '2026-12-20'], [2, '2026-12-20'], [3, '2026-12-20'],
    [1, '2026-12-22'], [2, '2026-12-22'], [3, '2026-12-22'],
    [1, '2026-12-18'], [2, '2026-12-18'],
  ]));
  assert.deepEqual({ ...r, slots: undefined }, { total: 3, dates: ['2026-12-20'], count: 3, everyone: true, slots: undefined });
  assert.deepEqual(r.slots['2026-12-20'], { count: 3, start: null, end: null }, 'all-day answers need no time');
});

test('without a unanimous day, the most popular day wins', () => {
  const r = computeBest(dates, people, av([[1, '2026-12-19'], [2, '2026-12-19'], [3, '2026-12-23']]));
  assert.deepEqual({ ...r, slots: undefined }, { total: 3, dates: ['2026-12-19'], count: 2, everyone: false, slots: undefined });
});

test('ties are all returned, in date order', () => {
  const r = computeBest(dates, people, av([
    [1, '2026-12-23'], [2, '2026-12-23'],
    [2, '2026-12-19'], [3, '2026-12-19'],
  ]));
  assert.deepEqual(r.dates, ['2026-12-19', '2026-12-23']);
  assert.equal(r.count, 2);
});

test('someone who marked no days blocks a unanimous result', () => {
  const r = computeBest(dates, people, av([[1, '2026-12-20'], [2, '2026-12-20']]));
  assert.equal(r.everyone, false);
  assert.deepEqual(r.dates, ['2026-12-20']);
});

test('availability outside the range is ignored', () => {
  const r = computeBest(dates, [{ id: 1 }], av([[1, '2027-01-05']]));
  assert.deepEqual(r.dates, []);
});

const h = (n) => n * 60;
const avh = (rows) => rows.map(([participant_id, date, start_min, end_min]) => ({ participant_id, date, start_min, end_min }));

test('hours narrow the day to when everyone overlaps, and suggest the start', () => {
  // Sue after 4pm, Bob noon to 9pm, Kim all day.
  const r = computeBest(dates, people, avh([[1, '2026-12-20', h(16), h(24)], [2, '2026-12-20', h(12), h(21)], [3, '2026-12-20', null, null]]));
  assert.deepEqual(r.dates, ['2026-12-20']);
  assert.equal(r.everyone, true);
  assert.deepEqual(r.slots['2026-12-20'], { count: 3, start: h(16), end: h(21) });
});

test('people free on the same day but not at the same time do not count together', () => {
  // Day 19: three people, but morning and evening never meet. Day 21: two people, same afternoon.
  const r = computeBest(dates, people, avh([
    [1, '2026-12-19', h(8), h(11)], [2, '2026-12-19', h(18), h(22)], [3, '2026-12-19', h(9), h(10)],
    [1, '2026-12-21', h(13), h(17)], [2, '2026-12-21', null, null],
  ]));
  assert.equal(r.slots['2026-12-19'].count, 2);
  assert.deepEqual(r.dates, ['2026-12-19', '2026-12-21']);
});

test("the event's length must fit inside the overlap", () => {
  const rows = avh([[1, '2026-12-20', h(16), h(24)], [2, '2026-12-20', h(12), h(18)], [3, '2026-12-22', null, null], [1, '2026-12-22', null, null], [2, '2026-12-22', null, null]]);
  // A 2-hour party fits 4pm-6pm on the 20th, which is earlier than the 22nd.
  assert.deepEqual(computeBest(dates, people.slice(0, 2), rows, h(2)).dates, ['2026-12-20']);
  // A 3-hour party doesn't fit, so the all-day 22nd wins.
  assert.deepEqual(computeBest(dates, people.slice(0, 2), rows, h(3)).dates, ['2026-12-22']);
});

test('bestSlot reports no time when everyone counted is free all day', () => {
  assert.deepEqual(bestSlot([[0, 1440], [0, 1440]]), { count: 2, start: null, end: null });
  assert.deepEqual(bestSlot([]), { count: 0, start: null, end: null });
});
