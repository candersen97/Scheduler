import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';

test('a pre-circles database moves into one circle, run by the event creators', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gather-')), 'old.db');
  const old = new DatabaseSync(file);
  // The version-0 tables as they existed on the first live servers.
  old.exec(`
    CREATE TABLE contacts (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE events (id TEXT PRIMARY KEY, admin_key TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      start_date TEXT NOT NULL, end_date TEXT NOT NULL, creator_name TEXT NOT NULL, creator_email TEXT,
      final_date TEXT, final_message TEXT, finalized_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO events (id, admin_key, title, start_date, end_date, creator_name, creator_email)
      VALUES ('ev1', 'k', 'Xmas', '2026-12-20', '2026-12-28', 'Chad', 'Chad@Example.com');
    INSERT INTO contacts (email, name) VALUES ('sue@example.com', 'Aunt Sue'), ('bob@example.com', NULL);`);
  old.close();

  const db = openDb(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
  const circle = db.prepare('SELECT * FROM circles').get();
  assert.equal(db.prepare('SELECT circle_id FROM events').get().circle_id, circle.id);
  assert.deepEqual(db.prepare('SELECT email, name FROM contacts WHERE circle_id = ? ORDER BY email').all(circle.id).map((r) => ({ ...r })),
    [{ email: 'bob@example.com', name: null }, { email: 'sue@example.com', name: 'Aunt Sue' }]);
  assert.deepEqual(db.prepare(`SELECT o.email FROM organizers o JOIN circle_organizers co ON co.organizer_id = o.id WHERE co.circle_id = ?`)
    .all(circle.id).map((r) => r.email), ['chad@example.com']);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  db.close();
  // Opening again changes nothing.
  const again = openDb(file);
  assert.equal(again.prepare('SELECT COUNT(*) AS n FROM circles').get().n, 1);
  again.close();
});
