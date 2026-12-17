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

export const DAY_MINUTES = 1440;
export const STEP = 30; // times are in half-hour steps, counted in minutes from midnight

/** A time of day in minutes, on the half hour: 0 (midnight) to 1440 (the end of the day). */
export function isValidTime(m) {
  return Number.isInteger(m) && m >= 0 && m <= DAY_MINUTES && m % STEP === 0;
}

/**
 * The best time on one day: the most people free at the same moment, for at
 * least `need` minutes. People without hours are free all day.
 *
 * Returns { count, start, end }: start/end is the window when all of those
 * people overlap, or null when they're all free all day (so no time matters).
 */
export function bestSlot(windows, need = STEP) {
  let best = { count: 0, start: null, end: null };
  if (!windows.length) return best;
  for (let t = 0; t + need <= DAY_MINUTES; t += STEP) {
    const here = windows.filter(([s, e]) => s <= t && t + need <= e);
    if (here.length > best.count) {
      const limited = here.filter(([s, e]) => s > 0 || e < DAY_MINUTES);
      best = limited.length
        ? { count: here.length, start: Math.max(...here.map((w) => w[0])), end: Math.min(...here.map((w) => w[1])) }
        : { count: here.length, start: null, end: null };
    }
  }
  return best;
}

/**
 * Pick the best date(s), and the best time on each.
 *
 * A day's score is how many people can be there at the same time, for the
 * event's length (any half hour when no length is set). Then:
 * - If at least one day works for everyone who has responded, the earliest
 *   such day is the single best date.
 * - Otherwise the day(s) with the highest score win; ties are all returned,
 *   in date order.
 *
 * @param {string[]} dates          every date in the event's range, ascending
 * @param {{id:number}[]} people     everyone who has responded
 * @param {{participant_id:number,date:string,start_min?:number|null,end_min?:number|null}[]} availability
 * @param {number|null} durationMin  how long the event runs, if the organizer said
 */
export function computeBest(dates, people, availability, durationMin = null) {
  const total = people.length;
  const need = durationMin || STEP;
  const windows = new Map(dates.map((d) => [d, []]));
  for (const a of availability) {
    if (!windows.has(a.date)) continue;
    const s = a.start_min ?? 0, e = a.end_min ?? DAY_MINUTES;
    windows.get(a.date).push([s, e]);
  }
  const slots = {};
  for (const [d, w] of windows) {
    const slot = bestSlot(w, need);
    if (slot.count) slots[d] = slot;
  }
  const score = (d) => slots[d]?.count ?? 0;

  const result = { total, dates: [], count: 0, everyone: false, slots };
  if (total === 0) return result;

  const everyoneDate = dates.find((d) => score(d) === total);
  if (everyoneDate) return { ...result, dates: [everyoneDate], count: total, everyone: true };

  const max = Math.max(0, ...dates.map(score));
  if (max === 0) return result;
  return { ...result, dates: dates.filter((d) => score(d) === max), count: max };
}
