import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
PRAGMA foreign_keys = ON;

-- The shared address book of people who have been invited before.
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

export function openDb(file = process.env.DATABASE_PATH || 'data/scheduler.db') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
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
