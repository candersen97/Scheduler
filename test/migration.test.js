import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gather-')), 'old.db');

// Tables shared by versions 0 and 1, with one event, two people and their days.
const V0 = `
  CREATE TABLE contacts (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE events (id TEXT PRIMARY KEY, admin_key TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    start_date TEXT NOT NULL, end_date TEXT NOT NULL, creator_name TEXT NOT NULL, creator_email TEXT,
    final_date TEXT, final_message TEXT, finalized_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE participants (id INTEGER PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    name TEXT NOT NULL, token TEXT NOT NULL, email TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (event_id, name COLLATE NOCASE));
  CREATE TABLE availability (participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    date TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (participant_id, date));
  CREATE TABLE invites (id INTEGER PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    email TEXT NOT NULL COLLATE NOCASE, token TEXT NOT NULL UNIQUE,
    participant_id INTEGER REFERENCES participants(id) ON DELETE SET NULL, sent_at TEXT, UNIQUE (event_id, email));
  CREATE TABLE email_log (id INTEGER PRIMARY KEY, event_id TEXT, kind TEXT NOT NULL, to_email TEXT NOT NULL,
    subject TEXT NOT NULL, status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  INSERT INTO events (id, admin_key, title, start_date, end_date, creator_name, creator_email, final_date)
    VALUES ('ev1', 'k', 'Xmas', '2026-12-20', '2026-12-28', 'Chad', 'chad@example.com', '2026-12-26');
  INSERT INTO participants (id, event_id, name, token, email) VALUES (1, 'ev1', 'Chad', 't1', 'chad@example.com'), (2, 'ev1', 'Sue', 't2', NULL);
  INSERT INTO availability (participant_id, date, note) VALUES (1, '2026-12-26', ''), (2, '2026-12-26', 'after 4pm');
  INSERT INTO invites (event_id, email, token, participant_id) VALUES ('ev1', 'chad@example.com', 'i1', 1);
  INSERT INTO contacts (email) VALUES ('sue@example.com');`;

// What version 1 (circles and sign-in) added on top.
const V1 = `
  CREATE TABLE circles (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE organizers (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT);
  CREATE TABLE circle_organizers (circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
    organizer_id INTEGER NOT NULL REFERENCES organizers(id) ON DELETE CASCADE, PRIMARY KEY (circle_id, organizer_id));
  CREATE TABLE sessions (token TEXT PRIMARY KEY, organizer_id INTEGER NOT NULL REFERENCES organizers(id) ON DELETE CASCADE);
  CREATE TABLE login_links (token TEXT PRIMARY KEY, organizer_id INTEGER NOT NULL REFERENCES organizers(id) ON DELETE CASCADE);
  CREATE TABLE groups (id INTEGER PRIMARY KEY, circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE, name TEXT NOT NULL);
  CREATE TABLE group_members (group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE, contact_id INTEGER NOT NULL);
  ALTER TABLE events ADD COLUMN circle_id TEXT REFERENCES circles(id) ON DELETE CASCADE;
  INSERT INTO circles (id, name) VALUES ('c1', 'My family');
  INSERT INTO organizers (email) VALUES ('chad@example.com');
  INSERT INTO circle_organizers VALUES ('c1', 1);
  UPDATE events SET circle_id = 'c1';
  PRAGMA user_version = 1;`;

function checkUpgraded(file) {
  const db = openDb(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
  assert.deepEqual(tables, ['availability', 'events', 'participants']);
  const ev = db.prepare('SELECT * FROM events').get();
  assert.equal(ev.title, 'Xmas');
  assert.equal(ev.admin_key, 'k');
  assert.equal(ev.final_date, '2026-12-26');
  assert.equal('circle_id' in ev, false);
  assert.equal('creator_email' in ev, false);
  assert.equal(ev.duration_min, null);
  assert.equal(ev.final_time, null);
  assert.equal(ev.host_id, null);
  assert.equal(JSON.parse(ev.day_list).length, 9, 'every day of the old range stays a choice');
  assert.equal(db.prepare('SELECT start_min FROM availability WHERE participant_id = 2').get().start_min, null, 'old answers mean all day');
  assert.deepEqual(db.prepare('SELECT name FROM participants ORDER BY id').all().map((r) => r.name), ['Chad', 'Sue']);
  assert.equal(db.prepare('SELECT note FROM availability WHERE participant_id = 2').get().note, 'after 4pm');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  // Deleting the event still removes its people and days.
  db.prepare("DELETE FROM events WHERE id = 'ev1'").run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM availability').get().n, 0);
  db.close();
}

test('a version-1 (circles) database keeps its events and drops circles, contacts and email', () => {
  const file = tmpFile();
  const old = new DatabaseSync(file);
  old.exec(V0 + V1);
  old.close();
  checkUpgraded(file);
});

test('a version-0 (email invites) database upgrades the same way', () => {
  const file = tmpFile();
  const old = new DatabaseSync(file);
  old.exec(V0);
  old.close();
  checkUpgraded(file);
});

test('a new database starts at the current version and reopens cleanly', () => {
  const file = tmpFile();
  openDb(file).close();
  const db = openDb(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
  db.close();
});

test('a version-2 database (the live server today) gains hours and a list of days, and keeps everything', () => {
  const file = tmpFile();
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE events (id TEXT PRIMARY KEY, admin_key TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      start_date TEXT NOT NULL, end_date TEXT NOT NULL, creator_name TEXT NOT NULL, final_date TEXT, final_message TEXT,
      finalized_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE participants (id INTEGER PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name TEXT NOT NULL, token TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (event_id, name COLLATE NOCASE));
    CREATE TABLE availability (participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
      date TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (participant_id, date));
    INSERT INTO events (id, admin_key, title, start_date, end_date, creator_name) VALUES ('e', 'k', 'T', '2026-12-01', '2026-12-05', 'C');
    INSERT INTO participants (id, event_id, name, token) VALUES (1, 'e', 'Ann', 't');
    INSERT INTO availability (participant_id, date, note) VALUES (1, '2026-12-02', 'after 4');
    PRAGMA user_version = 2;`);
  old.close();
  const db = openDb(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
  const a = db.prepare('SELECT * FROM availability').get();
  assert.equal(a.note, 'after 4');
  assert.equal(a.start_min, null);
  assert.equal(db.prepare('SELECT duration_min FROM events').get().duration_min, null);
  assert.deepEqual(JSON.parse(db.prepare('SELECT day_list FROM events').get().day_list),
    ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
  db.close();
});
