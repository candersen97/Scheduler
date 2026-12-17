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
  const list = store.get('events', []).filter((e) => e.id !== id);
  const prev = store.get('events', []).find((e) => e.id === id);
  list.unshift({ id, title, role: prev?.role === 'organizer' ? 'organizer' : role, at: Date.now() });
  store.set('events', list.slice(0, 20));
}

// ---------- api ----------
let config = { passcodeRequired: false, mailConfigured: false };

async function api(method, url, body, headers = {}) {
  const h = { ...headers };
  const passcode = store.get('passcode');
  if (passcode) h['X-Passcode'] = passcode;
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
  toastTimer = setTimeout(() => (t.className = ''), isError ? 4500 : 2600);
}

const COLORS = ['#1f6f5c', '#b0563b', '#4b62a8', '#8a5aa8', '#a8853a', '#2f7f99', '#a54a6f', '#5b7a2e', '#6d5d4b', '#3b6e6e'];
function avatar(name) {
  let h = 0;
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return `<span class="avatar" style="background:${COLORS[h % COLORS.length]}" aria-hidden="true">${esc(initials)}</span>`;
}

const asDate = (iso) => new Date(iso + 'T00:00:00Z');
const fmt = (iso, opts) => asDate(iso).toLocaleDateString(undefined, { timeZone: 'UTC', ...opts });
const fmtLong = (iso) => fmt(iso, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const fmtMed = (iso) => fmt(iso, { weekday: 'short', month: 'short', day: 'numeric' });
const fmtShort = (iso) => fmt(iso, { month: 'short', day: 'numeric' });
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
  if ((m = path.match(/^\/e\/([\w-]+)\/admin\/?$/))) return renderAdmin(m[1]);
  if ((m = path.match(/^\/e\/([\w-]+)\/?$/))) return renderEvent(m[1]);
  return renderHome(path === '/new');
}

function loading() {
  app.innerHTML = '<div class="center-msg"><div class="spinner"></div>Loading…</div>';
}
function fatal(msg) {
  app.innerHTML = `<div class="center-msg"><h2>Hmm.</h2><p style="margin-top:8px">${esc(msg)}</p><p style="margin-top:16px"><a href="/" data-link>Go home</a></p></div>`;
}

// =====================================================================
// Contact picker: choose people from the shared address book, or add new.
// =====================================================================
class ContactPicker {
  constructor(root, { exclude = [] } = {}) {
    this.root = root;
    this.exclude = new Set(exclude.map((e) => e.toLowerCase()));
    this.contacts = [];
    this.selected = new Set();
    this.filter = '';
    this.managing = false;
    root.innerHTML = `
      <div class="row">
        <input type="search" class="pk-search" placeholder="Search names or emails" aria-label="Search contacts" style="flex:1;min-width:0">
      </div>
      <div class="row small" style="margin-top:8px">
        <button type="button" class="link-btn pk-all">Select all</button>
        <button type="button" class="link-btn pk-none">Clear</button>
        <span class="spacer"></span>
        <span class="faint pk-count"></span>
        <button type="button" class="link-btn pk-manage">Edit list</button>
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
        <details class="small" style="margin-top:8px"><summary class="link-btn" style="cursor:pointer">Paste a whole list instead</summary>
          <textarea class="pk-new" rows="3" style="margin-top:8px" placeholder="Aunt Sue <sue@example.com>&#10;Uncle Dave <dave@example.com>"></textarea>
          <p class="faint" style="margin-top:4px">One person per line, written as <code>Name &lt;email&gt;</code> (or just the email).</p>
          <button type="button" class="btn secondary small pk-bulk" style="margin-top:8px">Add these</button>
        </details>
      </div>`;
    $('.pk-search', root).addEventListener('input', (e) => { this.filter = e.target.value.trim().toLowerCase(); this.draw(); });
    $('.pk-all', root).addEventListener('click', () => { this.visible().forEach((c) => this.selected.add(c.email)); this.draw(); });
    $('.pk-none', root).addEventListener('click', () => { this.selected.clear(); this.draw(); });
    $('.pk-manage', root).addEventListener('click', () => { this.managing = !this.managing; this.draw(); });
    $('.pk-add', root).addEventListener('click', () => this.addOne());
    $('.pk-bulk', root).addEventListener('click', () => this.addNew());
    for (const el of [$('.pk-name', root), $('.pk-email', root)]) {
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.addOne(); } });
    }
    $('.picker-list', root).addEventListener('change', async (e) => {
      if (!e.target.classList.contains('pk-rename')) return;
      const c = this.contacts.find((x) => String(x.id) === e.target.dataset.id);
      const name = e.target.value.trim();
      if (!c || !name || name === c.name) return;
      try {
        const { contact } = await api('POST', '/api/contacts', { email: c.email, name });
        Object.assign(c, contact);
        toast('Name saved');
      } catch (err) { toast(err.message, true); }
    });
    $('.picker-list', root).addEventListener('change', (e) => {
      if (e.target.type !== 'checkbox') return;  // name edits are handled below
      e.target.checked ? this.selected.add(e.target.value) : this.selected.delete(e.target.value);
      this.drawCount();
    });
    $('.picker-list', root).addEventListener('click', async (e) => {
      if (e.target.classList.contains('pk-rename')) { e.preventDefault(); e.target.focus(); return; }
      const btn = e.target.closest('.remove');
      if (!btn) return;
      e.preventDefault();
      const c = this.contacts.find((x) => String(x.id) === btn.dataset.id);
      if (!c || !confirm(`Remove ${c.name || c.email} from the saved list?`)) return;
      try {
        await api('DELETE', `/api/contacts/${c.id}`);
        this.contacts = this.contacts.filter((x) => x !== c);
        this.selected.delete(c.email);
        this.draw();
      } catch (err) { toast(err.message, true); }
    });
    this.load();
  }

  async load() {
    try {
      const { contacts } = await api('GET', '/api/contacts');
      this.contacts = contacts;
    } catch (err) {
      $('.picker-list', this.root).innerHTML = `<div class="picker-empty">${esc(err.message)}</div>`;
      return;
    }
    this.draw();
  }

  visible() {
    return this.contacts.filter((c) => !this.exclude.has(c.email.toLowerCase()) &&
      (!this.filter || c.email.toLowerCase().includes(this.filter) || (c.name || '').toLowerCase().includes(this.filter)));
  }

  draw() {
    const list = $('.picker-list', this.root);
    const items = this.visible();
    $('.pk-manage', this.root).textContent = this.managing ? 'Done' : 'Edit list';
    if (!this.contacts.length) {
      list.innerHTML = '<div class="picker-empty">No saved people yet. Add some below and they\'ll be remembered for next time.</div>';
    } else if (!items.length) {
      list.innerHTML = '<div class="picker-empty">No matches.</div>';
    } else {
      list.innerHTML = items.map((c) => `
        <label class="picker-item">
          <input type="checkbox" value="${esc(c.email)}" ${this.selected.has(c.email) ? 'checked' : ''}>
          ${avatar(c.name || c.email)}
          <span class="who">${this.managing
            ? `<input type="text" class="pk-rename" data-id="${c.id}" value="${esc(c.name || '')}" placeholder="Add a name" maxlength="60" aria-label="Name for ${esc(c.email)}"><div class="faint small">${esc(c.email)}</div>`
            : c.name ? `<div>${esc(c.name)}</div><div class="faint small">${esc(c.email)}</div>` : `<div>${esc(c.email)}</div>`}</span>
          ${this.managing ? `<button type="button" class="btn danger small remove" data-id="${c.id}" aria-label="Remove ${esc(c.name || c.email)}">Remove</button>` : ''}
        </label>`).join('');
    }
    this.drawCount();
  }

  drawCount() {
    $('.pk-count', this.root).textContent = this.selected.size ? `${this.selected.size} selected` : '';
    this.onChange?.();
  }

  async addOne() {
    const nameEl = $('.pk-name', this.root), emailEl = $('.pk-email', this.root), err = $('.pk-err', this.root);
    err.textContent = '';
    const email = emailEl.value.trim();
    if (!email) { err.textContent = 'Enter an email address.'; emailEl.focus(); return; }
    try {
      const { contact } = await api('POST', '/api/contacts', { email, name: nameEl.value.trim() });
      this.upsertLocal(contact);
      this.selected.add(contact.email);
      nameEl.value = ''; emailEl.value = '';
      nameEl.focus();
      this.draw();
      toast(`Added ${contact.name || contact.email}`);
    } catch (ex) { err.textContent = ex.message; }
  }

  upsertLocal(contact) {
    const i = this.contacts.findIndex((c) => c.id === contact.id);
    i >= 0 ? (this.contacts[i] = contact) : this.contacts.push(contact);
    this.contacts.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, undefined, { sensitivity: 'base' }));
  }

  async addNew() {
    const box = $('.pk-new', this.root);
    const err = $('.pk-err', this.root);
    err.textContent = '';
    const entries = box.value.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean).map((s) => {
      const m = s.match(/^(.*?)\s*<([^>]+)>$/);
      return m ? { name: m[1].replace(/^["']|["']$/g, '').trim(), email: m[2].trim() } : { name: '', email: s };
    });
    if (!entries.length) return;
    const failed = [];
    for (const e of entries) {
      try {
        const { contact } = await api('POST', '/api/contacts', e);
        this.upsertLocal(contact);
        this.selected.add(contact.email);
      } catch (ex) { failed.push(ex.message); }
    }
    box.value = failed.length ? box.value : '';
    err.textContent = failed.join(' ');
    this.draw();
  }

  /** Emails picked, including anything typed but not yet added. */
  async collect() {
    if ($('.pk-email', this.root).value.trim()) await this.addOne();
    if ($('.pk-new', this.root).value.trim()) await this.addNew();
    return [...this.selected];
  }
}

// =====================================================================
// Home: create an event
// =====================================================================
async function renderHome(focusForm) {
  if (config.passcodeRequired && !store.get('passcode')) return renderPasscode();
  const mine = store.get('events', []);
  const lastName = store.get('name', '');
  const lastEmail = store.get('email', '');
  const today = todayIso();

  app.innerHTML = `
    <section class="hero">
      <h1>Find the day that works for everyone.</h1>
      <p>Pick a range of dates, invite the whole crew by email, and let everyone tap the days they're free. Gather finds the earliest day the most people can make it.</p>
      <div class="steps">
        <div class="step"><b>1. Set a date range</b>Say, the first three weeks of December.</div>
        <div class="step"><b>2. Invite by email</b>No accounts. People just type their name.</div>
        <div class="step"><b>3. Lock it in</b>See the best day, then email everyone the plan.</div>
      </div>
    </section>

    ${mine.length ? `
    <section class="card" style="margin-bottom:16px">
      <div class="card-title"><h2>Your events</h2><span class="faint small">on this device</span></div>
      <div class="my-events">
        ${mine.map((e) => `<a href="/e/${esc(e.id)}${e.role === 'organizer' && store.get('admin.' + e.id) ? '/admin' : ''}" data-link>
          <span>${esc(e.title)}</span><span class="pill ${e.role === 'organizer' ? 'good' : ''}">${e.role === 'organizer' ? 'Organizer' : 'Invited'}</span></a>`).join('')}
      </div>
    </section>` : ''}

    <form id="create" novalidate>
      <div class="create-layout">
        <section class="card stack" id="create-form">
          <h2>New event</h2>
          <div class="field"><label for="title">What's the occasion?</label>
            <input id="title" type="text" maxlength="120" placeholder="Family Christmas get-together" required></div>
          <div class="grid-2 collapse">
            <div class="field" style="margin:0"><label for="start">Earliest date</label><input id="start" type="date" min="${today}" required></div>
            <div class="field" style="margin:0"><label for="end">Latest date</label><input id="end" type="date" min="${today}" required></div>
          </div>
          <div class="field"><label for="desc">Details <span class="hint">optional</span></label>
            <textarea id="desc" maxlength="2000" placeholder="Potluck at Grandma's. Bring a dish!"></textarea></div>
          <div class="grid-2 collapse">
            <div class="field" style="margin:0"><label for="cname">Your name</label><input id="cname" type="text" maxlength="60" autocomplete="name" value="${esc(lastName)}" required></div>
            <div class="field" style="margin:0"><label for="cemail">Your email <span class="hint">for your organizer link</span></label><input id="cemail" type="email" autocomplete="email" value="${esc(lastEmail)}"></div>
          </div>
        </section>
        <section class="card">
          <div class="card-title"><h2>Who's invited?</h2></div>
          <div id="picker"></div>
        </section>
      </div>
      <div class="card" style="margin-top:16px">
        <div class="row">
          <p class="muted small" id="create-summary" style="flex:1;min-width:200px"></p>
          <button class="btn" type="submit" id="create-btn">Create event &amp; send invites</button>
        </div>
        <p class="error" id="create-err" style="margin-top:8px"></p>
      </div>
    </form>`;

  const picker = new ContactPicker($('#picker'));
  const summary = () => {
    const n = picker.selected.size;
    $('#create-summary').textContent = n ? `${plural(n, 'person', 'people')} will get an email invite.` : 'You can also skip invites and share the link yourself.';
    $('#create-btn').textContent = n ? 'Create event & send invites' : 'Create event';
  };
  picker.onChange = summary;
  summary();
  $('#start').addEventListener('change', (e) => { $('#end').min = e.target.value; if (!$('#end').value || $('#end').value < e.target.value) $('#end').value = e.target.value; });
  if (focusForm) $('#create-form').scrollIntoView({ behavior: 'smooth' });

  $('#create').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#create-err');
    err.textContent = '';
    const btn = $('#create-btn');
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = 'Creating…';
    try {
      const body = {
        title: $('#title').value, description: $('#desc').value,
        startDate: $('#start').value, endDate: $('#end').value,
        creatorName: $('#cname').value, creatorEmail: $('#cemail').value.trim() || undefined,
        invitees: await picker.collect(),
      };
      const res = await api('POST', '/api/events', body);
      store.set('name', body.creatorName.trim());
      if (body.creatorEmail) store.set('email', body.creatorEmail);
      store.set('admin.' + res.id, res.adminKey);
      store.set('me.' + res.id, res.participant);
      rememberEvent(res.id, body.title.trim(), 'organizer');
      renderCreated(res, body);
    } catch (ex) {
      if (ex.status === 401) { store.del('passcode'); return renderPasscode(); }
      err.textContent = ex.message;
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}

function renderCreated(res, body) {
  window.scrollTo(0, 0);
  history.replaceState({}, '', '/');
  const n = body.invitees.length;
  app.innerHTML = `
    <section class="event-head"><p class="best-label">Event created</p><h1>${esc(body.title)}</h1></section>
    <div class="card stack">
      ${n ? `<p>${plural(n, 'invite')} on the way. ${esc(deliveryText(res.delivery))}</p>` : '<p>Share the link below with anyone you want to invite.</p>'}
      <div class="field"><label>Link for guests</label>
        <div class="copy-row"><input type="text" readonly value="${esc(res.shareUrl)}"><button class="btn secondary" data-copy="${esc(res.shareUrl)}">Copy</button></div></div>
      <div class="field"><label>Your organizer link <span class="hint">keep this private${body.creatorEmail ? '; we emailed it to you' : ', and save it somewhere'}</span></label>
        <div class="copy-row"><input type="text" readonly value="${esc(res.adminUrl)}"><button class="btn secondary" data-copy="${esc(res.adminUrl)}">Copy</button></div></div>
      <div class="row" style="margin-top:20px">
        <a class="btn" href="/e/${esc(res.id)}" data-link>Mark the days that work for me</a>
        <a class="btn secondary" href="/e/${esc(res.id)}/admin" data-link>Organizer page</a>
      </div>
    </div>`;
  $$('[data-copy]').forEach((b) => b.addEventListener('click', () => copy(b.dataset.copy)));
}

function renderPasscode() {
  app.innerHTML = `
    <section class="hero"><h1>Find the day that works for everyone.</h1></section>
    <form class="card stack" id="pass" style="max-width:420px">
      <h2>Organizer passcode</h2>
      <p class="muted small">Creating events is limited to people with the passcode. Got an invite link? Just open it, no passcode needed.</p>
      <input type="password" id="pc" autocomplete="current-password" placeholder="Passcode" required>
      <button class="btn block">Continue</button>
      <p class="error" id="pc-err"></p>
    </form>`;
  $('#pass').addEventListener('submit', async (e) => {
    e.preventDefault();
    store.set('passcode', $('#pc').value);
    try { await api('GET', '/api/contacts'); renderHome(); }
    catch (ex) { store.del('passcode'); $('#pc-err').textContent = ex.status === 401 ? "That passcode didn't work." : ex.message; }
  });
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
    s.data = await api('GET', `/api/events/${id}${inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : ''}`);
  } catch (ex) { return fatal(ex.message); }

  // If this person's invite was already used (say, on their phone), pick up where they left off.
  if (!s.me && inviteToken && s.data.invite?.linked) {
    try { s.me = (await api('POST', `/api/events/${id}/join`, { invite: inviteToken })).participant; store.set('me.' + id, s.me); } catch { /* fall back to name entry */ }
  }
  // Forget an identity the organizer removed.
  if (s.me && !s.data.participants.some((p) => p.id === s.me.id)) { store.del('me.' + id); s.me = null; }
  rememberEvent(id, s.data.event.title, store.get('admin.' + id) ? 'organizer' : 'guest');

  const ev = s.data.event;
  const isAdmin = Boolean(store.get('admin.' + id));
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
          <p class="muted small">${free.length} of ${total()} free${isBest ? ' · <span class="pill wait">★ Best day</span>' : ''}${s.data.event.finalDate === d ? ' · <span class="pill good">The date</span>' : ''}</p></div>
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
  cleanup = () => { clearInterval(poll); document.removeEventListener('visibilitychange', onVis); document.removeEventListener('keydown', onKey); };
}

// =====================================================================
// Organizer page
// =====================================================================
async function renderAdmin(id) {
  const hashKey = new URLSearchParams(location.hash.slice(1)).get('key');
  if (hashKey) {
    store.set('admin.' + id, hashKey);
    history.replaceState({}, '', location.pathname); // keep the key out of the address bar
  }
  const key = store.get('admin.' + id);
  if (!key) return fatal("This device doesn't have the organizer key for this event. Open the organizer link from your email.");
  loading();

  const hdr = { 'X-Admin-Key': key };
  let d;
  try { d = await api('GET', `/api/events/${id}/admin`, undefined, hdr); }
  catch (ex) { if (ex.status === 403) store.del('admin.' + id); return fatal(ex.message); }
  rememberEvent(id, d.event.title, 'organizer');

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
          <div id="picker" style="margin-top:12px"></div>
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
  const picker = new ContactPicker($('#picker'), { exclude: d.invites.map((i) => i.email) });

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
    const emails = await picker.collect();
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
      store.del('admin.' + id); store.del('me.' + id); store.del('invite.' + id);
      store.set('events', store.get('events', []).filter((e) => e.id !== id));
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

// ---------- boot ----------
(async () => {
  try { config = await api('GET', '/api/config'); } catch { /* defaults */ }
  route();
})();
