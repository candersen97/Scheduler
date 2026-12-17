import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SCHEMA = `
PRAGMA foreign_keys = ON;

-- Version 0 address book (one list for everyone). Replaced by circles in v1.
CREATE TABLE IF NOT EXISTS contacts (
  id          INTEGER PRIMARY KEY,
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS events (
  id              TEXT PRIMARY KEY,           -- public id used in links
  admin_key       TEXT NOT NULL,              -- secret for the organizer link
  title           TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  start_date      TEXT NOT NULL,              -- YYYY-MM-DD
  end_date        TEXT NOT NULL,              -- YYYY-MM-DD
  creator_name    TEXT NOT NULL,
  creator_email   TEXT,
  final_date      TEXT,                       -- set once the organizer locks it in
  final_message   TEXT,
  finalized_at    TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS participants (
  id          INTEGER PRIMARY KEY,
  event_id    TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  token       TEXT NOT NULL,                  -- lets this browser edit this person's days
  email       TEXT,                           -- known when they arrived from an invite link
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (event_id, name COLLATE NOCASE)
);

CREATE TABLE IF NOT EXISTS availability (
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  date           TEXT NOT NULL,               -- YYYY-MM-DD
  note           TEXT NOT NULL DEFAULT '',
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (participant_id, date)
);

CREATE TABLE IF NOT EXISTS invites (
  id              INTEGER PRIMARY KEY,
  event_id        TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  email           TEXT NOT NULL COLLATE NOCASE,
  token           TEXT NOT NULL UNIQUE,
  participant_id  INTEGER REFERENCES participants(id) ON DELETE SET NULL,
  sent_at         TEXT,
  UNIQUE (event_id, email)
);

-- A record of every email the app tried to send.
CREATE TABLE IF NOT EXISTS email_log (
  id          INTEGER PRIMARY KEY,
  event_id    TEXT,
  kind        TEXT NOT NULL,                  -- invite | final | organizer
  to_email    TEXT NOT NULL,
  subject     TEXT NOT NULL,
  status      TEXT NOT NULL,                  -- sent | logged | failed
  error       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

// Version 1: circles. Each circle (a family or group) has its own organizers,
// address book, sub-groups and events. Organizers sign in with emailed links.
const CIRCLES = `
CREATE TABLE circles (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE organizers (
  id          INTEGER PRIMARY KEY,
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE circle_organizers (
  circle_id     TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  organizer_id  INTEGER NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
  added_at      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (circle_id, organizer_id)
);

-- One row per signed-in browser. Only a hash of the token is stored.
CREATE TABLE sessions (
  token_hash    TEXT PRIMARY KEY,
  organizer_id  INTEGER NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Emailed sign-in links: single use, short-lived.
CREATE TABLE login_links (
  token_hash    TEXT PRIMARY KEY,
  organizer_id  INTEGER NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
  expires_at    TEXT NOT NULL,
  used_at       TEXT
);

-- The address book now belongs to a circle.
CREATE TABLE contacts_v1 (
  id          INTEGER PRIMARY KEY,
  circle_id   TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  email       TEXT NOT NULL COLLATE NOCASE,
  name        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (circle_id, email)
);

CREATE TABLE groups (
  id          INTEGER PRIMARY KEY,
  circle_id   TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (circle_id, name COLLATE NOCASE)
);

CREATE TABLE group_members (
  group_id    INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  contact_id  INTEGER NOT NULL REFERENCES contacts_v1(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, contact_id)
);

ALTER TABLE events ADD COLUMN circle_id TEXT REFERENCES circles(id) ON DELETE CASCADE;
`;

function migrateToCircles(db) {
  db.exec(CIRCLES);
  const hasData = db.prepare('SELECT (SELECT COUNT(*) FROM events) + (SELECT COUNT(*) FROM contacts) AS n').get().n > 0;
  if (hasData) {
    // Everything that existed before circles becomes the first circle. Whoever
    // created those events (by email) becomes its organizer.
    const first = db.prepare("SELECT creator_name FROM events WHERE creator_email IS NOT NULL ORDER BY created_at LIMIT 1").get();
    const circleId = crypto.randomBytes(6).toString('base64url');
    db.prepare('INSERT INTO circles (id, name) VALUES (?, ?)').run(circleId, 'My family');
    db.prepare('UPDATE events SET circle_id = ?').run(circleId);
    db.prepare('INSERT INTO contacts_v1 (id, circle_id, email, name, created_at) SELECT id, ?, email, name, created_at FROM contacts').run(circleId);
    for (const { creator_email: email, creator_name: name } of db.prepare(
      'SELECT creator_email, MIN(creator_name) AS creator_name FROM events WHERE creator_email IS NOT NULL GROUP BY lower(creator_email)').all()) {
      db.prepare('INSERT OR IGNORE INTO organizers (email, name) VALUES (?, ?)').run(email.toLowerCase(), name);
      const o = db.prepare('SELECT id FROM organizers WHERE email = ?').get(email);
      db.prepare('INSERT OR IGNORE INTO circle_organizers (circle_id, organizer_id) VALUES (?, ?)').run(circleId, o.id);
    }
    if (!first) console.warn('Moved existing data into a circle with no organizer. Add one with: node src/cli.js add-organizer <email>');
  }
  db.exec('DROP TABLE contacts; ALTER TABLE contacts_v1 RENAME TO contacts;');
}

const MIGRATIONS = [migrateToCircles];

export function openDb(file = process.env.DATABASE_PATH || 'data/scheduler.db') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  let version = db.prepare('PRAGMA user_version').get().user_version;
  while (version < MIGRATIONS.length) {
    // Foreign keys must be off while a table is rebuilt.
    db.exec('PRAGMA foreign_keys = OFF');
    tx(db, () => {
      MIGRATIONS[version](db);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    });
    db.exec('PRAGMA foreign_keys = ON');
    version++;
  }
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
