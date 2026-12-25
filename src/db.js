import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { datesInRange } from './scheduling.js';

// Current schema (version 4). An event is shared by its link; the organizer
// holds a secret admin key. Nobody signs in.
const SCHEMA = `
CREATE TABLE events (
  id              TEXT PRIMARY KEY,           -- public id used in links
  admin_key       TEXT NOT NULL,              -- secret for the organizer link
  title           TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  start_date      TEXT NOT NULL,              -- first possible day, YYYY-MM-DD
  end_date        TEXT NOT NULL,              -- last possible day
  day_list        TEXT,                       -- JSON list of the possible days (when there's no host)
  host_id         INTEGER,                    -- participant who hosts: their days are the possible days
  creator_name    TEXT NOT NULL,
  duration_min    INTEGER,                    -- how long it runs, if the organizer said
  final_date      TEXT,                       -- set once the organizer locks it in
  final_time      INTEGER,                    -- start time on final_date, minutes from midnight
  final_message   TEXT,
  finalized_at    TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE participants (
  id          INTEGER PRIMARY KEY,
  event_id    TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  token       TEXT NOT NULL,                  -- lets this browser edit this person's days
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (event_id, name COLLATE NOCASE)
);

CREATE TABLE availability (
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  date           TEXT NOT NULL,               -- YYYY-MM-DD
  note           TEXT NOT NULL DEFAULT '',
  start_min      INTEGER,                     -- only some hours: from (minutes from midnight)...
  end_min        INTEGER,                     -- ...to (1440 = late). Both NULL = all day.
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (participant_id, date)
);
`;

const VERSION = 4;

// Tables from earlier versions (email invites, circles, sign-in) that are no longer used.
const RETIRED_TABLES = [
  'group_members', 'groups', 'contacts_v1', 'contacts', 'login_links', 'sessions',
  'circle_organizers', 'organizers', 'invites', 'email_log', 'circles',
];

/**
 * Bring a version 0 (email invites) or version 1 (circles) database to version 2:
 * keep events, people and their days; drop everything else.
 */
function simplify(db) {
  for (const t of RETIRED_TABLES) db.exec(`DROP TABLE IF EXISTS ${t}`);
  db.exec(`
    CREATE TABLE events_v2 (
      id TEXT PRIMARY KEY, admin_key TEXT NOT NULL, title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', start_date TEXT NOT NULL, end_date TEXT NOT NULL,
      creator_name TEXT NOT NULL, final_date TEXT, final_message TEXT, finalized_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO events_v2 (id, admin_key, title, description, start_date, end_date,
                           creator_name, final_date, final_message, finalized_at, created_at)
      SELECT id, admin_key, title, description, start_date, end_date,
             creator_name, final_date, final_message, finalized_at, created_at FROM events;
    DROP TABLE events;
    ALTER TABLE events_v2 RENAME TO events;
  `);
  const cols = db.prepare('PRAGMA table_info(participants)').all().map((c) => c.name);
  if (cols.includes('email')) db.exec('ALTER TABLE participants DROP COLUMN email');
}

/** Version 3: hours. Each day can have a time window; events get a length and a start time. */
function addHours(db) {
  db.exec(`
    ALTER TABLE availability ADD COLUMN start_min INTEGER;
    ALTER TABLE availability ADD COLUMN end_min INTEGER;
    ALTER TABLE events ADD COLUMN duration_min INTEGER;
    ALTER TABLE events ADD COLUMN final_time INTEGER;
  `);
}

/**
 * Version 4: an event offers a list of possible days instead of a range, either the
 * host's own days or a list the organizer picked. Existing events keep every day of their range.
 */
function addDayList(db) {
  db.exec('ALTER TABLE events ADD COLUMN day_list TEXT; ALTER TABLE events ADD COLUMN host_id INTEGER;');
  const set = db.prepare('UPDATE events SET day_list = ? WHERE id = ?');
  for (const e of db.prepare('SELECT id, start_date, end_date FROM events').all()) {
    set.run(JSON.stringify(datesInRange(e.start_date, e.end_date)), e.id);
  }
}

// Each step brings the database up to the version at its position + 1.
// simplify handles both version 0 and version 1.
const STEPS = [simplify, simplify, addHours, addDayList];

export function openDb(file = process.env.DATABASE_PATH || 'data/scheduler.db') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  const hasEvents = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'events'").get();
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (!hasEvents) {
    tx(db, () => {
      db.exec(SCHEMA);
      db.exec(`PRAGMA user_version = ${VERSION}`);
    });
  } else if (version < VERSION) {
    // Foreign keys must be off while a table is rebuilt.
    db.exec('PRAGMA foreign_keys = OFF');
    tx(db, () => {
      // Versions 0 and 1 both go straight to 2.
      for (let v = version < 2 ? 1 : version; v < VERSION; v++) STEPS[v](db);
      const broken = db.prepare('PRAGMA foreign_key_check').all();
      if (broken.length) throw new Error(`Upgrade left ${broken.length} broken references`);
      db.exec(`PRAGMA user_version = ${VERSION}`);
    });
  }
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

/** Run fn inside a transaction. */
export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
