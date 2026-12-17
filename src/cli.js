// Maintenance commands, run on the server. On the Google Cloud server use:
//   sudo /opt/gather/deploy/gather <command>
//
//   events                 list every event, newest first, with its organizer link
//   organizer-link <id>    print one event's organizer link (if the organizer lost theirs)
import { openDb } from './db.js';

const db = openDb();
const [cmd, ...args] = process.argv.slice(2);
const base = (process.env.BASE_URL || 'http://localhost:' + (process.env.PORT || 3000)).replace(/\/$/, '');
const adminUrl = (ev) => `${base}/e/${ev.id}/admin#key=${ev.admin_key}`;

if (cmd === 'events') {
  const events = db.prepare(`SELECT e.*, (SELECT COUNT(*) FROM participants p WHERE p.event_id = e.id) AS people
    FROM events e ORDER BY e.created_at DESC`).all();
  if (!events.length) console.log('No events yet.');
  for (const ev of events) {
    console.log(`${ev.title}  (${ev.start_date} to ${ev.end_date}, by ${ev.creator_name}, ${ev.people} responded${ev.final_date ? `, set for ${ev.final_date}` : ''})`);
    console.log(`    share:     ${base}/e/${ev.id}`);
    console.log(`    organizer: ${adminUrl(ev)}\n`);
  }
} else if (cmd === 'organizer-link') {
  const ev = db.prepare('SELECT * FROM events WHERE id = ?').get(args[0] || '');
  if (!ev) {
    console.error('Usage: organizer-link <event-id>   (the id is the part after /e/ in the link; run "events" to list them)');
    process.exit(1);
  }
  console.log(adminUrl(ev));
} else {
  console.log('Commands: events | organizer-link <event-id>');
}
