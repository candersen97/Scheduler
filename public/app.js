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

function rangeText(ev) {
  const sameYear = ev.startDate.slice(0, 4) === ev.endDate.slice(0, 4);
  const a = fmt(ev.startDate, { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' });
  const b = fmt(ev.endDate, { month: 'short', day: 'numeric', year: 'numeric' });
  return ev.startDate === ev.endDate ? b : `${a} – ${b}`;
}

function todayIso() {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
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

const inviteMessage = (ev) =>
  `Help pick a day for ${ev.title}! Tap the days you're free (${rangeText(ev)}). No sign-up, just your name:`;

function announcement(ev) {
  return `${ev.title} is set for ${fmtLong(ev.finalDate)}!${ev.finalMessage ? `\n\n${ev.finalMessage}` : ''}\n\nDetails:`;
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
  $('#topbar-right').innerHTML = path === '/' || path === '/new' ? '' : '<a href="/new" class="topbar-link" data-link>+ New event</a>';
  let m;
  if ((m = path.match(/^\/e\/([\w-]+)\/admin\/?$/))) return renderAdmin(m[1]);
  if ((m = path.match(/^\/e\/([\w-]+)\/?$/))) return renderEvent(m[1]);
  if (path === '/new') return renderHome(true);
  return renderHome(false);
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

function renderHome(formOnly) {
  const today = todayIso();
  app.innerHTML = `
    ${formOnly ? '<section class="event-head"><h1>New event</h1></section>' : `
    <section class="hero">
      <h1>Find the day that works for everyone.</h1>
      <p>Create an event, text the link to your family or friends, and everyone taps the days they're free. No accounts, no apps. Gather finds the earliest day the most people can make it.</p>
    </section>
    ${myEventsCard()}`}
    <form id="create" class="card stack" novalidate ${formOnly ? '' : 'style="margin-top:16px"'}>
      ${formOnly ? '' : '<h2>Start a new event</h2>'}
      <div class="field"><label for="title">What's the occasion?</label>
        <input id="title" type="text" maxlength="120" placeholder="Family Christmas get-together" required></div>
      <div class="grid-2 collapse">
        <div class="field" style="margin:0"><label for="start">Earliest date</label><input id="start" type="date" min="${today}" required></div>
        <div class="field" style="margin:0"><label for="end">Latest date</label><input id="end" type="date" min="${today}" required></div>
      </div>
      <div class="field"><label for="desc">Details <span class="hint">optional</span></label>
        <textarea id="desc" maxlength="2000" placeholder="Potluck at Grandma's. Bring a dish!"></textarea></div>
      <div class="field"><label for="cname">Your name <span class="hint">shown to everyone</span></label>
        <input id="cname" type="text" maxlength="60" autocomplete="name" value="${esc(store.get('name', ''))}" required></div>
      <button class="btn block" id="create-btn">Create event</button>
      <p class="error" id="create-err"></p>
    </form>`;
  wireMyEvents();

  $('#start').addEventListener('change', (e) => { $('#end').min = e.target.value; if (!$('#end').value || $('#end').value < e.target.value) $('#end').value = e.target.value; });
  $('#create').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#create-err');
    err.textContent = '';
    const btn = $('#create-btn');
    btn.disabled = true;
    btn.textContent = 'Creating…';
    try {
      const body = {
        title: $('#title').value, description: $('#desc').value,
        startDate: $('#start').value, endDate: $('#end').value, creatorName: $('#cname').value,
      };
      const res = await api('POST', '/api/events', body);
      store.set('admin.' + res.id, res.adminKey);
      store.set('me.' + res.id, res.participant);
      store.set('name', res.participant.name);
      rememberEvent(res.id, body.title.trim(), 'organizer');
      renderCreated(res, body);
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
      btn.textContent = 'Create event';
    }
  });
}

function renderCreated(res, body) {
  window.scrollTo(0, 0);
  history.replaceState({}, '', `/e/${res.id}/admin`);
  const ev = { title: body.title.trim(), startDate: body.startDate, endDate: body.endDate };
  app.innerHTML = `
    <section class="event-head"><p class="best-label">Event created</p><h1>${esc(ev.title)}</h1></section>
    <div class="card stack">
      <h2>1. Send the link to your group</h2>
      <p class="muted small">Text it to your family or friends group chat. Anyone with the link can add their days.</p>
      <div class="copy-row"><input type="text" readonly value="${esc(res.shareUrl)}" aria-label="Link for guests"></div>
      <div class="row"><button class="btn" id="share">Share link</button><button class="btn secondary" id="copy">Copy link</button></div>
    </div>
    <div class="card stack" style="margin-top:16px">
      <h2>2. Keep your organizer link</h2>
      <p class="muted small">This device already knows you're the organizer. To manage the event from another phone or computer, use this private link. Text or email it to yourself, but don't share it: anyone with it can change or delete the event.</p>
      <div class="row"><button class="btn secondary" id="save-admin">Send it to myself</button><button class="btn ghost" id="copy-admin">Copy organizer link</button></div>
    </div>
    <div class="card stack" style="margin-top:16px">
      <h2>3. Mark your own days</h2>
      <div class="row"><a class="btn" href="/e/${esc(res.id)}" data-link>Open the calendar</a></div>
    </div>`;
  $('#share').addEventListener('click', () => share(inviteMessage(ev), res.shareUrl));
  $('#copy').addEventListener('click', () => copy(res.shareUrl, 'Link copied'));
  $('#save-admin').addEventListener('click', () => share(`Organizer link for ${ev.title} (keep this private):`, res.adminUrl));
  $('#copy-admin').addEventListener('click', () => copy(res.adminUrl, 'Organizer link copied'));
}

// =====================================================================
// Event page: everyone marks their days here
// =====================================================================
async function renderEvent(id) {
  loading();

  const s = { id, data: null, me: store.get('me.' + id), selected: null, saveTimer: null };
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
      <p class="event-meta">Organized by ${esc(ev.creatorName)} · ${esc(rangeText(ev))}</p>
      ${ev.description ? `<p class="event-desc">${esc(ev.description)}</p>` : ''}
    </section>
    <div id="best"></div>
    <div class="event-layout">
      <div>
        <div id="who"></div>
        <div class="card">
          <div class="legend">
            <span><i class="l-heat"></i>Fewer → more people free</span>
            <span><i class="l-mine"></i>Works for you</span>
            <span><i class="l-best"></i>Best day</span>
          </div>
          <div id="cal"></div>
        </div>
        <div class="card" id="responders"></div>
      </div>
      <div class="panel-col"><div class="card day-panel" id="panel"></div></div>
    </div>`;

  const total = () => s.data.participants.length;
  const myDays = () => s.data.participants.find((p) => p.id === s.me?.id)?.days ?? {};
  const freeOn = (date) => s.data.participants.filter((p) => date in p.days);

  function drawBest() {
    const { event: e, best } = s.data;
    const el = $('#best');
    if (e.finalDate) {
      const going = freeOn(e.finalDate);
      el.innerHTML = `<div class="best final">
        <div class="best-label">It's set</div>
        <div class="best-dates"><button class="best-date" data-date="${e.finalDate}" style="color:#fff">${esc(fmtLong(e.finalDate))}</button></div>
        <p class="muted small">${plural(going.length, 'person', 'people')} said this day works.</p>
        ${e.finalMessage ? `<p class="final-msg">${esc(e.finalMessage)}</p>` : ''}
      </div>`;
    } else if (!best.total) {
      el.innerHTML = `<div class="best"><div class="best-label">Best day so far</div><p style="margin-top:6px">No one has picked days yet. Be the first!</p></div>`;
    } else if (!best.dates.length) {
      el.innerHTML = `<div class="best"><div class="best-label">Best day so far</div><p style="margin-top:6px">${plural(best.total, 'person has', 'people have')} responded, but no days are marked yet.</p></div>`;
    } else if (best.everyone) {
      el.innerHTML = `<div class="best all"><div class="best-label">Best day so far · works for everyone</div>
        <div class="best-dates"><button class="best-date" data-date="${best.dates[0]}">${esc(fmtLong(best.dates[0]))}</button></div>
        <p class="muted small">The earliest day all ${best.total} people who've responded can make it.</p></div>`;
    } else {
      const multi = best.dates.length > 1;
      el.innerHTML = `<div class="best"><div class="best-label">${multi ? `Tied for best · ${best.dates.length} days` : 'Best day so far'}</div>
        <div class="best-dates ${multi ? 'multi' : ''}">${best.dates.map((d) => `<button class="best-date" data-date="${d}">${esc(multi ? fmtMed(d) : fmtLong(d))}</button>`).join('')}</div>
        <p class="muted small">No day works for everyone yet. ${best.count} of ${best.total} people can make ${multi ? 'each of these' : 'it'}.</p></div>`;
    }
    $$('.best-date', el).forEach((b) => b.addEventListener('click', () => { select(b.dataset.date); $(`.day[data-date="${b.dataset.date}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }));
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
    const names = [...s.data.participants].map((p) => p.name).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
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
        const { participant } = await api('POST', `/api/events/${id}/join`, { name });
        s.me = participant;
        store.set('me.' + id, participant);
        store.set('name', participant.name);
        await refresh();
        toast(`Hi ${participant.name}! Now tap the days that work.`);
      } catch (ex) { $('#jerr').textContent = ex.message; }
    });
  }

  function drawCalendar() {
    const { dates, best, event: e } = s.data;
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
        if (!(iso in counts)) { cellList.push({ html: `<div class="day out" aria-hidden="true"><span class="num">${d}</span></div>`, inRange: false }); continue; }
        const c = counts[iso];
        const ratio = t ? c / t : 0;
        const alpha = c ? 0.1 + ratio * 0.7 : 0;
        const cls = ['day', iso in mine && 'mine', bestSet.has(iso) && 'best', e.finalDate === iso && 'final', s.selected === iso && 'selected', alpha > 0.55 && 'dark'].filter(Boolean).join(' ');
        const label = `${fmtLong(iso)}: ${c} of ${t} free${iso in mine ? ', works for you' : ''}${bestSet.has(iso) ? ', best day' : ''}`;
        cells += `<button type="button" class="${cls}" data-date="${iso}" style="background:${alpha ? `rgba(var(--heat),${alpha.toFixed(2)})` : ''}" aria-label="${esc(label)}" aria-pressed="${iso in mine}">
          ${bestSet.has(iso) ? '<span class="star" aria-hidden="true">★</span>' : ''}
          <span class="num">${d}</span>${t ? `<span class="count">${c}/${t}</span>` : ''}
          ${mine[iso] ? '<span class="note-dot" aria-hidden="true"></span>' : ''}</button>`;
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
      el.innerHTML = `<p class="panel-empty">${s.me ? 'Tap a day on the calendar to mark it, add a note like “only after 4pm”, and see who else is free.' : 'Tap any day to see who can make it.'}</p>`;
      return;
    }
    const free = freeOn(d);
    const notFree = s.data.participants.filter((p) => !(d in p.days));
    const mine = myDays();
    const on = d in mine;
    const isBest = !s.data.event.finalDate && s.data.best.dates.includes(d);
    el.innerHTML = `
      <div class="row" style="align-items:flex-start">
        <div style="flex:1;min-width:0"><h2>${esc(fmtLong(d))}</h2>
          <p class="muted small">${free.length} of ${total()} free${isBest ? ' · <span class="pill pill-best">★ Best day</span>' : ''}${s.data.event.finalDate === d ? ' · <span class="pill good">The date</span>' : ''}</p></div>
        <button class="btn ghost small sheet-close" id="pclose" aria-label="Close">Close</button>
      </div>
      ${s.me ? `
        <div style="margin-top:14px">
          <button class="toggle-avail ${on ? 'on' : ''}" id="ptoggle" aria-pressed="${on}"><span class="box"></span>${on ? 'This day works for me' : 'Mark this day as working for me'}</button>
          ${on ? `<div class="field" style="margin-top:12px"><label for="pnote">Any details? <span class="hint">optional</span></label>
            <input type="text" id="pnote" maxlength="200" placeholder="e.g. only available after 4pm" value="${esc(mine[d])}">
            <div class="saving" id="psaving"></div></div>` : ''}
        </div>` : '<p class="notice" style="margin-top:12px">Enter your name above to mark days.</p>'}
      <div style="margin-top:16px">
        <h3 style="margin-bottom:6px">Free (${free.length})</h3>
        ${free.length ? `<ul class="people">${free.map((p) => `<li>${avatar(p.name)}<div><div>${esc(p.name)}${p.id === s.me?.id ? ' <span class="faint">(you)</span>' : ''}</div>${p.days[d] ? `<div class="note">“${esc(p.days[d])}”</div>` : ''}</div></li>`).join('')}</ul>` : '<p class="faint small">No one yet.</p>'}
        ${notFree.length ? `<h3 style="margin:14px 0 6px">Can't make it (${notFree.length})</h3>
          <ul class="people off">${notFree.map((p) => `<li>${avatar(p.name)}<div>${esc(p.name)}${p.id === s.me?.id ? ' <span class="faint">(you)</span>' : ''}</div></li>`).join('')}</ul>` : ''}
      </div>`;
    $('#pclose')?.addEventListener('click', () => select(null));
    $('#ptoggle')?.addEventListener('click', () => setDay(d, !on));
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

  function drawResponders() {
    const people = s.data.participants;
    $('#responders').innerHTML = `
      <div class="card-title"><h2>Who's responded</h2><span class="faint small">${people.length}</span></div>
      ${people.length ? `<div class="responders">${people.map((p) => `<span class="responder">${avatar(p.name)}${esc(p.name)} <span class="faint">${Object.keys(p.days).length}</span></span>`).join('')}</div>`
        : '<p class="faint small">No one yet.</p>'}
      <p class="faint small" style="margin-top:12px">Missing someone? Tap <b>Share</b> to send them the link.</p>`;
  }

  function drawAll() { drawBest(); drawWho(); drawCalendar(); drawPanel(); drawResponders(); }

  function select(date) {
    s.selected = date;
    $$('.day.selected').forEach((b) => b.classList.remove('selected'));
    if (date) $(`.day[data-date="${date}"]`)?.classList.add('selected');
    drawPanel();
  }

  const authHeaders = () => ({ 'X-Participant-Token': s.me.token });
  async function setDay(date, on, note = '') {
    const url = `/api/events/${id}/participants/${s.me.id}/days/${date}`;
    // Optimistic update so taps feel instant.
    const me = s.data.participants.find((p) => p.id === s.me.id);
    if (me) on ? (me.days[date] = me.days[date] ?? note) : delete me.days[date];
    drawCalendar(); drawPanel(); drawWho();
    try {
      s.data = { ...s.data, ...(await api(on ? 'PUT' : 'DELETE', url, on ? { note: me?.days[date] ?? note } : undefined, authHeaders())) };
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
    try {
      s.data = { ...s.data, ...(await api('PUT', `/api/events/${id}/participants/${s.me.id}/days/${date}`, { note }, authHeaders())) };
      if ($('#psaving')) $('#psaving').textContent = 'Saved';
      drawCalendar();
    } catch (ex) { toast(ex.message, true); }
  }

  async function refresh() {
    try {
      const fresh = await api('GET', `/api/events/${id}`, undefined, adminHeaders(id));
      s.data = { ...s.data, ...fresh };
      const typing = ['pnote', 'jname', 'jpick'].includes(document.activeElement?.id);
      drawBest(); drawCalendar(); drawResponders();
      if (!typing) { drawWho(); drawPanel(); }
    } catch { /* keep showing what we have */ }
  }

  $('#cal').addEventListener('click', (e) => {
    const b = e.target.closest('button.day');
    if (!b) return;
    const d = b.dataset.date;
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
  document.addEventListener('keydown', onKey);
  function onKey(e) { if (e.key === 'Escape' && s.selected) select(null); }

  $('#share').addEventListener('click', () => share(inviteMessage(s.data.event), s.data.shareUrl));
  drawAll();

  const poll = setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  const onVis = () => { if (!document.hidden) refresh(); };
  document.addEventListener('visibilitychange', onVis);
  cleanup = () => { document.body.classList.remove('sheet-open'); clearInterval(poll); document.removeEventListener('visibilitychange', onVis); document.removeEventListener('keydown', onKey); };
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

  let bestText;
  if (!d.best.dates.length) bestText = 'No days marked yet.';
  else if (d.best.everyone) bestText = `<strong>${esc(fmtLong(d.best.dates[0]))}</strong> works for all ${total} people who've responded.`;
  else bestText = `No day works for everyone yet. Most people (${d.best.count} of ${total}) can make ${d.best.dates.map((x) => `<strong>${esc(fmtMed(x))}</strong>`).join(', ')}.`;

  app.innerHTML = `
    <section class="event-head">
      <p class="best-label">Organizer</p>
      <div class="row"><h1 style="flex:1;min-width:0">${esc(ev.title)}</h1><a class="btn secondary small" href="/e/${esc(id)}" data-link>Open calendar</a></div>
      <p class="event-meta">${esc(rangeText(ev))} · ${plural(total, 'response')}</p>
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
        ${ev.finalDate ? `<p>Set for <strong>${esc(fmtLong(ev.finalDate))}</strong>.</p>` : `<p class="small">${bestText}</p>`}
        <form id="final" class="stack">
          <div class="field"><label for="fdate">Date</label>
            <select id="fdate">${d.dates.map((x) => `<option value="${x}" ${x === defaultDate ? 'selected' : ''}>${esc(fmtMed(x))} · ${counts[x]} of ${total} free${d.best.dates.includes(x) ? ' ★' : ''}</option>`).join('')}</select></div>
          <div class="field"><label for="fmsg">Details for everyone <span class="hint">time, place, what to bring</span></label>
            <textarea id="fmsg" maxlength="4000" placeholder="Grandma's house, 2pm. Bring a side dish!">${esc(ev.finalMessage || '')}</textarea></div>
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
            const notes = d.participants.filter((p) => p.days[x]).map((p) => `${esc(p.name)}: “${esc(p.days[x])}”`);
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
        <h2>Edit event details</h2>
        <form id="edit" class="stack">
          <div class="field"><label for="e-title">Name</label><input type="text" id="e-title" maxlength="120" value="${esc(ev.title)}" required></div>
          <div class="grid-2 collapse">
            <div class="field" style="margin:0"><label for="e-start">Earliest date</label><input type="date" id="e-start" value="${ev.startDate}" required></div>
            <div class="field" style="margin:0"><label for="e-end">Latest date</label><input type="date" id="e-end" value="${ev.endDate}" required></div>
          </div>
          <div class="field"><label for="e-desc">Details</label><textarea id="e-desc" maxlength="2000">${esc(ev.description)}</textarea></div>
          <p class="faint small">Shrinking the range hides answers for days outside it; widening it again brings them back.</p>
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

  $('#share').addEventListener('click', () => share(inviteMessage(ev), d.shareUrl));
  $('#copy').addEventListener('click', () => copy(d.shareUrl, 'Link copied'));
  $('#save-admin').addEventListener('click', () => share(`Organizer link for ${ev.title} (keep this private):`, d.adminUrl));
  $('#copy-admin').addEventListener('click', () => copy(d.adminUrl, 'Organizer link copied'));
  $('#announce')?.addEventListener('click', () => share(announcement(ev), d.shareUrl));
  $('#announce-copy')?.addEventListener('click', () => copy(`${announcement(ev)}\n${d.shareUrl}`, 'Copied. Paste it into your group text.'));

  $('#edit').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('PATCH', `/api/events/${id}`, { title: $('#e-title').value, description: $('#e-desc').value, startDate: $('#e-start').value, endDate: $('#e-end').value }, hdr);
      toast('Event updated');
      renderAdmin(id);
    } catch (ex) { $('#e-err').textContent = ex.message; }
  });

  $('#final').addEventListener('submit', async (e) => {
    e.preventDefault();
    const date = $('#fdate').value;
    if (!ev.finalDate && !confirm(`Set ${fmtLong(date)} as the date?`)) return;
    $('#fbtn').disabled = true;
    try {
      await api('POST', `/api/events/${id}/finalize`, { date, message: $('#fmsg').value }, hdr);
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
