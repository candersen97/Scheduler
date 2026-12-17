import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBest, datesInRange, isValidDate } from '../src/scheduling.js';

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
  assert.deepEqual(r, { total: 3, dates: ['2026-12-20'], count: 3, everyone: true });
});

test('without a unanimous day, the most popular day wins', () => {
  const r = computeBest(dates, people, av([[1, '2026-12-19'], [2, '2026-12-19'], [3, '2026-12-23']]));
  assert.deepEqual(r, { total: 3, dates: ['2026-12-19'], count: 2, everyone: false });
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
