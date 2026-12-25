// Gather front end: plain JS, no build step.
//
// No accounts. An event is shared by its link. The organizer's device keeps the
// event's secret organizer key (and the organizer can save a private organizer link
// to use on other devices). Each guest's device keeps a token for the name they picked.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const app = $('#app');

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- local storage ----------
const store = {
  get(key, fallback = null) {
    try { const v = localStorage.getItem('gather.' + key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) { try { localStorage.setItem('gather.' + key, JSON.stringify(value)); } catch { /* private mode */ } },
  del(key) { try { localStorage.removeItem('gather.' + key); } catch { /* ignore */ } },
};

function rememberEvent(id, title, role) {
  const all = store.get('events', []);
  const prev = all.find((e) => e.id === id);
  const list = all.filter((e) => e.id !== id);
  list.unshift({ id, title, role: prev?.role === 'organizer' ? 'organizer' : role, at: Date.now() });
  store.set('events', list.slice(0, 30));
}
function forgetEvent(id) {
  store.set('events', store.get('events', []).filter((e) => e.id !== id));
  ['admin.', 'me.'].forEach((k) => store.del(k + id));
}
const adminHeaders = (id) => (store.get('admin.' + id) ? { 'X-Admin-Key': store.get('admin.' + id) } : {});

// ---------- api ----------
async function api(method, url, body, headers = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw Object.assign(new Error("Couldn't reach the server. Check your connection."), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: res.status });
  return data;
}

// ---------- ui helpers ----------
let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), isError ? 5000 : 2600);
}

// Muted tones that sit with the sage theme, all dark enough for white initials.
const COLORS = ['#2f6b61', '#4a6a8a', '#8a6a3a', '#7a5a7a', '#5a7a4a', '#a0584a', '#3f7d8c', '#6a6252', '#8a5068', '#4f6b5a'];
function avatar(name) {
  let h = 0;
  for (const ch of String(name).toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const initials = String(name).trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return `<span class="avatar" style="background:${COLORS[h % COLORS.length]}" aria-hidden="true">${esc(initials)}</span>`;
}

const asDate = (iso) => new Date(iso + 'T00:00:00Z');
const fmt = (iso, opts) => asDate(iso).toLocaleDateString(undefined, { timeZone: 'UTC', ...opts });
const fmtLong = (iso) => fmt(iso, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const fmtMed = (iso) => fmt(iso, { weekday: 'short', month: 'short', day: 'numeric' });
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** "3 days to choose from". A first-to-last range would wrongly suggest the days in between. */
const choicesText = (n) => `${plural(n, 'day')} to choose from`;

function todayIso() {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
}

// ---------- times of day: minutes from midnight, half-hour steps; 1440 = the end of the day ----------
const DAY_END = 1440;
const SLIDER_MIN = 6 * 60; // the hours slider runs from 6 AM to late
const at = (m) => new Date(Date.UTC(2000, 0, 1, 0, m));
/** "4:00 PM" */
const fmtTime = (m) => (m >= DAY_END ? 'late' : at(m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }));
/** "4 PM", "4:30 PM" */
const fmtTimeShort = (m) => (m >= DAY_END ? 'late'
  : at(m).toLocaleTimeString(undefined, { hour: 'numeric', minute: m % 60 ? '2-digit' : undefined, timeZone: 'UTC' }));
/** "4p", "4:30p": for the small calendar squares */
function tinyTime(m) {
  const h = Math.floor(m / 60) % 24, mm = m % 60;
  return `${h % 12 || 12}${mm ? ':' + String(mm).padStart(2, '0') : ''}${h < 12 ? 'a' : 'p'}`;
}
const hasHours = (day) => day && day.start != null;
function hoursText(day) {
  if (!hasHours(day)) return 'All day';
  return `${fmtTimeShort(day.start)} – ${fmtTimeShort(day.end)}`;
}
function tinyHours(day) {
  if (!hasHours(day)) return '';
  return day.end >= DAY_END ? `${tinyTime(day.start)}+` : `${tinyTime(day.start)}–${tinyTime(day.end)}`;
}
function durationText(min) {
  if (!min) return '';
  const h = min / 60;
  return `about ${h} hour${h === 1 ? '' : 's'}`;
}
const DURATIONS = [60, 90, 120, 180, 240, 300, 360, 480];
function durationOptions(selected) {
  return `<option value="">Not sure yet</option>${DURATIONS.map((m) => `<option value="${m}" ${m === selected ? 'selected' : ''}>${m / 60} hour${m === 60 ? '' : 's'}</option>`).join('')}`;
}
const HOUR_PRESETS = [['Morning', 8 * 60, 12 * 60], ['Afternoon', 12 * 60, 17 * 60], ['Evening', 17 * 60, DAY_END], ['Daytime', 9 * 60, 17 * 60]];
/** A timeline bar for someone's hours on a day, on the same 6 AM–late scale as the slider. */
function hoursBar(day) {
  const pos = (m) => (Math.max(0, Math.min(1, (m - SLIDER_MIN) / (DAY_END - SLIDER_MIN))) * 100).toFixed(1);
  const [a, b] = hasHours(day) ? [day.start, day.end] : [SLIDER_MIN, DAY_END];
  return `<div class="tl" aria-hidden="true"><div class="tl-fill" style="left:${pos(a)}%;right:${(100 - pos(b)).toFixed(1)}%"></div></div>`;
}

/** "All day | Only some hours", and when some: presets and a from/to slider. */
function hoursControl(day) {
  const some = hasHours(day);
  const from = some ? Math.max(day.start, SLIDER_MIN) : 16 * 60, to = some ? day.end : DAY_END;
  return `<div class="seg" role="group" aria-label="Which hours">
      <button type="button" data-mode="all" class="${some ? '' : 'on'}" aria-pressed="${!some}">All day</button>
      <button type="button" data-mode="some" class="${some ? 'on' : ''}" aria-pressed="${some}">Only some hours</button></div>
    ${some ? `<div class="hours">
      <div class="chips">${HOUR_PRESETS.map(([name, a, b]) => `<button type="button" class="chip ${a === from && b === to ? 'on' : ''}" data-from="${a}" data-to="${b}">${name}</button>`).join('')}</div>
      <div class="hours-range" style="--from:${(from - SLIDER_MIN) / (DAY_END - SLIDER_MIN)};--to:${(to - SLIDER_MIN) / (DAY_END - SLIDER_MIN)}">
        <div class="track"></div><div class="fill"></div>
        <input type="range" id="hfrom" min="${SLIDER_MIN}" max="${DAY_END}" step="30" value="${from}" aria-label="Free from">
        <input type="range" id="hto" min="${SLIDER_MIN}" max="${DAY_END}" step="30" value="${to}" aria-label="Free until">
      </div>
      <div class="ticks" aria-hidden="true"><span>6a</span><span>9a</span><span>noon</span><span>3p</span><span>6p</span><span>9p</span><span>late</span></div>
      <div class="hours-label" id="hlabel">${esc(fmtTime(from))} to ${esc(fmtTime(to))}</div>
    </div>` : ''}`;
}

/** Wire up an hoursControl inside root. current() gives the day; save(start, end) stores it (null, null = all day). */
function wireHoursControl(root, current, save) {
  $$('.seg button', root).forEach((b) => b.addEventListener('click', () => {
    const some = b.dataset.mode === 'some';
    if (some === hasHours(current())) return;
    save(some ? 16 * 60 : null, some ? DAY_END : null);
  }));
  $$('.hours .chip', root).forEach((b) => b.addEventListener('click', () => save(Number(b.dataset.from), Number(b.dataset.to))));
  const from = $('#hfrom', root), to = $('#hto', root);
  if (!from) return;
  const wrap = $('.hours-range', root);
  const show = (moved) => {
    let a = Number(from.value), b = Number(to.value);
    // Keep at least half an hour between the two ends: push the other one along.
    if (b - a < 30) {
      if (moved === from) { a = Math.min(a, DAY_END - 30); b = a + 30; } else { b = Math.max(b, SLIDER_MIN + 30); a = b - 30; }
      from.value = a; to.value = b;
    }
    wrap.style.setProperty('--from', (a - SLIDER_MIN) / (DAY_END - SLIDER_MIN));
    wrap.style.setProperty('--to', (b - SLIDER_MIN) / (DAY_END - SLIDER_MIN));
    // When both ends are near the right, the "from" handle must be on top to be grabbable.
    from.style.zIndex = a > DAY_END - 120 ? 3 : 1;
    $('#hlabel', root).textContent = `${fmtTime(a)} to ${fmtTime(b)}`;
    $$('.hours .chip', root).forEach((c) => c.classList.toggle('on', Number(c.dataset.from) === a && Number(c.dataset.to) === b));
  };
  for (const el of [from, to]) {
    el.addEventListener('input', () => show(el));
    el.addEventListener('change', () => save(Number(from.value), Number(to.value)));
  }
  show(null);
}

const WEEKDAYS = [...Array(7)].map((_, i) => new Date(Date.UTC(2023, 0, 1 + i)).toLocaleDateString(undefined, { weekday: 'narrow', timeZone: 'UTC' }));
const isoOf = (y, mo, d) => new Date(Date.UTC(y, mo, d)).toISOString().slice(0, 10);
const monthTitle = (y, mo) => new Date(Date.UTC(y, mo, 1)).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * A one-month calendar for picking days, with arrows to move between months.
 * opts: { month: 'YYYY-MM', days: { iso: {start, end} }, focus: iso, onTap(iso), onMonth('YYYY-MM') }
 * Days before today can't be picked.
 */
function pickerHtml({ month, days, focus }) {
  const [y, mo] = month.split('-').map(Number).map((n, i) => (i ? n - 1 : n));
  const today = todayIso();
  const thisMonth = today.slice(0, 7);
  const lead = new Date(Date.UTC(y, mo, 1)).getUTCDay();
  const daysIn = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  let cells = '<div class="day blank"></div>'.repeat(lead);
  for (let d = 1; d <= daysIn; d++) {
    const iso = isoOf(y, mo, d);
    if (iso < today) { cells += `<div class="day out" aria-hidden="true"><span class="num">${d}</span></div>`; continue; }
    const on = iso in days;
    const cls = ['day', 'pick', on && 'mine', on && focus === iso && 'selected'].filter(Boolean).join(' ');
    cells += `<button type="button" class="${cls}" data-date="${iso}" aria-pressed="${on}" aria-label="${esc(fmtLong(iso))}${on ? `, picked${hasHours(days[iso]) ? ` ${esc(hoursText(days[iso]))}` : ''}` : ''}">
      <span class="num">${d}</span>${hasHours(days[iso]) ? `<span class="hrs">${esc(tinyHours(days[iso]))}</span>` : ''}</button>`;
  }
  const count = (m) => Object.keys(days).filter((x) => x.startsWith(m)).length;
  const shift = (n) => { const t = new Date(Date.UTC(y, mo + n, 1)); return t.toISOString().slice(0, 7); };
  const prev = shift(-1), next = shift(1);
  const farthest = new Date(Date.UTC(Number(thisMonth.slice(0, 4)), Number(thisMonth.slice(5)) - 1 + 12, 1));
  const lastMonth = farthest.toISOString().slice(0, 7); // pick up to a year ahead
  const picked = count(month);
  return `<div class="picker">
    <div class="picker-head">
      <button type="button" class="picker-nav" data-month="${prev}" ${month <= thisMonth ? 'disabled' : ''} aria-label="Previous month">‹</button>
      <h3>${esc(monthTitle(y, mo))}${picked ? ` <span class="picker-count">${picked} picked</span>` : ''}</h3>
      <button type="button" class="picker-nav" data-month="${next}" ${next > lastMonth ? 'disabled' : ''} aria-label="Next month">›</button>
    </div>
    <div class="weekdays">${WEEKDAYS.map((w) => `<div>${w}</div>`).join('')}</div>
    <div class="days">${cells}</div>
  </div>`;
}
function mountPicker(el, opts) {
  el.innerHTML = pickerHtml(opts);
  $$('[data-month]', el).forEach((b) => b.addEventListener('click', () => opts.onMonth(b.dataset.month)));
  $$('button.day', el).forEach((b) => b.addEventListener('click', () => opts.onTap(b.dataset.date)));
}

async function copy(text, done = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(done); } catch { prompt('Copy this:', text); }
}

/** Open the phone's share sheet (Messages, WhatsApp…). Where there isn't one, copy instead. */
async function share(text, url) {
  if (navigator.share) {
    try { await navigator.share(url ? { text, url } : { text }); return; }
    catch (e) { if (e.name === 'AbortError') return; /* otherwise fall back to copying */ }
  }
  await copy(url ? `${text}\n${url}` : text, 'Copied. Paste it into your group text.');
}

const inviteMessage = (ev, dates) =>
  `Help pick a day for ${ev.title}! Tap the days you're free (${choicesText(dates.length)}). No sign-up, just your name:`;

const finalText = (ev) => `${fmtLong(ev.finalDate)}${ev.finalTime != null ? ` at ${fmtTime(ev.finalTime)}` : ''}`;
function announcement(ev) {
  return `${ev.title} is set for ${finalText(ev)}!${ev.finalMessage ? `\n\n${ev.finalMessage}` : ''}\n\nDetails:`;
}

// ---------- router ----------
let cleanup = () => {};
function navigate(url, replace = false) {
  history[replace ? 'replaceState' : 'pushState']({}, '', url);
  route();
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
  e.preventDefault();
  navigate(a.getAttribute('href'));
});
window.addEventListener('popstate', route);

function route() {
  cleanup();
  cleanup = () => {};
  window.scrollTo(0, 0);
  const path = location.pathname;
  document.body.classList.toggle('is-home', path === '/');
  $('#topbar-right').innerHTML = path === '/' || path === '/new' ? '' : '<a href="/new" class="topbar-link" data-link>+ New event</a>';
  let m;
  if ((m = path.match(/^\/e\/([\w-]+)\/admin\/?$/))) return renderAdmin(m[1]);
  if ((m = path.match(/^\/e\/([\w-]+)\/?$/))) return renderEvent(m[1]);
  if (path === '/new') return renderWizard();
  return renderHome();
}

function loading() {
  app.innerHTML = '<div class="center-msg"><div class="spinner"></div>Loading…</div>';
}
/** An event that was deleted also leaves this device's list. */
function eventMissing(id, ex) {
  if (ex.status === 404) forgetEvent(id);
  return fatal(ex.status === 404 ? "This event doesn't exist anymore. It may have been deleted. It's been removed from your list." : ex.message);
}
function fatal(msg, extra = '') {
  app.innerHTML = `<div class="center-msg"><h2>Hmm.</h2><p style="margin-top:8px">${esc(msg)}</p>${extra}<p style="margin-top:16px"><a href="/" data-link>Go home</a></p></div>`;
}

// =====================================================================
// Home: create an event, and see the events opened on this device
// =====================================================================
function myEventsCard() {
  const mine = store.get('events', []);
  if (!mine.length) return '';
  return `<section class="card">
    <div class="card-title"><h2>Your events</h2><span class="faint small">on this device</span></div>
    <div class="my-events">${mine.map((e) => `<div class="my-event" data-id="${esc(e.id)}">
      <a href="/e/${esc(e.id)}" data-link><span>${esc(e.title)}</span>
        ${e.role === 'organizer' ? '<span class="pill good">Organizer</span>' : ''}</a>
      <button type="button" class="link-btn small faint" data-hide="${esc(e.id)}" aria-label="Remove ${esc(e.title)} from this list">Remove</button></div>`).join('')}</div>
    <p class="faint small" style="margin-top:8px">Remove only takes an event off this list. To delete an event for everyone, use Organizer tools.</p>
  </section>`;
}

/** Wire up the "Your events" list: remove buttons, and drop events that no longer exist. */
function wireMyEvents() {
  const card = $('.my-events')?.closest('.card');
  if (!card) return;
  const drop = (id) => {
    card.querySelector(`.my-event[data-id="${CSS.escape(id)}"]`)?.remove();
    if (!card.querySelector('.my-event')) card.remove();
  };
  $$('[data-hide]', card).forEach((b) => b.addEventListener('click', () => {
    // Only the list entry goes: the organizer key and your name stay, in case you open the link again.
    store.set('events', store.get('events', []).filter((e) => e.id !== b.dataset.hide));
    drop(b.dataset.hide);
  }));
  // Events deleted elsewhere (another device, or by the organizer) quietly leave the list.
  for (const { id } of store.get('events', [])) {
    fetch(`/api/events/${encodeURIComponent(id)}`, { method: 'HEAD' }).then((r) => {
      if (r.status === 404) { forgetEvent(id); drop(id); }
    }).catch(() => { /* offline: leave the list alone */ });
  }
}

// The event being set up, one step at a time. Kept in memory while the steps go by.
let draft = null;
const newDraft = (title = '') => ({ title, name: store.get('name', ''), isHost: null, days: {}, focus: null, month: todayIso().slice(0, 7), durationMin: null, description: '' });
const STEPS_TOTAL = 5;

function renderHome() {
  app.innerHTML = `<div class="home">
    <div class="tiles" aria-hidden="true"></div>
    <section class="hero">
      <h1>Find the day that works for everyone.</h1>
      <p>Create an event, text the link to your family or friends, and everyone taps the days they're free. No accounts, no apps. Gather finds the earliest day the most people can make it.</p>
    </section>
    ${myEventsCard()}
    <form id="start" class="card stack" novalidate style="margin-top:16px">
      <h2>Start a new event</h2>
      <div class="field"><label for="title">What are you planning?</label>
        <input id="title" type="text" maxlength="120" placeholder="Family Christmas get-together" enterkeyhint="next"></div>
      <button class="btn block">Next</button>
      <p class="error" id="start-err"></p>
    </form></div>`;
  wireMyEvents();
  $('#start').addEventListener('submit', (e) => {
    e.preventDefault();
    const title = $('#title').value.trim();
    if (!title) { $('#start-err').textContent = 'Give your event a name.'; $('#title').focus(); return; }
    draft = newDraft(title);
    navigate('/new?step=2');
  });
}

/** The new-event steps: 1 name, 2 you and hosting, 3 days, 4 how long, 5 details. */
function renderWizard() {
  let step = Number(new URLSearchParams(location.search).get('step')) || 1;
  if (!draft) { draft = newDraft(); step = 1; }
  // Don't skip ahead past a step that isn't filled in (e.g. after a reload).
  if (step > 1 && !draft.title) step = 1;
  if (step > 2 && (!draft.name || draft.isHost === null)) step = 2;
  if (step > 3 && !Object.keys(draft.days).length) step = 3;
  step = Math.min(Math.max(step, 1), STEPS_TOTAL);
  if (Number(new URLSearchParams(location.search).get('step') || 1) !== step) history.replaceState({}, '', `/new?step=${step}`);
  const go = (n) => navigate(`/new?step=${n}`);
  const host = draft.isHost;

  const shell = (title, sub, body, nextLabel = 'Next') => `
    <section class="wizard">
      <div class="wiz-top">
        <div class="wiz-dots" aria-label="Step ${step} of ${STEPS_TOTAL}">${[...Array(STEPS_TOTAL)].map((_, i) => `<span class="${i < step ? 'on' : ''}"></span>`).join('')}</div>
        <span class="faint small">Step ${step} of ${STEPS_TOTAL}</span>
      </div>
      <form id="wiz" class="card wiz-card" novalidate>
        ${draft.title && step > 1 ? `<p class="best-label">${esc(draft.title)}</p>` : ''}
        <h1 class="wiz-title">${title}</h1>
        ${sub ? `<p class="muted wiz-sub">${sub}</p>` : ''}
        <div class="wiz-body">${body}</div>
        <p class="error" id="wiz-err"></p>
        <div class="wiz-nav">
          ${step > 1 ? '<button type="button" class="btn secondary" id="back">Back</button>' : '<a class="btn secondary" href="/" data-link>Cancel</a>'}
          <button class="btn" id="next">${nextLabel}</button>
        </div>
      </form>
    </section>`;
  const fail = (msg) => { $('#wiz-err').textContent = msg; };

  if (step === 1) {
    app.innerHTML = shell('What are you planning?', 'Give it a name everyone will recognize.',
      `<input id="title" type="text" maxlength="120" placeholder="Family Christmas get-together" value="${esc(draft.title)}" aria-label="Event name" enterkeyhint="next">`);
    $('#title').focus();
    $('#wiz').addEventListener('submit', (e) => {
      e.preventDefault();
      draft.title = $('#title').value.trim();
      if (!draft.title) return fail('Give your event a name.');
      go(2);
    });
  }

  if (step === 2) {
    const choice = (val, title, text) => `<button type="button" class="choice ${draft.isHost === val ? 'on' : ''}" data-host="${val}" aria-pressed="${draft.isHost === val}">
      <span class="radio"></span><span><strong>${title}</strong><span class="muted small">${text}</span></span></button>`;
    app.innerHTML = shell('Are you the host?', '',
      `<div class="field"><label for="cname">Your name <span class="hint">shown to everyone</span></label>
        <input id="cname" type="text" maxlength="60" autocomplete="name" value="${esc(draft.name)}" placeholder="e.g. Chad"></div>
      <div class="choices" role="group" aria-label="Are you the host?">
        ${choice(true, "Yes, I'm hosting", "You'll mark the days you're free. Guests can only choose from those days.")}
        ${choice(false, "No, I'm setting it up for someone else", "You'll pick the possible days. You won't be counted as a guest.")}
      </div>`);
    if (!draft.name) $('#cname').focus();
    $$('.choice').forEach((b) => b.addEventListener('click', () => {
      draft.isHost = b.dataset.host === 'true';
      $('#wiz-err').textContent = '';
      $$('.choice').forEach((c) => { c.classList.toggle('on', c === b); c.setAttribute('aria-pressed', c === b); });
    }));
    $('#cname').addEventListener('input', (e) => { draft.name = e.target.value; });
    $('#wiz').addEventListener('submit', (e) => {
      e.preventDefault();
      draft.name = $('#cname').value.trim();
      if (!draft.name) { $('#cname').focus(); return fail('Enter your name.'); }
      if (draft.isHost === null) return fail('Choose whether you’re the host.');
      go(3);
    });
  }

  if (step === 3) {
    app.innerHTML = shell(host ? 'When are you free to host?' : 'Which days could work?',
      host ? 'Tap every day that works for you. Guests will only be able to choose from these days.'
        : 'Tap each possible day. Guests will only be able to choose from these days.',
      `<div id="picker"></div>
       <p class="wiz-summary" id="summary"></p>
       ${host ? '<div id="dayhours"></div>' : ''}`);
    const draw = () => {
      mountPicker($('#picker'), {
        month: draft.month, days: draft.days, focus: host ? draft.focus : null,
        onMonth: (m) => { draft.month = m; draw(); },
        onTap: (d) => {
          const on = d in draft.days;
          if (!host) { on ? delete draft.days[d] : (draft.days[d] = { start: null, end: null }); }
          else if (!on) { draft.days[d] = { start: null, end: null }; draft.focus = d; }   // tap a new day: free all day
          else if (draft.focus === d) { delete draft.days[d]; draft.focus = null; }      // tap it again: undo
          else draft.focus = d;                                                          // tap another of your days: its hours
          $('#wiz-err').textContent = '';
          draw();
        },
      });
      const n = Object.keys(draft.days).length;
      $('#summary').textContent = n ? `${plural(n, 'day')} picked` : 'No days picked yet';
      const box = $('#dayhours');
      if (!box) return;
      const d = draft.focus;
      if (!d || !(d in draft.days)) {
        box.innerHTML = Object.keys(draft.days).length ? '<p class="faint small">Tap one of your days to set hours, or tap it twice to remove it.</p>' : '';
        return;
      }
      box.innerHTML = `<div class="wiz-hours"><h3>${esc(fmtLong(d))}</h3>${hoursControl(draft.days[d])}</div>`;
      wireHoursControl(box, () => draft.days[d], (a, b) => { draft.days[d] = { start: a, end: b }; draw(); });
    };
    draw();
    $('#wiz').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!Object.keys(draft.days).length) return fail(host ? 'Tap at least one day you’re free.' : 'Tap at least one day.');
      go(4);
    });
  }

  if (step === 4) {
    const opts = [[null, 'Not sure yet'], ...DURATIONS.map((m) => [m, `${m / 60} hour${m === 60 ? '' : 's'}`])];
    app.innerHTML = shell('About how long will it last?', 'Optional. It helps Gather suggest a start time when people are only free for part of a day.',
      `<div class="chips big" role="group" aria-label="How long">${opts.map(([m, label]) => `<button type="button" class="chip ${draft.durationMin === m ? 'on' : ''}" data-min="${m ?? ''}">${label}</button>`).join('')}</div>`);
    $$('.chip').forEach((b) => b.addEventListener('click', () => {
      draft.durationMin = b.dataset.min ? Number(b.dataset.min) : null;
      $$('.chip').forEach((c) => c.classList.toggle('on', c === b));
    }));
    $('#wiz').addEventListener('submit', (e) => { e.preventDefault(); go(5); });
  }

  if (step === 5) {
    const dayList = Object.keys(draft.days).sort();
    app.innerHTML = shell('Anything guests should know?', 'Optional: where, what to bring, who’s invited.',
      `<textarea id="desc" maxlength="2000" placeholder="Potluck at Grandma's. Bring a dish!" aria-label="Details">${esc(draft.description)}</textarea>
       <dl class="review">
         <div><dt>Event</dt><dd>${esc(draft.title)} <button type="button" class="link-btn small" data-edit="1">Change</button></dd></div>
         <div><dt>${host ? 'Host' : 'Set up by'}</dt><dd>${esc(draft.name)} <button type="button" class="link-btn small" data-edit="2">Change</button></dd></div>
         <div><dt>${host ? 'Your days' : 'Possible days'}</dt><dd><ul class="review-days">${dayList.map((d) => `<li><span>${esc(fmtMed(d))}</span>${host ? `<span class="muted">${esc(hoursText(draft.days[d]))}</span>` : ''}</li>`).join('')}</ul><button type="button" class="link-btn small" data-edit="3">Change</button></dd></div>
         <div><dt>How long</dt><dd>${draft.durationMin ? esc(durationText(draft.durationMin)) : 'Not set'} <button type="button" class="link-btn small" data-edit="4">Change</button></dd></div>
       </dl>`, 'Create event');
    $('#desc').addEventListener('input', (e) => { draft.description = e.target.value; });
    $$('[data-edit]').forEach((b) => b.addEventListener('click', () => go(Number(b.dataset.edit))));
    $('#wiz').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#next');
      btn.disabled = true;
      btn.textContent = 'Creating…';
      try {
        const body = {
          title: draft.title, creatorName: draft.name, description: $('#desc').value,
          durationMin: draft.durationMin, isHost: host,
          ...(host ? { days: draft.days } : { dates: dayList }),
        };
        const res = await api('POST', '/api/events', body);
        store.set('admin.' + res.id, res.adminKey);
        if (res.participant) store.set('me.' + res.id, res.participant);
        store.set('name', draft.name.trim());
        rememberEvent(res.id, draft.title, 'organizer');
        const made = { ...draft, dayList };
        draft = null;
        renderCreated(res, made);
      } catch (ex) {
        fail(ex.message);
        btn.disabled = false;
        btn.textContent = 'Create event';
      }
    });
  }

  $('#back')?.addEventListener('click', () => history.back());
}

function renderCreated(res, made) {
  window.scrollTo(0, 0);
  history.replaceState({}, '', `/e/${res.id}/admin`);
  $('#topbar-right').innerHTML = '<a href="/new" class="topbar-link" data-link>+ New event</a>';
  const ev = { title: made.title };
  app.innerHTML = `
    <section class="event-head"><p class="best-label">Event created</p><h1>${esc(ev.title)}</h1>
      <p class="event-meta">${esc(choicesText(made.dayList.length))}</p></section>
    <div class="card stack">
      <h2>1. Send the link to your group</h2>
      <p class="muted small">Text it to your family or friends group chat. Anyone with the link can mark which of ${made.isHost ? 'your' : 'these'} days work for them.</p>
      <div class="copy-row"><input type="text" readonly value="${esc(res.shareUrl)}" aria-label="Link for guests"></div>
      <div class="row"><button class="btn" id="share">Share link</button><button class="btn secondary" id="copy">Copy link</button></div>
    </div>
    <div class="card stack" style="margin-top:16px">
      <h2>2. Keep your organizer link</h2>
      <p class="muted small">This device already knows you're the organizer. To manage the event from another phone or computer, use this private link. Text or email it to yourself, but don't share it: anyone with it can change or delete the event.</p>
      <div class="row"><button class="btn secondary" id="save-admin">Send it to myself</button><button class="btn ghost" id="copy-admin">Copy organizer link</button></div>
    </div>
    <div class="card stack" style="margin-top:16px">
      <h2>3. Watch the answers come in</h2>
      <p class="muted small">${made.isHost ? 'Your days are already marked. You can add days or change your hours on the calendar any time.' : 'The calendar shows who can make each day, and the best day so far.'}</p>
      <div class="row"><a class="btn" href="/e/${esc(res.id)}" data-link>Open the calendar</a></div>
    </div>`;
  $('#share').addEventListener('click', () => share(inviteMessage(ev, made.dayList), res.shareUrl));
  $('#copy').addEventListener('click', () => copy(res.shareUrl, 'Link copied'));
  $('#save-admin').addEventListener('click', () => share(`Organizer link for ${ev.title} (keep this private):`, res.adminUrl));
  $('#copy-admin').addEventListener('click', () => copy(res.adminUrl, 'Organizer link copied'));
}

// =====================================================================
// Event page: everyone marks their days here
// =====================================================================
async function renderEvent(id) {
  loading();

  const s = { id, data: null, me: store.get('me.' + id), selected: null, saveTimer: null, saving: null, done: new URLSearchParams(location.search).has('done') };
  try {
    s.data = await api('GET', `/api/events/${id}`, undefined, adminHeaders(id));
  } catch (ex) { return eventMissing(id, ex); }
  // Forget an identity the organizer removed.
  if (s.me && !s.data.participants.some((p) => p.id === s.me.id)) { store.del('me.' + id); s.me = null; }
  rememberEvent(id, s.data.event.title, s.data.canManage ? 'organizer' : 'guest');

  const ev = s.data.event;
  const isAdmin = s.data.canManage;
  app.innerHTML = `
    <section class="event-head">
      <div class="row"><h1 style="flex:1;min-width:0">${esc(ev.title)}</h1>
        <div class="row" style="gap:8px">
          <button class="btn secondary small" id="share">Share</button>
          ${isAdmin ? `<a class="btn small" href="/e/${esc(id)}/admin" data-link>Organizer tools</a>` : ''}
        </div></div>
      <p class="event-meta">${ev.hostId != null ? 'Hosted' : 'Organized'} by ${esc(ev.creatorName)} · <span id="nchoices"></span>${ev.durationMin ? ` · ${esc(durationText(ev.durationMin))}` : ''}</p>
      ${ev.description ? `<p class="event-desc">${esc(ev.description)}</p>` : ''}
    </section>
    <div class="card done-card hidden" id="done-top"></div>
    <div id="best"></div>
    <div class="card done-card hidden" id="done-next"></div>
    <div class="event-layout">
      <div>
        <div id="who"></div>
        <div class="card">
          <div class="legend">
            <span><i class="l-heat"></i>Fewer → more people free</span>
            <span class="host-only hidden"><i class="l-add"></i>Not a choice yet</span>
            <span><i class="l-mine"></i>Works for you</span>
            <span><i class="l-best"></i>Best day</span>
          </div>
          <div id="cal"></div>
        </div>
        <div class="card" id="responders"></div>
      </div>
      <div class="panel-col"><div class="card day-panel" id="panel"></div></div>
    </div>
    <div class="done-bar hidden" id="donebar"><div><span id="donecount"></span><button type="button" class="btn" id="donebtn"></button></div></div>`;

  const total = () => s.data.participants.length;
  /** The host's own days are the event's choices; they can add more on the calendar. */
  const iAmHost = () => s.me != null && s.me.id === s.data.event.hostId;
  const hostTag = (p) => (p.id === s.data.event.hostId ? ' <span class="pill host">Host</span>' : '');
  const myDays = () => s.data.participants.find((p) => p.id === s.me?.id)?.days ?? {};
  const freeOn = (date) => s.data.participants.filter((p) => date in p.days);
  const slotOn = (date) => s.data.best.slots?.[date];
  /** "Saturday, December 26, 2026 · 4:00 PM" when hours narrow the day down. */
  const dateWithTime = (d, long = true) => {
    const slot = slotOn(d);
    const day = long ? fmtLong(d) : fmtMed(d);
    return slot?.start != null ? `${day} · ${long ? fmtTime(slot.start) : fmtTimeShort(slot.start)}` : day;
  };
  const windowText = (slot) => `${fmtTimeShort(slot.start)} – ${fmtTimeShort(slot.end)}`;

  function drawBest() {
    const { event: e, best } = s.data;
    const el = $('#best');
    if (e.finalDate) {
      // Who can make it: everyone free that day, or only those free at the start time if one is set.
      const going = freeOn(e.finalDate).filter((p) => {
        const w = p.days[e.finalDate];
        return e.finalTime == null || !hasHours(w) || (w.start <= e.finalTime && e.finalTime < w.end);
      });
      el.innerHTML = `<div class="best final">
        <div class="best-label">It's set</div>
        <div class="best-dates"><button class="best-date" data-date="${e.finalDate}" style="color:#fff">${esc(fmtLong(e.finalDate))}${e.finalTime != null ? ` · ${esc(fmtTime(e.finalTime))}` : ''}</button></div>
        <p class="muted small">${plural(going.length, 'person', 'people')} said ${e.finalTime != null ? 'that time' : 'this day'} works.</p>
        ${e.finalMessage ? `<p class="final-msg">${esc(e.finalMessage)}</p>` : ''}
      </div>`;
    } else if (!best.total) {
      el.innerHTML = `<div class="best"><div class="best-label">Best day so far</div><p style="margin-top:6px">No one has picked days yet. Be the first!</p></div>`;
    } else if (!best.dates.length) {
      el.innerHTML = `<div class="best"><div class="best-label">Best day so far</div><p style="margin-top:6px">${plural(best.total, 'person has', 'people have')} responded, but no days are marked yet.</p></div>`;
    } else if (best.everyone) {
      const d = best.dates[0], slot = slotOn(d);
      el.innerHTML = `<div class="best all"><div class="best-label">Best ${slot?.start != null ? 'time' : 'day'} so far · works for everyone</div>
        <div class="best-dates"><button class="best-date" data-date="${d}">${esc(dateWithTime(d))}</button></div>
        <p class="muted small">${slot?.start != null
          ? `All ${best.total} people who've responded can make ${esc(windowText(slot))} that day.`
          : `The earliest day all ${best.total} people who've responded can make it.`}</p></div>`;
    } else {
      const multi = best.dates.length > 1;
      const one = slotOn(best.dates[0]);
      el.innerHTML = `<div class="best"><div class="best-label">${multi ? `Tied for best · ${best.dates.length} days` : 'Best day so far'}</div>
        <div class="best-dates ${multi ? 'multi' : ''}">${best.dates.map((d) => `<button class="best-date" data-date="${d}">${esc(dateWithTime(d, !multi))}</button>`).join('')}</div>
        <p class="muted small">No day works for everyone yet. ${best.count} of ${best.total} people can make ${multi ? 'each of these' : 'it'}${!multi && one?.start != null ? `, ${esc(windowText(one))}` : ''}.</p></div>`;
    }
    $$('.best-date', el).forEach((b) => b.addEventListener('click', () => { if (s.done) backToCalendar(); select(b.dataset.date); $(`.day[data-date="${b.dataset.date}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }));
  }

  function drawWho() {
    const el = $('#who');
    if (s.me) {
      const n = Object.keys(myDays()).length;
      el.innerHTML = `<div class="whoami">${avatar(s.me.name)}
        <div style="flex:1;min-width:0"><strong>${esc(s.me.name)}</strong>
          <div class="muted small">${n ? `${plural(n, 'day')} marked. Tap a day to add or change it.` : 'Tap each day that works for you.'}</div></div>
        <button class="link-btn small" id="switch">Not you?</button></div>`;
      $('#switch').addEventListener('click', () => { store.del('me.' + id); s.me = null; drawAll(); });
      return;
    }
    const suggested = store.get('name', '');
    // The host's days set everyone's choices, so only the organizer's devices can pick the host's name.
    const names = s.data.participants.filter((p) => isAdmin || p.id !== s.data.event.hostId).map((p) => p.name).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    const match = names.find((n) => n.toLowerCase() === suggested.toLowerCase());
    const hasList = names.length > 0;
    el.innerHTML = `<div class="card join">
      <h2>${hasList ? 'Who are you?' : "What's your name?"}</h2>
      <p class="muted small" style="margin-top:4px">${hasList
        ? 'Answered before, on any device? Pick your name to pick up where you left off. First time? Choose “I’m new here”.'
        : 'No sign-up needed. Just your name, so everyone knows who can make it.'}</p>
      <form id="join">
        ${hasList ? `<select id="jpick" aria-label="Pick your name">
          <option value="" ${match ? '' : 'selected'} disabled>Pick your name…</option>
          ${names.map((n) => `<option value="${esc(n)}" ${n === match ? 'selected' : ''}>${esc(n)}</option>`).join('')}
          <option value="__new">I’m new here</option>
        </select>` : ''}
        <input type="text" id="jname" maxlength="60" autocomplete="name" placeholder="Type your name, e.g. Uncle Dave" value="${esc(match ? '' : suggested)}" class="${hasList ? 'hidden' : ''}">
        <button class="btn" id="jgo">Start picking days</button>
      </form>
      <p class="error" id="jerr" style="margin-top:6px"></p></div>`;
    const pick = $('#jpick'), nameInput = $('#jname');
    pick?.addEventListener('change', () => {
      const isNew = pick.value === '__new';
      nameInput.classList.toggle('hidden', !isNew);
      if (isNew) nameInput.focus();
    });
    $('#join').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('#jerr').textContent = '';
      let name;
      if (pick && pick.value !== '__new') {
        if (!pick.value) { $('#jerr').textContent = 'Pick your name, or choose “I’m new here”.'; return; }
        name = pick.value;
      } else {
        name = nameInput.value.trim();
        if (!name) { $('#jerr').textContent = 'Type your name.'; nameInput.focus(); return; }
        const existing = names.find((n) => n.toLowerCase() === name.replace(/\s+/g, ' ').toLowerCase());
        if (existing && !confirm(`Someone named “${existing}” has already answered. Is that you?\n\nOK: continue as ${existing}\nCancel: go back and add something to tell you apart (like a last name)`)) return;
      }
      try {
        const { participant } = await api('POST', `/api/events/${id}/join`, { name }, adminHeaders(id));
        s.me = participant;
        store.set('me.' + id, participant);
        store.set('name', participant.name);
        await refresh();
        toast(`Hi ${participant.name}! Tap the days that work.`);
      } catch (ex) { $('#jerr').textContent = ex.message; }
    });
  }

  function drawCalendar() {
    const { dates, best, event: e } = s.data;
    $('#nchoices').textContent = choicesText(dates.length);
    $('.host-only')?.classList.toggle('hidden', !iAmHost());
    const counts = Object.fromEntries(dates.map((d) => [d, 0]));
    for (const p of s.data.participants) for (const d of Object.keys(p.days)) if (d in counts) counts[d]++;
    const mine = myDays();
    const bestSet = new Set(e.finalDate ? [] : best.dates);
    const t = total();

    const months = [];
    const first = asDate(dates[0]), last = asDate(dates[dates.length - 1]);
    for (let m = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1)); m <= last; m.setUTCMonth(m.getUTCMonth() + 1)) {
      months.push(new Date(m));
    }
    const weekdays = [...Array(7)].map((_, i) => new Date(Date.UTC(2023, 0, 1 + i)).toLocaleDateString(undefined, { weekday: 'narrow', timeZone: 'UTC' }));

    $('#cal').innerHTML = months.map((m) => {
      const y = m.getUTCFullYear(), mo = m.getUTCMonth();
      const daysIn = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
      const lead = new Date(Date.UTC(y, mo, 1)).getUTCDay();
      const cellList = Array(lead).fill({ html: '<div class="day blank"></div>', inRange: false });
      for (let d = 1; d <= daysIn; d++) {
        let cells = '';
        const iso = new Date(Date.UTC(y, mo, d)).toISOString().slice(0, 10);
        if (!(iso in counts)) {
          // The host can tap any upcoming day to add it as a choice.
          cellList.push(iAmHost() && iso >= todayIso()
            ? { html: `<button type="button" class="day addable" data-date="${iso}" aria-label="${esc(fmtLong(iso))}: not a choice yet. Tap to add it."><span class="num">${d}</span></button>`, inRange: true }
            : { html: `<div class="day out" aria-hidden="true"><span class="num">${d}</span></div>`, inRange: false });
          continue;
        }
        const c = counts[iso];
        const ratio = t ? c / t : 0;
        const alpha = c ? 0.1 + ratio * 0.7 : 0;
        const cls = ['day', iso in mine && 'mine', bestSet.has(iso) && 'best', e.finalDate === iso && 'final', s.selected === iso && 'selected', alpha > 0.55 && 'dark'].filter(Boolean).join(' ');
        const label = `${fmtLong(iso)}: ${c} of ${t} free${iso in mine ? `, works for you${hasHours(mine[iso]) ? ` ${hoursText(mine[iso])}` : ''}` : ''}${bestSet.has(iso) ? ', best day' : ''}`;
        cells += `<button type="button" class="${cls}" data-date="${iso}" style="background:${alpha ? `rgba(var(--heat),${alpha.toFixed(2)})` : ''}" aria-label="${esc(label)}" aria-pressed="${iso in mine}">
          ${bestSet.has(iso) ? '<span class="star" aria-hidden="true">★</span>' : ''}
          <span class="num">${d}</span>${t ? `<span class="count">${c}/${t}</span>` : ''}
          ${hasHours(mine[iso]) ? `<span class="hrs">${esc(tinyHours(mine[iso]))}</span>` : ''}
          ${mine[iso]?.note ? '<span class="note-dot" aria-hidden="true"></span>' : ''}</button>`;
        cellList.push({ html: cells, inRange: true });
      }
      // Only show the weeks that touch the event's range.
      let cells = '';
      for (let i = 0; i < cellList.length; i += 7) {
        const week = cellList.slice(i, i + 7);
        if (week.some((c) => c.inRange)) cells += week.map((c) => c.html).join('');
      }
      const title = m.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
      return `<div class="month"><h3>${esc(title)}</h3><div class="weekdays">${weekdays.map((w) => `<div>${w}</div>`).join('')}</div><div class="days">${cells}</div></div>`;
    }).join('');
  }

  function drawPanel() {
    const el = $('#panel');
    const d = s.selected;
    el.classList.toggle('open', Boolean(d));
    document.body.classList.toggle('sheet-open', Boolean(d));
    if (!d) {
      el.innerHTML = `<p class="panel-empty">${iAmHost()
        ? 'You’re the host: your days are the only days guests can choose. Tap a faded day to add it, tap one of your days to set hours, or tap it again to remove it.'
        : s.me ? 'Tap a day on the calendar to mark it. A marked day means all day; you can narrow it to certain hours, and see who else is free.' : 'Tap any day to see who can make it.'}</p>`;
      return;
    }
    const free = freeOn(d);
    const notFree = s.data.participants.filter((p) => !(d in p.days));
    const mine = myDays();
    const on = d in mine;
    const isBest = !s.data.event.finalDate && s.data.best.dates.includes(d);
    const anyHours = free.some((p) => hasHours(p.days[d]));
    el.innerHTML = `
      <div class="row" style="align-items:flex-start">
        <div style="flex:1;min-width:0"><h2>${esc(fmtLong(d))}</h2>
          <p class="muted small">${free.length} of ${total()} free${isBest ? ' · <span class="pill pill-best">★ Best day</span>' : ''}${s.data.event.finalDate === d ? ' · <span class="pill good">The date</span>' : ''}</p></div>
        <button class="btn ghost small sheet-close" id="pclose" aria-label="Close">Close</button>
      </div>
      ${s.me ? `
        <div style="margin-top:14px">
          <button class="toggle-avail ${on ? 'on' : ''}" id="ptoggle" aria-pressed="${on}"><span class="box"></span>${iAmHost()
            ? (on ? 'I can host this day' : 'Add this day as a choice') : (on ? 'This day works for me' : 'Mark this day as working for me')}</button>
          ${on ? `${hoursControl(mine[d])}
            <div class="field" style="margin-top:14px"><label for="pnote">Any details? <span class="hint">optional</span></label>
            <input type="text" id="pnote" maxlength="200" placeholder="e.g. bringing the kids" value="${esc(mine[d].note)}">
            <div class="saving" id="psaving"></div></div>` : ''}
        </div>` : '<p class="notice" style="margin-top:12px">Enter your name above to mark days.</p>'}
      <div style="margin-top:16px">
        ${overlapNote(d, free)}
        <h3 style="margin-bottom:6px">Free (${free.length})</h3>
        ${free.length ? `<ul class="people">${free.map((p) => `<li>${avatar(p.name)}<div class="who-free">
          <div class="who-line"><span>${esc(p.name)}${p.id === s.me?.id ? ' <span class="faint">(you)</span>' : ''}${hostTag(p)}</span>${anyHours ? `<span class="faint small">${esc(hoursText(p.days[d]))}</span>` : ''}</div>
          ${anyHours ? hoursBar(p.days[d]) : ''}
          ${p.days[d].note ? `<div class="note">“${esc(p.days[d].note)}”</div>` : ''}</div></li>`).join('')}</ul>` : '<p class="faint small">No one yet.</p>'}
        ${notFree.length ? `<h3 style="margin:14px 0 6px">Can't make it (${notFree.length})</h3>
          <ul class="people off">${notFree.map((p) => `<li>${avatar(p.name)}<div>${esc(p.name)}${p.id === s.me?.id ? ' <span class="faint">(you)</span>' : ''}</div></li>`).join('')}</ul>` : ''}
      </div>`;
    $('#pclose')?.addEventListener('click', () => select(null));
    $('#ptoggle')?.addEventListener('click', () => setDay(d, !on));
    if (on) wireHours(d);
    const note = $('#pnote');
    if (note) {
      note.addEventListener('input', () => {
        $('#psaving').textContent = '…';
        clearTimeout(s.saveTimer);
        s.saveTimer = setTimeout(() => saveNote(d, note.value), 700);
      });
      note.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); note.blur(); } });
      note.addEventListener('blur', () => { if (s.saveTimer) { clearTimeout(s.saveTimer); saveNote(d, note.value); } });
    }
  }

  /** The best overlap on this day, from the server's best-time calculation. */
  function overlapNote(d, free) {
    const slot = slotOn(d);
    if (!slot || slot.start == null || free.length < 2) return '';
    const len = s.data.event.durationMin;
    const who = slot.count === free.length ? `Everyone free can do ${windowText(slot)}` : `Most at once: ${slot.count} of ${free.length}, ${windowText(slot)}`;
    return `<p class="overlap">★ <b>${esc(who)}.</b> Suggested start: ${esc(fmtTime(slot.start))}${len ? ` (${esc(durationText(len))})` : ''}</p>`;
  }

  function wireHours(d) {
    wireHoursControl($('#panel'), () => myDays()[d], (a, b) => saveHours(d, a, b));
  }

  function drawResponders() {
    const people = s.data.participants;
    $('#responders').innerHTML = `
      <div class="card-title"><h2>Who's responded</h2><span class="faint small">${people.length}</span></div>
      ${people.length ? `<div class="responders">${people.map((p) => `<span class="responder">${avatar(p.name)}${esc(p.name)}${p.id === s.data.event.hostId ? ' <span class="faint">(host)</span>' : ''} <span class="faint">${Object.keys(p.days).length}</span></span>`).join('')}</div>`
        : '<p class="faint small">No one yet.</p>'}
      <p class="faint small" style="margin-top:12px">Missing someone? Tap <b>Share</b> to send them the link.</p>`;
  }

  // ---------- "I'm done": a bar while picking, then a summary ----------
  /** Guests finish with a summary. The host set the days, and a locked-in date needs no more answers. */
  const canFinish = () => s.me != null && !iAmHost() && !s.data.event.finalDate;

  function drawDone() {
    if (!canFinish()) s.done = false;
    const showBar = canFinish() && !s.done;
    document.body.classList.toggle('has-done-bar', showBar);
    $('#donebar').classList.toggle('hidden', !showBar);
    $('.event-layout').classList.toggle('hidden', s.done);
    $('#done-top').classList.toggle('hidden', !s.done);
    $('#done-next').classList.toggle('hidden', !s.done);

    const mine = myDays();
    const days = Object.keys(mine).sort();
    if (showBar) {
      $('#donecount').textContent = days.length ? `${plural(days.length, 'day')} picked` : 'Tap the days that work for you';
      const btn = $('#donebtn');
      btn.textContent = days.length ? "I'm done" : 'None work for me';
      btn.classList.toggle('secondary', !days.length);
      return;
    }
    if (!s.done) return;

    const { event: e, best, participants } = s.data;
    const lead = `${e.hostId != null ? 'the host' : 'the organizer'}, ${e.creatorName},`;
    $('#done-top').innerHTML = `
      <h2>Thanks, ${esc(s.me.name)}! Your answer is saved.</h2>
      ${days.length ? `<p class="muted small" style="margin:4px 0 10px">You can make ${plural(days.length, 'day')}:</p>
        <ul class="done-days">${days.map((d) => `<li><span>${esc(fmtMed(d))}</span><span class="muted">${esc(hoursText(mine[d]))}</span>
          ${mine[d].note ? `<span class="note">“${esc(mine[d].note)}”</span>` : ''}</li>`).join('')}</ul>`
        : '<p class="muted" style="margin:4px 0 0">You said none of these days work for you.</p>'}
      <button type="button" class="btn secondary small" id="done-edit" style="margin-top:12px">Change my answer</button>
      <h2 style="margin-top:22px">Where things stand</h2>
      <p class="muted small" style="margin-top:4px">${plural(participants.length, 'person has', 'people have')} answered so far: ${esc(participants.map((p) => (p.id === s.me.id ? 'you' : p.name + (p.id === e.hostId ? ' (host)' : ''))).join(', '))}.</p>`;

    // Does the best day so far work for me? With a suggested time, my hours have to cover it too.
    const works = best.dates.filter((d) => {
      const slot = slotOn(d);
      return d in mine && (!hasHours(mine[d]) || slot?.start == null || (mine[d].start <= slot.start && mine[d].end >= slot.end));
    });
    const fit = !best.dates.length || best.everyone ? ''
      : best.dates.length === 1 ? (works.length ? 'The best day so far works for you.' : "The best day so far isn't one you can make.")
        : works.length ? `You can make ${works.length} of these ${best.dates.length} days.` : "None of these days are ones you can make.";
    $('#done-next').innerHTML = `
      ${fit ? `<p style="margin-bottom:12px"><strong>${esc(fit)}</strong></p>` : ''}
      <h2>What happens next</h2>
      <p class="muted" style="margin-top:4px">The best day can change as more people answer. When ${esc(lead)} locks in the date, it will show on this page, so come back to this same link to check.</p>
      <div class="row" style="margin-top:14px"><button type="button" class="btn secondary" id="done-cal">See the full calendar</button></div>`;
    $('#done-edit').addEventListener('click', backToCalendar);
    $('#done-cal').addEventListener('click', backToCalendar);
  }

  async function finish() {
    const btn = $('#donebtn');
    btn.disabled = true;
    try {
      // Let anything still being saved land, then show what the server really has.
      if (s.saveTimer) { clearTimeout(s.saveTimer); saveNote(s.selected, $('#pnote').value); }
      await s.saving;
      s.data = { ...s.data, ...(await api('GET', `/api/events/${id}`, undefined, adminHeaders(id))) };
      s.done = canFinish();
      s.selected = null;
      if (s.done) history.pushState({}, '', `/e/${id}?done`);
      drawAll();
      window.scrollTo(0, 0);
    } catch (ex) { toast(ex.message, true); } finally { btn.disabled = false; }
  }

  function backToCalendar() {
    s.done = false;
    history.pushState({}, '', `/e/${id}`);
    drawAll();
    window.scrollTo(0, 0);
  }

  function drawAll() { drawBest(); drawWho(); drawCalendar(); drawPanel(); drawResponders(); drawDone(); }

  function select(date) {
    s.selected = date;
    $$('.day.selected').forEach((b) => b.classList.remove('selected'));
    if (date) $(`.day[data-date="${date}"]`)?.classList.add('selected');
    drawPanel();
  }

  const authHeaders = () => ({ 'X-Participant-Token': s.me.token });
  /** Save one of my days, keeping track of it so "I'm done" can wait for it. */
  function send(method, url, body) {
    const req = api(method, url, body, authHeaders());
    s.saving = Promise.allSettled([s.saving, req]);
    return req;
  }
  async function setDay(date, on, note = '') {
    if (!on && iAmHost()) {
      const others = freeOn(date).filter((p) => p.id !== s.me.id).length;
      if (others && !confirm(`Remove ${fmtLong(date)} as a choice? ${plural(others, 'person has', 'people have')} picked it; their answers for it will be hidden.`)) return;
    }
    const url = `/api/events/${id}/participants/${s.me.id}/days/${date}`;
    // Optimistic update so taps feel instant.
    const me = s.data.participants.find((p) => p.id === s.me.id);
    if (me) on ? (me.days[date] = me.days[date] ?? { note, start: null, end: null }) : delete me.days[date];
    drawCalendar(); drawPanel(); drawWho(); drawDone();
    try {
      const day = me?.days[date] ?? { note, start: null, end: null };
      s.data = { ...s.data, ...(await send(on ? 'PUT' : 'DELETE', url, on ? day : undefined)) };
      drawAll();
    } catch (ex) {
      toast(ex.message, true);
      if (ex.status === 403) { store.del('me.' + id); s.me = null; }
      await refresh();
    }
  }

  async function saveNote(date, note) {
    s.saveTimer = null;
    const me = s.data.participants.find((p) => p.id === s.me?.id);
    if (!me || !(date in me.days)) return;
    me.days[date].note = note;
    try {
      s.data = { ...s.data, ...(await send('PUT', `/api/events/${id}/participants/${s.me.id}/days/${date}`, me.days[date])) };
      if ($('#psaving')) $('#psaving').textContent = 'Saved';
      drawCalendar(); drawBest();
    } catch (ex) { toast(ex.message, true); }
  }

  /** Save this day's hours (null, null = all day). Keeps any note being typed. */
  async function saveHours(date, start, end) {
    const me = s.data.participants.find((p) => p.id === s.me?.id);
    if (!me || !(date in me.days)) return;
    const typed = $('#pnote')?.value;
    clearTimeout(s.saveTimer); s.saveTimer = null;
    me.days[date] = { note: typed ?? me.days[date].note, start, end };
    drawCalendar(); drawPanel();
    try {
      s.data = { ...s.data, ...(await send('PUT', `/api/events/${id}/participants/${s.me.id}/days/${date}`, me.days[date])) };
      drawAll();
    } catch (ex) { toast(ex.message, true); await refresh(); }
  }

  async function refresh() {
    try {
      const fresh = await api('GET', `/api/events/${id}`, undefined, adminHeaders(id));
      s.data = { ...s.data, ...fresh };
      const typing = ['pnote', 'jname', 'jpick', 'hfrom', 'hto'].includes(document.activeElement?.id);
      drawBest(); drawCalendar(); drawResponders(); drawDone();
      if (!typing) { drawWho(); drawPanel(); }
    } catch { /* keep showing what we have */ }
  }

  $('#cal').addEventListener('click', (e) => {
    const b = e.target.closest('button.day');
    if (!b) return;
    const d = b.dataset.date;
    if (b.classList.contains('addable')) { s.selected = d; setDay(d, true); return; }
    if (!s.me) {
      select(d);
      if (!s.selected) return;
      ($('#jpick') || $('#jname'))?.focus({ preventScroll: true });
      return;
    }
    const mine = d in myDays();
    if (!mine) { s.selected = d; setDay(d, true); }        // tap an open day: it works for me
    else if (s.selected === d) setDay(d, false);            // tap my selected day again: undo
    else select(d);                                         // tap another of my days: view / add a note
  });
  $('#donebtn').addEventListener('click', finish);
  document.addEventListener('keydown', onKey);
  function onKey(e) { if (e.key === 'Escape' && s.selected) select(null); }

  $('#share').addEventListener('click', () => share(inviteMessage(s.data.event, s.data.dates), s.data.shareUrl));
  drawAll();

  const poll = setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  const onVis = () => { if (!document.hidden) refresh(); };
  document.addEventListener('visibilitychange', onVis);
  cleanup = () => { document.body.classList.remove('sheet-open', 'has-done-bar'); clearInterval(poll); document.removeEventListener('visibilitychange', onVis); document.removeEventListener('keydown', onKey); };
}

// =====================================================================
// Organizer page for one event (needs this event's organizer key)
// =====================================================================
async function renderAdmin(id) {
  const hashKey = new URLSearchParams(location.hash.slice(1)).get('key');
  if (hashKey) {
    store.set('admin.' + id, hashKey);
    history.replaceState({}, '', location.pathname); // keep the key out of the address bar
  }
  loading();
  const hdr = adminHeaders(id);
  let d;
  try { d = await api('GET', `/api/events/${id}`, undefined, hdr); } catch (ex) { return eventMissing(id, ex); }
  if (!d.canManage) {
    if (hdr['X-Admin-Key']) store.del('admin.' + id); // a key that no longer works
    return fatal("This device isn't set up as the organizer of this event. Open the organizer link you saved when you created it, and this device will remember it.",
      `<p style="margin-top:12px"><a class="btn secondary" href="/e/${esc(id)}" data-link>Just view the calendar</a></p>`);
  }
  rememberEvent(id, d.event.title, 'organizer');

  const ev = d.event;
  const counts = Object.fromEntries(d.dates.map((x) => [x, 0]));
  for (const p of d.participants) for (const x of Object.keys(p.days)) if (x in counts) counts[x]++;
  const ranked = d.dates.filter((x) => counts[x] > 0).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
  const total = d.participants.length;
  const defaultDate = ev.finalDate || d.best.dates[0] || d.dates[0];
  const suggestedTime = (x) => d.best.slots?.[x]?.start ?? null;
  const defaultTime = ev.finalDate ? ev.finalTime : suggestedTime(defaultDate);
  const timeOptions = (sel) => `<option value="">No set time</option>${[...Array(48)].map((_, i) => i * 30)
    .map((m) => `<option value="${m}" ${m === sel ? 'selected' : ''}>${esc(fmtTime(m))}</option>`).join('')}`;
  const withTime = (x) => (suggestedTime(x) != null ? ` at ${fmtTimeShort(suggestedTime(x))}` : '');

  let bestText;
  if (!d.best.dates.length) bestText = 'No days marked yet.';
  else if (d.best.everyone) bestText = `<strong>${esc(fmtLong(d.best.dates[0]) + withTime(d.best.dates[0]))}</strong> works for all ${total} people who've responded.`;
  else bestText = `No day works for everyone yet. Most people (${d.best.count} of ${total}) can make ${d.best.dates.map((x) => `<strong>${esc(fmtMed(x))}</strong>`).join(', ')}.`;

  app.innerHTML = `
    <section class="event-head">
      <p class="best-label">Organizer</p>
      <div class="row"><h1 style="flex:1;min-width:0">${esc(ev.title)}</h1><a class="btn secondary small" href="/e/${esc(id)}" data-link>Open calendar</a></div>
      <p class="event-meta">${esc(choicesText(d.dates.length))}${ev.durationMin ? ` · ${esc(durationText(ev.durationMin))}` : ''} · ${plural(total, 'response')}</p>
    </section>
    <div class="admin-grid">
      ${ev.finalDate ? `
      <section class="card stack span-2 announce">
        <h2>Send the news</h2>
        <p class="muted small">Share this with your group text so everyone has the date.</p>
        <pre class="announce-text">${esc(announcement(ev))}\n${esc(d.shareUrl)}</pre>
        <div class="row"><button class="btn" id="announce">Share announcement</button><button class="btn secondary" id="announce-copy">Copy text</button></div>
      </section>` : ''}

      <section class="card stack">
        <h2>Share</h2>
        <p class="muted small">Send this link to your group text. Anyone with it can add their days.</p>
        <div class="copy-row"><input type="text" readonly value="${esc(d.shareUrl)}" aria-label="Link for guests"></div>
        <div class="row"><button class="btn" id="share">Share link</button><button class="btn secondary" id="copy">Copy link</button></div>
        <details style="margin-top:8px"><summary class="link-btn" style="cursor:pointer">Your private organizer link</summary>
          <p class="muted small" style="margin-top:8px">Open this on another phone or computer to manage the event there. Keep it to yourself: anyone with it can change or delete the event.</p>
          <div class="row" style="margin-top:8px"><button class="btn secondary small" id="save-admin">Send it to myself</button><button class="btn ghost small" id="copy-admin">Copy</button></div>
        </details>
      </section>

      <section class="card stack">
        <h2>${ev.finalDate ? 'Final date' : 'Lock in the date'}</h2>
        ${ev.finalDate ? `<p>Set for <strong>${esc(finalText(ev))}</strong>.</p>` : `<p class="small">${bestText}</p>`}
        <form id="final" class="stack">
          <div class="grid-2">
            <div class="field" style="margin:0"><label for="fdate">Date</label>
              <select id="fdate">${d.dates.map((x) => `<option value="${x}" ${x === defaultDate ? 'selected' : ''}>${esc(fmtMed(x))} · ${counts[x]} of ${total} free${d.best.dates.includes(x) ? ' ★' : ''}</option>`).join('')}</select></div>
            <div class="field" style="margin:0"><label for="ftime">Start time</label>
              <select id="ftime">${timeOptions(defaultTime)}</select></div>
          </div>
          <p class="faint small" id="fsuggest"></p>
          <div class="field"><label for="fmsg">Details for everyone <span class="hint">place, what to bring</span></label>
            <textarea id="fmsg" maxlength="4000" placeholder="Grandma's house. Bring a side dish!">${esc(ev.finalMessage || '')}</textarea></div>
          <p class="faint small">The date and details show at the top of the event page. Next you'll get a ready-made message to text everyone.</p>
          <div class="row"><button class="btn" id="fbtn">${ev.finalDate ? 'Update' : 'Lock it in'}</button>
            ${ev.finalDate ? '<button type="button" class="btn secondary" id="reopen">Reopen voting</button>' : ''}</div>
          <p class="error" id="ferr"></p>
        </form>
      </section>

      <section class="card span-2">
        <div class="card-title"><h2>Most popular days</h2><span class="faint small">${plural(total, 'response')}</span></div>
        ${ranked.length ? `<div style="overflow-x:auto"><table class="table"><thead><tr><th>Day</th><th style="width:40%"></th><th class="num">Free</th><th>Notes</th></tr></thead><tbody>
          ${ranked.slice(0, 10).map((x) => {
            const notes = d.participants.filter((p) => p.days[x] && (p.days[x].note || hasHours(p.days[x])))
              .map((p) => `${esc(p.name)}: ${hasHours(p.days[x]) ? esc(hoursText(p.days[x])) : ''}${p.days[x].note ? ` “${esc(p.days[x].note)}”` : ''}`);
            return `<tr><td style="white-space:nowrap">${d.best.dates.includes(x) ? '★ ' : ''}${esc(fmtMed(x))}</td>
              <td><div class="bar"><span style="width:${(counts[x] / total) * 100}%"></span></div></td>
              <td class="num">${counts[x]} / ${total}</td><td class="small muted">${notes.join('<br>')}</td></tr>`;
          }).join('')}</tbody></table></div>` : '<p class="faint small">No days marked yet.</p>'}
      </section>

      <section class="card">
        <div class="card-title"><h2>Responses</h2></div>
        ${d.participants.length ? `<table class="table"><tbody>${d.participants.map((p) => `<tr>
          <td>${esc(p.name)}</td>
          <td class="num faint small">${plural(Object.keys(p.days).length, 'day')}</td>
          <td class="num"><button class="btn danger small" data-remove="${p.id}" data-name="${esc(p.name)}">Remove</button></td></tr>`).join('')}</tbody></table>`
          : '<p class="faint small">No responses yet.</p>'}
        <p class="faint small" style="margin-top:10px">Remove duplicates or mistakes. Their days are removed too.</p>
      </section>

      <section class="card stack">
        <h2>${ev.hostId != null ? 'Your days' : 'Possible days'}</h2>
        <p class="muted small">${ev.hostId != null
          ? 'You’re hosting, so your free days are the only days guests can choose. Days added here count as free all day; set hours on the calendar.'
          : 'Guests can only choose from these days.'} Removing a day hides any answers for it; adding it back brings them back.</p>
        <div id="dpick"></div>
        <p class="wiz-summary" id="dsum"></p>
        <div class="row"><button type="button" class="btn secondary" id="dsave" disabled>Save days</button></div>
        <p class="error" id="derr"></p>
      </section>

      <section class="card stack">
        <h2>Edit event details</h2>
        <form id="edit" class="stack">
          <div class="field"><label for="e-title">Name</label><input type="text" id="e-title" maxlength="120" value="${esc(ev.title)}" required></div>
          <div class="field"><label for="e-dur">About how long?</label><select id="e-dur">${durationOptions(ev.durationMin)}</select></div>
          <div class="field"><label for="e-desc">Details</label><textarea id="e-desc" maxlength="2000">${esc(ev.description)}</textarea></div>
          <div class="row"><button class="btn secondary">Save changes</button></div>
          <p class="error" id="e-err"></p>
        </form>
      </section>

      <section class="card span-2">
        <div class="row"><div style="flex:1;min-width:220px"><h2>Delete this event</h2>
          <p class="muted small" style="margin-top:4px">Removes the event and everyone's answers for good. The link will stop working.</p></div>
          <button class="btn danger" id="delete-event">Delete event</button></div>
      </section>
    </div>`;

  $('#share').addEventListener('click', () => share(inviteMessage(ev, d.dates), d.shareUrl));
  $('#copy').addEventListener('click', () => copy(d.shareUrl, 'Link copied'));
  $('#save-admin').addEventListener('click', () => share(`Organizer link for ${ev.title} (keep this private):`, d.adminUrl));
  $('#copy-admin').addEventListener('click', () => copy(d.adminUrl, 'Organizer link copied'));
  $('#announce')?.addEventListener('click', () => share(announcement(ev), d.shareUrl));
  $('#announce-copy')?.addEventListener('click', () => copy(`${announcement(ev)}\n${d.shareUrl}`, 'Copied. Paste it into your group text.'));

  $('#edit').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('PATCH', `/api/events/${id}`, {
        title: $('#e-title').value, description: $('#e-desc').value,
        durationMin: $('#e-dur').value ? Number($('#e-dur').value) : null,
      }, hdr);
      toast('Event updated');
      renderAdmin(id);
    } catch (ex) { $('#e-err').textContent = ex.message; }
  });

  // The possible days: pick on a calendar, then save.
  const picked = Object.fromEntries(d.dates.map((x) => [x, { start: null, end: null }]));
  const firstUpcoming = d.dates.find((x) => x >= todayIso());
  let pickMonth = (firstUpcoming || todayIso()).slice(0, 7);
  const drawDays = () => {
    mountPicker($('#dpick'), {
      month: pickMonth, days: picked, focus: null,
      onMonth: (m) => { pickMonth = m; drawDays(); },
      onTap: (x) => { x in picked ? delete picked[x] : (picked[x] = { start: null, end: null }); drawDays(); },
    });
    const list = Object.keys(picked).sort();
    $('#dsum').textContent = list.length ? `${plural(list.length, 'day')} picked` : 'No days picked yet';
    $('#dsave').disabled = !list.length || list.join() === d.dates.join();
  };
  drawDays();
  $('#dsave').addEventListener('click', async () => {
    $('#derr').textContent = '';
    try {
      await api('PATCH', `/api/events/${id}`, { dates: Object.keys(picked).sort() }, hdr);
      toast('Days saved');
      renderAdmin(id);
    } catch (ex) { $('#derr').textContent = ex.message; }
  });

  // Picking a date fills in the best start time for it.
  const suggest = () => {
    const x = $('#fdate').value, slot = d.best.slots?.[x];
    $('#fsuggest').textContent = slot?.start != null
      ? `${slot.count} of ${total} can make ${fmtTimeShort(slot.start)} – ${fmtTimeShort(slot.end)} that day, so ${fmtTime(slot.start)} is suggested.`
      : '';
  };
  $('#fdate').addEventListener('change', () => { $('#ftime').value = suggestedTime($('#fdate').value) ?? ''; suggest(); });
  suggest();

  $('#final').addEventListener('submit', async (e) => {
    e.preventDefault();
    const date = $('#fdate').value;
    const time = $('#ftime').value === '' ? null : Number($('#ftime').value);
    const when = `${fmtLong(date)}${time != null ? ` at ${fmtTime(time)}` : ''}`;
    if (!ev.finalDate && !confirm(`Set ${when} as the date?`)) return;
    $('#fbtn').disabled = true;
    try {
      await api('POST', `/api/events/${id}/finalize`, { date, time, message: $('#fmsg').value }, hdr);
      toast('Date saved. Now send the news!');
      await renderAdmin(id);
    } catch (ex) { $('#ferr').textContent = ex.message; $('#fbtn').disabled = false; }
  });
  $('#reopen')?.addEventListener('click', async () => {
    if (!confirm('Clear the final date so people can keep voting?')) return;
    try { await api('POST', `/api/events/${id}/reopen`, {}, hdr); renderAdmin(id); } catch (ex) { toast(ex.message, true); }
  });
  $('#delete-event').addEventListener('click', async () => {
    const typed = prompt(`This permanently deletes “${ev.title}” and everyone's answers.\n\nType DELETE to confirm.`);
    if (typed?.trim().toUpperCase() !== 'DELETE') return;
    try {
      await api('DELETE', `/api/events/${id}`, undefined, hdr);
      forgetEvent(id);
      toast('Event deleted');
      navigate('/');
    } catch (ex) { toast(ex.message, true); }
  });
  $$('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Remove ${b.dataset.name} and all their days?`)) return;
    try { await api('DELETE', `/api/events/${id}/participants/${b.dataset.remove}`, undefined, hdr); renderAdmin(id); }
    catch (ex) { toast(ex.message, true); }
  }));
}

route();
