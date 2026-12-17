// Gather front end: plain JS, no build step.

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
  ['admin.', 'me.', 'invite.'].forEach((k) => store.del(k + id));
}
// Organizer links from before circles existed still work on the device that has them.
const adminHeaders = (id) => (store.get('admin.' + id) ? { 'X-Admin-Key': store.get('admin.' + id) } : {});

// ---------- api ----------
let config = { passcodeRequired: false, mailConfigured: false };
let me = null; // { organizer, circles } when signed in

async function api(method, url, body, headers = {}) {
  const h = { ...headers };
  const session = store.get('session');
  if (session) h.Authorization = 'Bearer ' + session;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw Object.assign(new Error("Couldn't reach the server. Check your connection."), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session) { store.del('session'); me = null; drawTopbar(); }
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: res.status });
  return data;
}

async function loadMe() {
  if (!store.get('session')) { me = null; return null; }
  try { me = await api('GET', '/api/me'); } catch { me = null; }
  drawTopbar();
  return me;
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

const COLORS = ['#c2410c', '#0f766e', '#4b62a8', '#8a5aa8', '#a8853a', '#2f7f99', '#a54a6f', '#5b7a2e', '#6d5d4b', '#b45309'];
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

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Link copied'); } catch { prompt('Copy this link:', text); }
}

function deliveryText(d) {
  if (!d) return '';
  const parts = [];
  if (d.sent) parts.push(`${plural(d.sent, 'email')} sent`);
  if (d.logged) parts.push(`${plural(d.logged, 'email')} written to the server log (email isn't set up yet)`);
  if (d.failed?.length) {
    const reasons = [...new Set(d.failed.map((f) => f.error).filter(Boolean))];
    parts.push(`${d.failed.length} failed: ${d.failed.map((f) => f.to).join(', ')}${reasons.length ? ` (${reasons.join('; ')})` : ''}`);
  }
  return parts.join(' · ');
}

/** Parse "Name <email>" lines (or bare emails). */
function parseList(text) {
  return text.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^(.*?)\s*<([^>]+)>$/);
    return m ? { name: m[1].replace(/^["']|["']$/g, '').trim(), email: m[2].trim() } : { name: '', email: s };
  });
}

// ---------- top bar ----------
function drawTopbar() {
  const right = $('#topbar-right');
  if (!right) return;
  if (me) {
    const circles = me.circles;
    const home = circles.length === 1 ? `/c/${circles[0].id}` : '/';
    right.innerHTML = `<a href="${esc(home)}" class="topbar-link" data-link>${circles.length === 1 ? esc(circles[0].name) : 'My circles'}</a>
      <button class="topbar-link link-btn" id="signout" title="Signed in as ${esc(me.organizer.email)}">Sign out</button>`;
    $('#signout').addEventListener('click', async () => {
      if (!confirm(`Sign out ${me.organizer.email} on this device?`)) return;
      try { await api('POST', '/api/auth/signout', {}); } catch { /* ignore */ }
      store.del('session'); me = null; drawTopbar(); navigate('/');
    });
  } else {
    right.innerHTML = '<a href="/#signin" class="topbar-link" data-link>Organizer sign in</a>';
  }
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
  let m;
  if (path === '/signin') return renderSignIn();
  if ((m = path.match(/^\/c\/([\w-]+)\/new\/?$/))) return renderNewEvent(m[1]);
  if ((m = path.match(/^\/c\/([\w-]+)\/?$/))) return renderCircle(m[1]);
  if ((m = path.match(/^\/e\/([\w-]+)\/admin\/?$/))) return renderAdmin(m[1]);
  if ((m = path.match(/^\/e\/([\w-]+)\/?$/))) return renderEvent(m[1]);
  if (path === '/new') {
    if (me?.circles.length === 1) return navigate(`/c/${me.circles[0].id}/new`, true);
    return navigate('/', true);
  }
  return renderHome();
}

function loading() {
  app.innerHTML = '<div class="center-msg"><div class="spinner"></div>Loading…</div>';
}
function fatal(msg, extra = '') {
  app.innerHTML = `<div class="center-msg"><h2>Hmm.</h2><p style="margin-top:8px">${esc(msg)}</p>${extra}<p style="margin-top:16px"><a href="/" data-link>Go home</a></p></div>`;
}

// =====================================================================
// Contact picker: choose people from a circle's address book, by group or one by one.
// =====================================================================
class ContactPicker {
  /** @param {{circleId:string, contacts:any[], groups:any[], exclude?:string[]}} opts */
  constructor(root, { circleId, contacts, groups, exclude = [] }) {
    this.root = root;
    this.circleId = circleId;
    this.exclude = new Set(exclude.map((e) => e.toLowerCase()));
    this.contacts = contacts;
    this.groups = groups;
    this.selected = new Set();
    this.filter = '';
    root.innerHTML = `
      ${groups.length ? `<div class="small faint" style="margin-bottom:6px">Tap a group to invite everyone in it:</div><div class="chips pk-groups"></div>` : ''}
      <input type="search" class="pk-search" placeholder="Search names or emails" aria-label="Search people" style="margin-top:${groups.length ? 12 : 0}px">
      <div class="row small" style="margin-top:8px">
        <button type="button" class="link-btn pk-all">Select all</button>
        <button type="button" class="link-btn pk-none">Clear</button>
        <span class="spacer"></span>
        <span class="faint pk-count"></span>
      </div>
      <div class="picker-list"></div>
      <div class="field" style="margin-top:14px">
        <label>Add someone new</label>
        <div class="add-person">
          <input type="text" class="pk-name" maxlength="60" placeholder="Name, e.g. Aunt Sue" aria-label="New person's name" autocomplete="off">
          <input type="email" class="pk-email" placeholder="Email address" aria-label="New person's email" autocomplete="off">
          <button type="button" class="btn secondary pk-add">Add</button>
        </div>
        <p class="error pk-err" style="margin-top:6px"></p>
        <p class="faint small" style="margin-top:4px">New people are saved to this circle. Put them in groups on the circle's <a href="/c/${esc(circleId)}?tab=people" data-link>People</a> page.</p>
      </div>`;
    $('.pk-search', root).addEventListener('input', (e) => { this.filter = e.target.value.trim().toLowerCase(); this.draw(); });
    $('.pk-all', root).addEventListener('click', () => { this.visible().forEach((c) => this.selected.add(c.email)); this.draw(); });
    $('.pk-none', root).addEventListener('click', () => { this.selected.clear(); this.draw(); });
    $('.pk-add', root).addEventListener('click', () => this.addOne());
    for (const el of [$('.pk-name', root), $('.pk-email', root)]) {
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.addOne(); } });
    }
    $('.picker-list', root).addEventListener('change', (e) => {
      if (e.target.type !== 'checkbox') return;
      e.target.checked ? this.selected.add(e.target.value) : this.selected.delete(e.target.value);
      this.draw();
    });
    $('.pk-groups', root)?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-group]');
      if (!chip) return;
      const members = this.members(Number(chip.dataset.group));
      const allIn = members.length && members.every((c) => this.selected.has(c.email));
      members.forEach((c) => (allIn ? this.selected.delete(c.email) : this.selected.add(c.email)));
      this.draw();
    });
    this.draw();
  }

  available() { return this.contacts.filter((c) => !this.exclude.has(c.email.toLowerCase())); }
  members(gid) { return this.available().filter((c) => c.groupIds.includes(gid)); }
  visible() {
    return this.available().filter((c) => !this.filter || c.email.toLowerCase().includes(this.filter) || (c.name || '').toLowerCase().includes(this.filter));
  }

  draw() {
    const groupName = new Map(this.groups.map((g) => [g.id, g.name]));
    const chips = $('.pk-groups', this.root);
    if (chips) {
      chips.innerHTML = this.groups.map((g) => {
        const members = this.members(g.id);
        const n = members.filter((c) => this.selected.has(c.email)).length;
        const state = !members.length ? 'empty' : n === members.length ? 'on' : n ? 'some' : '';
        return `<button type="button" class="chip ${state}" data-group="${g.id}" aria-pressed="${state === 'on'}" ${members.length ? '' : 'disabled'}>
          ${state === 'on' ? '✓ ' : ''}${esc(g.name)} <span class="chip-n">${members.length}</span></button>`;
      }).join('');
    }
    const list = $('.picker-list', this.root);
    const items = this.visible();
    if (!this.available().length) {
      list.innerHTML = '<div class="picker-empty">No one saved in this circle yet. Add people below and they\'ll be remembered for next time.</div>';
    } else if (!items.length) {
      list.innerHTML = '<div class="picker-empty">No matches.</div>';
    } else {
      list.innerHTML = items.map((c) => `
        <label class="picker-item">
          <input type="checkbox" value="${esc(c.email)}" ${this.selected.has(c.email) ? 'checked' : ''}>
          ${avatar(c.name || c.email)}
          <span class="who"><div>${esc(c.name || c.email)}</div>
            <div class="faint small">${c.name ? esc(c.email) : ''}${c.groupIds.length ? `${c.name ? ' · ' : ''}${c.groupIds.map((g) => esc(groupName.get(g))).join(', ')}` : ''}</div></span>
        </label>`).join('');
    }
    $('.pk-count', this.root).textContent = this.selected.size ? `${this.selected.size} selected` : '';
    this.onChange?.();
  }

  async addOne() {
    const nameEl = $('.pk-name', this.root), emailEl = $('.pk-email', this.root), err = $('.pk-err', this.root);
    err.textContent = '';
    const email = emailEl.value.trim();
    if (!email) { err.textContent = 'Enter an email address.'; emailEl.focus(); return false; }
    try {
      const { contact } = await api('POST', `/api/circles/${this.circleId}/contacts`, { email, name: nameEl.value.trim() });
      const i = this.contacts.findIndex((c) => c.id === contact.id);
      i >= 0 ? (this.contacts[i] = contact) : this.contacts.push(contact);
      this.contacts.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, undefined, { sensitivity: 'base' }));
      this.exclude.delete(contact.email);
      this.selected.add(contact.email);
      nameEl.value = ''; emailEl.value = '';
      nameEl.focus();
      this.draw();
      toast(`Added ${contact.name || contact.email}`);
      return true;
    } catch (ex) { err.textContent = ex.message; return false; }
  }

  /** Emails picked, including someone typed in but not yet added. */
  async collect() {
    if ($('.pk-email', this.root).value.trim() && !(await this.addOne())) throw new Error('Fix the new person above first.');
    return [...this.selected];
  }
}

// =====================================================================
// Home: signed out it offers sign-in and starting a circle; signed in it lists your circles.
// =====================================================================
function guestEventsCard() {
  const mine = store.get('events', []);
  if (!mine.length) return '';
  return `<section class="card" style="margin-top:16px">
    <div class="card-title"><h2>Events on this device</h2><span class="faint small">ones you've opened here</span></div>
    <div class="my-events">${mine.map((e) => `<a href="/e/${esc(e.id)}" data-link><span>${esc(e.title)}</span>
      <span class="pill ${e.role === 'organizer' ? 'good' : ''}">${e.role === 'organizer' ? 'Organizer' : 'Invited'}</span></a>`).join('')}</div>
  </section>`;
}

async function renderHome() {
  if (store.get('session') && !me) { loading(); await loadMe(); }
  if (me) return renderDashboard();

  app.innerHTML = `
    <section class="hero">
      <h1>Find the day that works for everyone.</h1>
      <p>Pick a range of dates, invite the whole crew by email, and let everyone tap the days they're free. Gather finds the earliest day the most people can make it.</p>
      <div class="steps">
        <div class="step"><b>1. Set a date range</b>Say, the first three weeks of December.</div>
        <div class="step"><b>2. Invite by email</b>Guests never sign up. They just pick their name.</div>
        <div class="step"><b>3. Lock it in</b>See the best day, then email everyone the plan.</div>
      </div>
    </section>
    <div class="home-grid">
      <section class="card stack" id="signin">
        <h2>Organizer sign in</h2>
        <p class="muted small">No password. Enter your email and we'll send you a link that signs you in on this device.</p>
        <form id="signin-form" class="stack">
          <input type="email" id="si-email" autocomplete="email" placeholder="you@example.com" required aria-label="Your email">
          <button class="btn block">Email me a sign-in link</button>
        </form>
        <div id="si-done" class="notice hidden"></div>
      </section>
      <section class="card stack">
        <h2>Start a new circle</h2>
        <p class="muted small">A circle is one family or group, with its own people, groups and events. Got an invite? Just open its link, nothing to set up.</p>
        <form id="circle-form" class="stack">
          <div class="field"><label for="cf-name">Circle name</label><input type="text" id="cf-name" maxlength="80" placeholder="Andersen family" required></div>
          <div class="grid-2 collapse">
            <div class="field" style="margin:0"><label for="cf-you">Your name</label><input type="text" id="cf-you" maxlength="60" autocomplete="name" required></div>
            <div class="field" style="margin:0"><label for="cf-email">Your email</label><input type="email" id="cf-email" autocomplete="email" required></div>
          </div>
          ${config.passcodeRequired ? '<div class="field"><label for="cf-pass">Site passcode <span class="hint">ask whoever runs this site</span></label><input type="password" id="cf-pass" autocomplete="off" required></div>' : ''}
          <button class="btn block">Create circle</button>
          <p class="error" id="cf-err"></p>
        </form>
      </section>
    </div>
    ${guestEventsCard()}`;

  if (location.hash === '#signin') $('#si-email').focus();
  $('#signin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#si-email').value.trim();
    const btn = $('#signin-form button');
    btn.disabled = true;
    try {
      await api('POST', '/api/auth/request', { email });
      $('#si-done').innerHTML = `If <strong>${esc(email)}</strong> organizes a circle here, a sign-in link is on its way. Open it on this device. Check Spam if it doesn't arrive in a minute or two.`;
      $('#si-done').classList.remove('hidden');
      $('#signin-form').classList.add('hidden');
    } catch (ex) { toast(ex.message, true); btn.disabled = false; }
  });
  $('#circle-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#cf-err').textContent = '';
    try {
      const r = await api('POST', '/api/circles', {
        name: $('#cf-name').value, yourName: $('#cf-you').value, email: $('#cf-email').value, passcode: $('#cf-pass')?.value,
      });
      if (r.session) {
        store.set('session', r.session);
        await loadMe();
        navigate(`/c/${r.id}`);
      } else {
        app.innerHTML = `<div class="card stack" style="max-width:520px;margin:30px auto"><h2>Check your email</h2>
          <p>Your circle is ready. Since <strong>${esc($('#cf-email').value)}</strong> already organizes here, we've emailed you a sign-in link. Open it on this device to get to your new circle.</p></div>`;
      }
    } catch (ex) { $('#cf-err').textContent = ex.message; }
  });
}

function renderDashboard() {
  const circles = me.circles;
  app.innerHTML = `
    <section class="event-head">
      <p class="best-label">Signed in as ${esc(me.organizer.name || me.organizer.email)}</p>
      <h1>Your circles</h1>
    </section>
    <div class="circle-cards">
      ${circles.map((c) => `<a class="card circle-card" href="/c/${esc(c.id)}" data-link>
        <h2>${esc(c.name)}</h2>
        <p class="muted small">${plural(c.eventCount, 'event')} · ${plural(c.contactCount, 'person', 'people')}</p></a>`).join('')}
      <button class="card circle-card new" id="new-circle"><h2>+ Start another circle</h2><p class="muted small">For a different family or group</p></button>
    </div>
    <form id="nc-form" class="card stack hidden" style="margin-top:16px;max-width:520px">
      <h2>New circle</h2>
      <div class="field"><label for="nc-name">Circle name</label><input type="text" id="nc-name" maxlength="80" placeholder="Smith family reunion" required></div>
      ${config.passcodeRequired ? '<div class="field"><label for="nc-pass">Site passcode</label><input type="password" id="nc-pass" autocomplete="off" required></div>' : ''}
      <div class="row"><button class="btn">Create circle</button><button type="button" class="btn secondary" id="nc-cancel">Cancel</button></div>
      <p class="error" id="nc-err"></p>
    </form>
    ${guestEventsCard()}`;
  $('#new-circle').addEventListener('click', () => { $('#nc-form').classList.remove('hidden'); $('#nc-name').focus(); });
  $('#nc-cancel').addEventListener('click', () => $('#nc-form').classList.add('hidden'));
  $('#nc-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('POST', '/api/circles', { name: $('#nc-name').value, passcode: $('#nc-pass')?.value });
      await loadMe();
      navigate(`/c/${r.id}`);
    } catch (ex) { $('#nc-err').textContent = ex.message; }
  });
}

async function renderSignIn() {
  const token = new URLSearchParams(location.hash.slice(1)).get('t');
  history.replaceState({}, '', '/signin'); // keep the token out of the address bar and history
  if (!token) return navigate('/', true);
  loading();
  try {
    const r = await api('POST', '/api/auth/verify', { token });
    store.set('session', r.session);
    await loadMe();
    toast(`Signed in as ${r.organizer.name || r.organizer.email}`);
    navigate(me?.circles.length === 1 ? `/c/${me.circles[0].id}` : '/', true);
  } catch (ex) {
    fatal(ex.message, '<p style="margin-top:12px"><a class="btn" href="/#signin" data-link>Get a new link</a></p>');
  }
}

// =====================================================================
// Circle page: events, people & groups, organizers
// =====================================================================
async function renderCircle(cid) {
  if (!store.get('session')) return navigate('/#signin', true);
  loading();
  let d;
  try { d = await api('GET', `/api/circles/${cid}`); } catch (ex) {
    if (ex.status === 401) return navigate('/#signin', true);
    return fatal(ex.message);
  }
  const tab = new URLSearchParams(location.search).get('tab') || 'events';
  const groupName = new Map(d.groups.map((g) => [g.id, g.name]));
  const reload = (t = tab) => navigate(`/c/${cid}${t === 'events' ? '' : `?tab=${t}`}`, true);

  app.innerHTML = `
    <section class="event-head">
      ${me?.circles.length > 1 ? '<p class="small"><a href="/" data-link>← All circles</a></p>' : ''}
      <div class="row"><h1 style="flex:1;min-width:0">${esc(d.circle.name)}</h1>
        <button class="btn ghost small" id="rename">Rename</button></div>
      <p class="event-meta">${plural(d.events.length, 'event')} · ${plural(d.contacts.length, 'person', 'people')} · ${plural(d.groups.length, 'group')}</p>
    </section>
    ${d.mailConfigured ? '' : '<p class="notice" style="margin-bottom:16px">Email isn\'t set up on this server yet, so emails are written to the server log instead of sent.</p>'}
    <nav class="tabs" role="tablist">
      ${[['events', 'Events'], ['people', 'People & groups'], ['organizers', 'Organizers']].map(([k, label]) =>
        `<a href="/c/${esc(cid)}${k === 'events' ? '' : `?tab=${k}`}" data-link role="tab" aria-selected="${tab === k}" class="tab ${tab === k ? 'on' : ''}">${label}</a>`).join('')}
    </nav>
    <div id="tab"></div>`;

  $('#rename').addEventListener('click', async () => {
    const name = prompt('Circle name', d.circle.name);
    if (!name || name.trim() === d.circle.name) return;
    try { await api('PATCH', `/api/circles/${cid}`, { name }); await loadMe(); reload(); } catch (ex) { toast(ex.message, true); }
  });

  const el = $('#tab');
  if (tab === 'events') {
    el.innerHTML = `
      <div class="row" style="margin-bottom:14px"><a class="btn" href="/c/${esc(cid)}/new" data-link>+ New event</a></div>
      ${d.events.length ? `<div class="event-list">${d.events.map((e) => `
        <a class="card event-row" href="/e/${esc(e.id)}/admin" data-link>
          <div style="flex:1;min-width:0"><h3>${esc(e.title)}</h3>
            <p class="muted small">${esc(rangeText(e))}</p></div>
          ${e.finalDate ? `<span class="pill good">Set: ${esc(fmtMed(e.finalDate))}</span>`
            : `<span class="pill">${plural(e.responses, 'response')}${e.invited ? ` · ${e.invited} invited` : ''}</span>`}
        </a>`).join('')}</div>`
        : '<div class="card"><p class="muted">No events yet. Create one, pick a date range, and invite people from this circle.</p></div>'}`;
  }

  if (tab === 'people') {
    let filter = new URLSearchParams(location.search).get('g');
    filter = filter ? Number(filter) : null;
    const shown = filter ? d.contacts.filter((c) => c.groupIds.includes(filter)) : d.contacts;
    el.innerHTML = `
      <section class="card">
        <div class="card-title"><h2>Groups</h2><button class="btn secondary small" id="new-group">+ New group</button></div>
        <p class="muted small" style="margin-bottom:10px">Groups let you invite a whole branch of the family with one tap, like “Andersen side” or “Cousins”. A person can be in several.</p>
        <div class="chips">
          <a class="chip ${filter ? '' : 'on'}" href="/c/${esc(cid)}?tab=people" data-link>Everyone <span class="chip-n">${d.contacts.length}</span></a>
          ${d.groups.map((g) => `<a class="chip ${filter === g.id ? 'on' : ''}" href="/c/${esc(cid)}?tab=people&g=${g.id}" data-link>${esc(g.name)} <span class="chip-n">${d.contacts.filter((c) => c.groupIds.includes(g.id)).length}</span></a>`).join('')}
        </div>
        ${filter ? `<div class="row small" style="margin-top:10px"><button class="link-btn" id="rename-group">Rename “${esc(groupName.get(filter))}”</button><button class="link-btn danger-link" id="delete-group">Delete group</button></div>` : ''}
      </section>

      <section class="card">
        <div class="card-title"><h2>${filter ? esc(groupName.get(filter)) : 'Everyone'}</h2><span class="faint small">${plural(shown.length, 'person', 'people')}</span></div>
        <form id="add-person" class="add-person">
          <input type="text" id="ap-name" maxlength="60" placeholder="Name, e.g. Aunt Sue" aria-label="Name">
          <input type="email" id="ap-email" placeholder="Email address" aria-label="Email" required>
          <button class="btn secondary">Add${filter ? ` to ${esc(groupName.get(filter))}` : ''}</button>
        </form>
        <details class="small" style="margin-top:8px"><summary class="link-btn" style="cursor:pointer">Paste a whole list</summary>
          <textarea id="ap-bulk" rows="4" style="margin-top:8px" placeholder="Aunt Sue <sue@example.com>&#10;Uncle Dave <dave@example.com>"></textarea>
          <p class="faint" style="margin-top:4px">One person per line, written as <code>Name &lt;email&gt;</code> (or just the email).</p>
          <button type="button" class="btn secondary small" id="ap-bulk-go" style="margin-top:8px">Add these${filter ? ` to ${esc(groupName.get(filter))}` : ''}</button>
        </details>
        <p class="error" id="ap-err" style="margin-top:6px"></p>
        ${shown.length ? `<div class="people-table">${shown.map((c) => `
          <div class="person" data-id="${c.id}">
            ${avatar(c.name || c.email)}
            <div class="person-main">
              <input type="text" class="p-name" value="${esc(c.name || '')}" placeholder="Add a name" maxlength="60" aria-label="Name for ${esc(c.email)}">
              <div class="faint small email-cell">${esc(c.email)}</div>
              ${d.groups.length ? `<div class="chips small-chips">${d.groups.map((g) => `<button type="button" class="chip ${c.groupIds.includes(g.id) ? 'on' : ''}" data-toggle-group="${g.id}" aria-pressed="${c.groupIds.includes(g.id)}">${c.groupIds.includes(g.id) ? '✓ ' : '+ '}${esc(g.name)}</button>`).join('')}</div>` : ''}
            </div>
            <button class="btn ghost small p-remove" aria-label="Remove ${esc(c.name || c.email)}">Remove</button>
          </div>`).join('')}</div>` : `<p class="faint small" style="margin-top:12px">${filter ? 'No one in this group yet. Add people above, or tap the group under a person on the Everyone list.' : 'No one yet. Add people above.'}</p>`}
      </section>`;

    $('#new-group').addEventListener('click', async () => {
      const name = prompt('Name the group (e.g. "Andersen side", "Cousins", "Grandkids")');
      if (!name?.trim()) return;
      try {
        const { group } = await api('POST', `/api/circles/${cid}/groups`, { name });
        navigate(`/c/${cid}?tab=people&g=${group.id}`, true);
      } catch (ex) { toast(ex.message, true); }
    });
    $('#rename-group')?.addEventListener('click', async () => {
      const name = prompt('Group name', groupName.get(filter));
      if (!name?.trim()) return;
      try { await api('PATCH', `/api/circles/${cid}/groups/${filter}`, { name }); navigate(location.pathname + location.search, true); } catch (ex) { toast(ex.message, true); }
    });
    $('#delete-group')?.addEventListener('click', async () => {
      if (!confirm(`Delete the group “${groupName.get(filter)}”? The people stay in the circle.`)) return;
      try { await api('DELETE', `/api/circles/${cid}/groups/${filter}`); reload('people'); } catch (ex) { toast(ex.message, true); }
    });
    const addPeople = async (entries) => {
      const failed = [];
      for (const e of entries) {
        try { await api('POST', `/api/circles/${cid}/contacts`, { ...e, groupIds: filter ? [filter] : [] }); }
        catch (ex) { failed.push(ex.message); }
      }
      return failed;
    };
    $('#add-person').addEventListener('submit', async (e) => {
      e.preventDefault();
      const failed = await addPeople([{ name: $('#ap-name').value.trim(), email: $('#ap-email').value.trim() }]);
      if (failed.length) { $('#ap-err').textContent = failed.join(' '); return; }
      toast('Added');
      navigate(location.pathname + location.search, true);
      setTimeout(() => $('#ap-name')?.focus(), 50);
    });
    $('#ap-bulk-go').addEventListener('click', async () => {
      const entries = parseList($('#ap-bulk').value);
      if (!entries.length) return;
      const failed = await addPeople(entries);
      toast(`Added ${entries.length - failed.length} of ${entries.length}`, failed.length > 0);
      if (failed.length) { $('#ap-err').textContent = failed.join(' '); return; }
      navigate(location.pathname + location.search, true);
    });
    el.addEventListener('change', async (e) => {
      if (!e.target.classList.contains('p-name')) return;
      const id = Number(e.target.closest('.person').dataset.id);
      try { await api('PATCH', `/api/circles/${cid}/contacts/${id}`, { name: e.target.value }); toast('Name saved'); } catch (ex) { toast(ex.message, true); }
    });
    el.addEventListener('keydown', (e) => { if (e.target.classList.contains('p-name') && e.key === 'Enter') e.target.blur(); });
    el.addEventListener('click', async (e) => {
      const row = e.target.closest('.person');
      if (!row) return;
      const c = d.contacts.find((x) => x.id === Number(row.dataset.id));
      const tg = e.target.closest('[data-toggle-group]');
      if (tg) {
        const gid = Number(tg.dataset.toggleGroup);
        const groupIds = c.groupIds.includes(gid) ? c.groupIds.filter((x) => x !== gid) : [...c.groupIds, gid];
        try {
          await api('PATCH', `/api/circles/${cid}/contacts/${c.id}`, { groupIds });
          c.groupIds = groupIds;
          const on = groupIds.includes(gid);
          tg.classList.toggle('on', on);
          tg.setAttribute('aria-pressed', on);
          tg.textContent = `${on ? '✓ ' : '+ '}${groupName.get(gid)}`;
        } catch (ex) { toast(ex.message, true); }
      }
      if (e.target.closest('.p-remove')) {
        if (!confirm(`Remove ${c.name || c.email} from this circle? Past events keep their answers.`)) return;
        try { await api('DELETE', `/api/circles/${cid}/contacts/${c.id}`); row.remove(); toast('Removed'); } catch (ex) { toast(ex.message, true); }
      }
    });
  }

  if (tab === 'organizers') {
    el.innerHTML = `
      <section class="card">
        <div class="card-title"><h2>Organizers</h2></div>
        <p class="muted small" style="margin-bottom:10px">Organizers can see this circle's people, create events and lock in dates. They sign in with an emailed link, with no password. Guests never need to be organizers.</p>
        <div class="people-table">${d.organizers.map((o) => `
          <div class="person">${avatar(o.name || o.email)}
            <div class="person-main"><div>${esc(o.name || o.email)}${o.id === me?.organizer.id ? ' <span class="faint">(you)</span>' : ''}</div><div class="faint small email-cell">${esc(o.email)}</div></div>
            ${d.organizers.length > 1 ? `<button class="btn ghost small" data-remove-org="${o.id}" data-name="${esc(o.name || o.email)}">Remove</button>` : ''}
          </div>`).join('')}</div>
      </section>
      <form class="card stack" id="add-org">
        <h2>Add an organizer</h2>
        <p class="muted small">They'll get an email with a link to sign in. Handy for a cousin who runs the summer reunion, or a backup in case you lose access to your email.</p>
        <div class="add-person">
          <input type="text" id="ao-name" maxlength="60" placeholder="Their name" aria-label="Their name">
          <input type="email" id="ao-email" placeholder="Their email" aria-label="Their email" required>
          <button class="btn">Add</button>
        </div>
        <p class="error" id="ao-err"></p>
      </form>`;
    $('#add-org').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const r = await api('POST', `/api/circles/${cid}/organizers`, { name: $('#ao-name').value, email: $('#ao-email').value });
        toast(r.delivery.failed.length ? `Added, but the email failed: ${deliveryText(r.delivery)}` : `Added. ${r.organizer.name || r.organizer.email} has been emailed a sign-in link.`, r.delivery.failed.length > 0);
        reload('organizers');
      } catch (ex) { $('#ao-err').textContent = ex.message; }
    });
    $$('[data-remove-org]').forEach((b) => b.addEventListener('click', async () => {
      const self = Number(b.dataset.removeOrg) === me?.organizer.id;
      if (!confirm(self ? 'Remove yourself as an organizer? You will lose access to this circle.' : `Remove ${b.dataset.name} as an organizer?`)) return;
      try {
        await api('DELETE', `/api/circles/${cid}/organizers/${b.dataset.removeOrg}`);
        await loadMe();
        self ? navigate('/') : reload('organizers');
      } catch (ex) { toast(ex.message, true); }
    }));
  }
}

// =====================================================================
// New event (inside a circle)
// =====================================================================
async function renderNewEvent(cid) {
  if (!store.get('session')) return navigate('/#signin', true);
  loading();
  let d;
  try { d = await api('GET', `/api/circles/${cid}`); } catch (ex) { return ex.status === 401 ? navigate('/#signin', true) : fatal(ex.message); }
  const today = todayIso();
  const needName = !me?.organizer.name;

  app.innerHTML = `
    <section class="event-head"><p class="small"><a href="/c/${esc(cid)}" data-link>← ${esc(d.circle.name)}</a></p><h1>New event</h1></section>
    <form id="create" novalidate>
      <div class="create-layout">
        <section class="card stack" id="create-form">
          <div class="field"><label for="title">What's the occasion?</label>
            <input id="title" type="text" maxlength="120" placeholder="Family Christmas get-together" required></div>
          <div class="grid-2 collapse">
            <div class="field" style="margin:0"><label for="start">Earliest date</label><input id="start" type="date" min="${today}" required></div>
            <div class="field" style="margin:0"><label for="end">Latest date</label><input id="end" type="date" min="${today}" required></div>
          </div>
          <div class="field"><label for="desc">Details <span class="hint">optional</span></label>
            <textarea id="desc" maxlength="2000" placeholder="Potluck at Grandma's. Bring a dish!"></textarea></div>
          ${needName ? '<div class="field"><label for="cname">Your name <span class="hint">shown to guests</span></label><input id="cname" type="text" maxlength="60" autocomplete="name" required></div>' : ''}
        </section>
        <section class="card">
          <div class="card-title"><h2>Who's invited?</h2></div>
          <div id="picker"></div>
        </section>
      </div>
      <div class="card" style="margin-top:16px">
        <div class="row">
          <p class="muted small" id="create-summary" style="flex:1;min-width:200px"></p>
          <button class="btn" type="submit" id="create-btn">Create event</button>
        </div>
        <p class="error" id="create-err" style="margin-top:8px"></p>
      </div>
    </form>`;

  const picker = new ContactPicker($('#picker'), { circleId: cid, contacts: d.contacts, groups: d.groups });
  const summary = () => {
    const n = picker.selected.size;
    $('#create-summary').textContent = n ? `${plural(n, 'person', 'people')} will get an email invite.` : 'You can also skip invites and share the link yourself.';
    $('#create-btn').textContent = n ? 'Create event & send invites' : 'Create event';
  };
  picker.onChange = summary;
  summary();
  $('#start').addEventListener('change', (e) => { $('#end').min = e.target.value; if (!$('#end').value || $('#end').value < e.target.value) $('#end').value = e.target.value; });

  $('#create').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#create-err');
    err.textContent = '';
    const btn = $('#create-btn');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Creating…';
    try {
      const body = {
        title: $('#title').value, description: $('#desc').value,
        startDate: $('#start').value, endDate: $('#end').value,
        creatorName: $('#cname')?.value, invitees: await picker.collect(),
      };
      const res = await api('POST', `/api/circles/${cid}/events`, body);
      store.set('me.' + res.id, res.participant);
      rememberEvent(res.id, body.title.trim(), 'organizer');
      if (needName) await loadMe();
      renderCreated(res, body);
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}

function renderCreated(res, body) {
  window.scrollTo(0, 0);
  history.replaceState({}, '', `/e/${res.id}/admin`);
  const n = body.invitees.length;
  app.innerHTML = `
    <section class="event-head"><p class="best-label">Event created</p><h1>${esc(body.title)}</h1></section>
    <div class="card stack">
      ${n ? `<p>${plural(n, 'invite')} on the way. ${esc(deliveryText(res.delivery))}</p>` : '<p>Share the link below with anyone you want to invite.</p>'}
      <div class="field"><label>Link for guests <span class="hint">anyone with it can add their days</span></label>
        <div class="copy-row"><input type="text" readonly value="${esc(res.shareUrl)}"><button class="btn secondary" data-copy="${esc(res.shareUrl)}">Copy</button></div></div>
      <p class="muted small">You can manage this event from any device you're signed in on.</p>
      <div class="row" style="margin-top:8px">
        <a class="btn" href="/e/${esc(res.id)}" data-link>Mark the days that work for me</a>
        <a class="btn secondary" href="/e/${esc(res.id)}/admin" data-link>Organizer page</a>
      </div>
    </div>`;
  $$('[data-copy]').forEach((b) => b.addEventListener('click', () => copy(b.dataset.copy)));
}

// =====================================================================
// Event page: everyone marks their days here
// =====================================================================
async function renderEvent(id) {
  loading();
  const params = new URLSearchParams(location.search);
  const inviteToken = params.get('i') || store.get('invite.' + id);
  if (params.get('i')) store.set('invite.' + id, params.get('i'));

  const s = { id, data: null, me: store.get('me.' + id), selected: null, saveTimer: null };
  try {
    s.data = await api('GET', `/api/events/${id}${inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : ''}`, undefined, adminHeaders(id));
  } catch (ex) { return fatal(ex.message); }

  // If this person's invite was already used (say, on their phone), pick up where they left off.
  if (!s.me && inviteToken && s.data.invite?.linked) {
    try { s.me = (await api('POST', `/api/events/${id}/join`, { invite: inviteToken })).participant; store.set('me.' + id, s.me); } catch { /* fall back to name entry */ }
  }
  // Forget an identity the organizer removed.
  if (s.me && !s.data.participants.some((p) => p.id === s.me.id)) { store.del('me.' + id); s.me = null; }
  rememberEvent(id, s.data.event.title, s.data.canManage ? 'organizer' : 'guest');

  const ev = s.data.event;
  const isAdmin = s.data.canManage;
  app.innerHTML = `
    <section class="event-head">
      <div class="row"><h1 style="flex:1;min-width:0">${esc(ev.title)}</h1>
        ${isAdmin ? `<a class="btn secondary small" href="/e/${esc(id)}/admin" data-link>Organizer tools</a>` : ''}</div>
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
        <p class="muted small">The earliest day all ${best.total} people who've responded can make it.${s.data.awaitingCount ? ` Still waiting on ${plural(s.data.awaitingCount, 'invite')}.` : ''}</p></div>`;
    } else {
      const multi = best.dates.length > 1;
      el.innerHTML = `<div class="best"><div class="best-label">${multi ? `Tied for best · ${best.dates.length} days` : 'Best day so far'}</div>
        <div class="best-dates ${multi ? 'multi' : ''}">${best.dates.map((d) => `<button class="best-date" data-date="${d}">${esc(multi ? fmtMed(d) : fmtLong(d))}</button>`).join('')}</div>
        <p class="muted small">No day works for everyone yet. ${best.count} of ${best.total} people can make ${multi ? 'each of these' : 'it'}.${s.data.awaitingCount ? ` Still waiting on ${plural(s.data.awaitingCount, 'invite')}.` : ''}</p></div>`;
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
    const suggested = s.data.invite?.suggestedName || store.get('name', '');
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
        const { participant } = await api('POST', `/api/events/${id}/join`, { name, invite: inviteToken || undefined });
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
        const alpha = c ? 0.12 + ratio * 0.78 : 0;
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
      <div class="card-title"><h2>Who's responded</h2><span class="faint small">${people.length}${s.data.invitedCount ? ` · ${plural(s.data.awaitingCount, 'invite')} pending` : ''}</span></div>
      ${people.length ? `<div class="responders">${people.map((p) => `<span class="responder">${avatar(p.name)}${esc(p.name)} <span class="faint">${Object.keys(p.days).length}</span></span>`).join('')}</div>`
        : '<p class="faint small">No one yet.</p>'}`;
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
      const fresh = await api('GET', `/api/events/${id}`);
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

  drawAll();


  const poll = setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  const onVis = () => { if (!document.hidden) refresh(); };
  document.addEventListener('visibilitychange', onVis);
  cleanup = () => { document.body.classList.remove('sheet-open'); clearInterval(poll); document.removeEventListener('visibilitychange', onVis); document.removeEventListener('keydown', onKey); };
}

// =====================================================================
// Organizer page for one event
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
  try { d = await api('GET', `/api/events/${id}/admin`, undefined, hdr); }
  catch (ex) {
    if (ex.status === 401) {
      return fatal('Sign in as an organizer to manage this event.',
        `<p style="margin-top:12px"><a class="btn" href="/#signin" data-link>Organizer sign in</a> <a class="btn secondary" href="/e/${esc(id)}" data-link>Just view the calendar</a></p>`);
    }
    return fatal(ex.message);
  }
  rememberEvent(id, d.event.title, 'organizer');
  let circle = null;
  if (d.isCircleOrganizer) { try { circle = await api('GET', `/api/circles/${d.circle.id}`); } catch { /* picker falls back to typing emails */ } }

  const ev = d.event;
  const counts = Object.fromEntries(d.dates.map((x) => [x, 0]));
  for (const p of d.participants) for (const x of Object.keys(p.days)) if (x in counts) counts[x]++;
  const ranked = d.dates.filter((x) => counts[x] > 0).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
  const total = d.participants.length;
  const responded = d.invites.filter((i) => i.responded).length;
  const pending = d.invites.length - responded;
  const defaultDate = ev.finalDate || d.best.dates[0] || d.dates[0];

  let bestText;
  if (!d.best.dates.length) bestText = 'No days marked yet.';
  else if (d.best.everyone) bestText = `<strong>${esc(fmtLong(d.best.dates[0]))}</strong> works for all ${total} people who've responded.`;
  else bestText = `No day works for everyone yet. Most people (${d.best.count} of ${total}) can make ${d.best.dates.map((x) => `<strong>${esc(fmtMed(x))}</strong>`).join(', ')}.`;

  app.innerHTML = `
    <section class="event-head">
      ${d.isCircleOrganizer ? `<p class="small"><a href="/c/${esc(d.circle.id)}" data-link>← ${esc(d.circle.name)}</a></p>` : ''}
      <p class="best-label">Organizer</p>
      <div class="row"><h1 style="flex:1;min-width:0">${esc(ev.title)}</h1><a class="btn secondary small" href="/e/${esc(id)}" data-link>Open calendar</a></div>
      <p class="event-meta">${esc(rangeText(ev))} · ${plural(total, 'response')}${d.invites.length ? ` · ${responded} of ${plural(d.invites.length, 'invite')} answered` : ''}</p>
    </section>
    ${d.mailConfigured ? '' : '<p class="notice" style="margin-bottom:16px">Email isn\'t set up on this server yet, so messages are written to the server log instead of sent. See the README to connect an email account. You can still share the link below by text.</p>'}
    <div class="admin-grid">
      <section class="card stack">
        <h2>Share</h2>
        <p class="muted small">Anyone with this link can add their days.</p>
        <div class="copy-row"><input type="text" readonly value="${esc(d.shareUrl)}"><button class="btn secondary" data-copy="${esc(d.shareUrl)}">Copy</button></div>
        <details id="edit-wrap" style="margin-top:8px"><summary class="link-btn" style="cursor:pointer">Edit event details</summary>
          <form id="edit" class="stack" style="margin-top:12px">
            <div class="field"><label for="e-title">Name</label><input type="text" id="e-title" maxlength="120" value="${esc(ev.title)}" required></div>
            <div class="grid-2 collapse">
              <div class="field" style="margin:0"><label for="e-start">Earliest date</label><input type="date" id="e-start" value="${ev.startDate}" required></div>
              <div class="field" style="margin:0"><label for="e-end">Latest date</label><input type="date" id="e-end" value="${ev.endDate}" required></div>
            </div>
            <div class="field"><label for="e-desc">Details</label><textarea id="e-desc" maxlength="2000">${esc(ev.description)}</textarea></div>
            <p class="faint small">Shrinking the range hides answers for days outside it; widening it again brings them back. Guests aren't emailed about changes.</p>
            <div class="row"><button class="btn">Save changes</button></div>
            <p class="error" id="e-err"></p>
          </form>
        </details>
      </section>

      <section class="card stack">
        <h2>${ev.finalDate ? 'Final date' : 'Lock in the date'}</h2>
        ${ev.finalDate ? `<p>Set for <strong>${esc(fmtLong(ev.finalDate))}</strong>.</p>${ev.finalMessage ? `<p class="final-msg muted">${esc(ev.finalMessage)}</p>` : ''}` : `<p class="small">${bestText}</p>`}
        <form id="final" class="stack">
          <div class="field"><label for="fdate">Date</label>
            <select id="fdate">${d.dates.map((x) => `<option value="${x}" ${x === defaultDate ? 'selected' : ''}>${esc(fmtMed(x))} · ${counts[x]} of ${total} free${d.best.dates.includes(x) ? ' ★' : ''}</option>`).join('')}</select></div>
          <div class="field"><label for="fmsg">Message to everyone <span class="hint">time, place, what to bring</span></label>
            <textarea id="fmsg" maxlength="4000" placeholder="Grandma's house, 2pm. Bring a side dish!">${esc(ev.finalMessage || '')}</textarea></div>
          <label class="row" style="font-weight:400"><input type="checkbox" id="fnotify" checked style="width:20px;height:20px;accent-color:var(--brand)"> Email everyone who was invited or responded with an email</label>
          <div class="row"><button class="btn" id="fbtn">${ev.finalDate ? 'Update & notify' : 'Lock it in'}</button>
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
        <div class="card-title"><h2>Invites</h2>${pending ? `<button class="btn secondary small" id="remind">Remind ${pending} who haven't answered</button>` : ''}</div>
        ${d.invites.length ? `<table class="table"><tbody>${d.invites.map((i) => `<tr>
          <td class="email-cell">${i.name ? `${esc(i.name)}<div class="faint small">${esc(i.email)}</div>` : esc(i.email)}</td>
          <td class="num">${i.responded ? '<span class="pill good">Answered</span>' : `<span class="pill wait">${i.sentAt ? 'Waiting' : 'Not sent'}</span>`}</td>
          <td class="num">${i.responded ? '' : `<button class="btn ghost small" data-resend="${esc(i.email)}">Resend</button>`}</td></tr>`).join('')}</tbody></table>`
          : '<p class="faint small">No one has been invited by email yet.</p>'}
        <details style="margin-top:16px"><summary class="link-btn" style="cursor:pointer">Invite more people</summary>
          <div id="picker" style="margin-top:12px">${circle ? '' : `<label for="inv-emails">Email addresses <span class="hint">one per line</span></label><textarea id="inv-emails" rows="3"></textarea>`}</div>
          <button class="btn" id="invite" style="margin-top:12px">Send invites</button>
        </details>
      </section>

      <section class="card">
        <div class="card-title"><h2>Responses</h2></div>
        ${d.participants.length ? `<table class="table"><tbody>${d.participants.map((p) => `<tr>
          <td>${esc(p.name)}${d.participantEmails[p.id] ? `<div class="faint small email-cell">${esc(d.participantEmails[p.id])}</div>` : ''}</td>
          <td class="num faint small">${plural(Object.keys(p.days).length, 'day')}</td>
          <td class="num"><button class="btn danger small" data-remove="${p.id}" data-name="${esc(p.name)}">Remove</button></td></tr>`).join('')}</tbody></table>`
          : '<p class="faint small">No responses yet.</p>'}
        <p class="faint small" style="margin-top:10px">Remove duplicates or mistakes. Their days are removed too.</p>
      </section>

      <section class="card span-2">
        <div class="row"><div style="flex:1;min-width:220px"><h2>Delete this event</h2>
          <p class="muted small" style="margin-top:4px">Removes the event, everyone's answers and the invite links for good. People are not emailed. Your saved address book is kept.</p></div>
          <button class="btn danger" id="delete-event">Delete event</button></div>
      </section>
    </div>`;

  $$('[data-copy]').forEach((b) => b.addEventListener('click', () => copy(b.dataset.copy)));
  const picker = circle ? new ContactPicker($('#picker'), { circleId: circle.circle.id, contacts: circle.contacts, groups: circle.groups, exclude: d.invites.map((i) => i.email) }) : null;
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
    const notify = $('#fnotify').checked;
    const date = $('#fdate').value;
    if (!confirm(`Set ${fmtLong(date)} as the date${notify ? ' and email everyone' : ''}?`)) return;
    $('#fbtn').disabled = true;
    try {
      const r = await api('POST', `/api/events/${id}/finalize`, { date, message: $('#fmsg').value, notify }, hdr);
      toast(r.delivery ? `Done. ${deliveryText(r.delivery)}` : 'Date saved.');
      renderAdmin(id);
    } catch (ex) { $('#ferr').textContent = ex.message; $('#fbtn').disabled = false; }
  });
  $('#reopen')?.addEventListener('click', async () => {
    if (!confirm('Clear the final date so people can keep voting?')) return;
    try { await api('POST', `/api/events/${id}/reopen`, {}, hdr); renderAdmin(id); } catch (ex) { toast(ex.message, true); }
  });
  $('#remind')?.addEventListener('click', async (e) => {
    if (!confirm(`Email a reminder to ${plural(pending, 'person', 'people')} who haven't answered?`)) return;
    e.target.disabled = true;
    try { const r = await api('POST', `/api/events/${id}/remind`, {}, hdr); toast(`Reminders: ${deliveryText(r.delivery)}`); }
    catch (ex) { toast(ex.message, true); }
    e.target.disabled = false;
  });
  $('#invite').addEventListener('click', async (e) => {
    let emails;
    try { emails = picker ? await picker.collect() : parseList($('#inv-emails').value).map((x) => x.email); }
    catch (ex) { return toast(ex.message, true); }
    if (!emails.length) return toast('Pick at least one person.', true);
    e.target.disabled = true;
    try {
      const r = await api('POST', `/api/events/${id}/invites`, { emails }, hdr);
      toast(`${plural(r.added, 'invite')} sent. ${deliveryText(r.delivery)}`);
      renderAdmin(id);
    } catch (ex) { toast(ex.message, true); e.target.disabled = false; }
  });
  $$('[data-resend]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const r = await api('POST', `/api/events/${id}/resend`, { email: b.dataset.resend }, hdr);
      toast(r.delivery.failed.length ? `Not sent: ${deliveryText(r.delivery)}` : `Invite resent to ${b.dataset.resend}`, r.delivery.failed.length > 0);
      renderAdmin(id);
    } catch (ex) { toast(ex.message, true); b.disabled = false; }
  }));
  $('#delete-event').addEventListener('click', async () => {
    const typed = prompt(`This permanently deletes “${ev.title}” and everyone's answers.

Type DELETE to confirm.`);
    if (typed?.trim().toUpperCase() !== 'DELETE') return;
    try {
      await api('DELETE', `/api/events/${id}`, undefined, hdr);
      forgetEvent(id);
      toast('Event deleted');
      navigate(d.isCircleOrganizer ? `/c/${d.circle.id}` : '/');
    } catch (ex) { toast(ex.message, true); }
  });
  $$('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Remove ${b.dataset.name} and all their days?`)) return;
    try { await api('DELETE', `/api/events/${id}/participants/${b.dataset.remove}`, undefined, hdr); renderAdmin(id); }
    catch (ex) { toast(ex.message, true); }
  }));
}

// ---------- boot ----------
(async () => {
  drawTopbar();
  try { config = await api('GET', '/api/config'); } catch { /* defaults */ }
  if (store.get('session')) await loadMe();
  route();
})();
