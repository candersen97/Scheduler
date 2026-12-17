// Date helpers and the "best date" rule. Dates are plain YYYY-MM-DD strings
// handled in UTC so a browser's time zone can never shift a day.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function datesInRange(start, end) {
  const out = [];
  const d = new Date(start + 'T00:00:00Z');
  const last = new Date(end + 'T00:00:00Z');
  while (d <= last) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function daysBetween(start, end) {
  return Math.round((Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000);
}

/**
 * Pick the best date(s).
 *
 * - If at least one date works for everyone who has responded, the earliest
 *   such date is the single best date.
 * - Otherwise the date(s) with the most people available win; ties are all
 *   returned, in date order.
 *
 * @param {string[]} dates          every date in the event's range, ascending
 * @param {{id:number}[]} people     everyone who has responded
 * @param {{participant_id:number,date:string}[]} availability
 */
export function computeBest(dates, people, availability) {
  const total = people.length;
  const counts = new Map(dates.map((d) => [d, 0]));
  for (const a of availability) {
    if (counts.has(a.date)) counts.set(a.date, counts.get(a.date) + 1);
  }

  const result = { total, dates: [], count: 0, everyone: false };
  if (total === 0) return result;

  const everyoneDate = dates.find((d) => counts.get(d) === total);
  if (everyoneDate) {
    return { total, dates: [everyoneDate], count: total, everyone: true };
  }

  let max = 0;
  for (const c of counts.values()) max = Math.max(max, c);
  if (max === 0) return result;

  return {
    total,
    dates: dates.filter((d) => counts.get(d) === max),
    count: max,
    everyone: false,
  };
}
