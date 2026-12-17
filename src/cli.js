// Maintenance commands, run on the server. On the Google Cloud server use:
//   sudo /opt/gather/deploy/gather <command>
//
//   circles                               list circles and their organizers
//   add-organizer <email> [circle-id]     make someone an organizer (of the only circle, if there's just one)
//   signin-link <email>                   print a sign-in link, e.g. when email isn't working
import crypto from 'node:crypto';
import { openDb } from './db.js';

const db = openDb();
const [cmd, ...args] = process.argv.slice(2);
const base = (process.env.BASE_URL || 'http://localhost:' + (process.env.PORT || 3000)).replace(/\/$/, '');

function fail(msg) { console.error(msg); process.exit(1); }

function circleFor(id) {
  const all = db.prepare('SELECT id, name FROM circles ORDER BY created_at').all();
  if (id) return all.find((c) => c.id === id) || fail(`No circle with id ${id}. Run "circles" to list them.`);
  if (all.length === 1) return all[0];
  fail(all.length ? 'There is more than one circle; add its id. Run "circles" to list them.' : 'There are no circles yet.');
}

if (cmd === 'circles') {
  const circles = db.prepare('SELECT id, name FROM circles ORDER BY created_at').all();
  if (!circles.length) console.log('No circles yet.');
  for (const c of circles) {
    const orgs = db.prepare(`SELECT o.email, o.name FROM organizers o JOIN circle_organizers co ON co.organizer_id = o.id WHERE co.circle_id = ?`).all(c.id);
    console.log(`${c.id}  ${c.name}\n    organizers: ${orgs.map((o) => `${o.name || ''} <${o.email}>`).join(', ') || '(none)'}`);
  }
} else if (cmd === 'add-organizer') {
  const email = (args[0] || '').trim().toLowerCase();
  if (!email.includes('@')) fail('Usage: add-organizer <email> [circle-id]');
  const circle = circleFor(args[1]);
  db.prepare('INSERT OR IGNORE INTO organizers (email) VALUES (?)').run(email);
  const o = db.prepare('SELECT id FROM organizers WHERE email = ?').get(email);
  db.prepare('INSERT OR IGNORE INTO circle_organizers (circle_id, organizer_id) VALUES (?, ?)').run(circle.id, o.id);
  console.log(`${email} is now an organizer of "${circle.name}". They can sign in from the site with that email.`);
} else if (cmd === 'signin-link') {
  const email = (args[0] || '').trim().toLowerCase();
  const o = db.prepare('SELECT id FROM organizers WHERE email = ?').get(email) || fail(`${email} isn't an organizer. Use add-organizer first.`);
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare("INSERT INTO login_links (token_hash, organizer_id, expires_at) VALUES (?, ?, datetime('now', '+60 minutes'))")
    .run(crypto.createHash('sha256').update(token).digest('hex'), o.id);
  console.log(`Open this within 60 minutes to sign in as ${email}:\n${base}/signin#t=${token}`);
} else {
  console.log('Commands: circles | add-organizer <email> [circle-id] | signin-link <email>');
}
