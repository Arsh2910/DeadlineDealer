import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { deadlineExtractionSchema, type DeadlineExtraction } from '../extraction/deadline-extraction.schema.js';

export type Item = {
  id: string; subject: string; state: string; extraction: DeadlineExtraction | null;
  attempts: number; nextAttempt: number; calendarId: string | null; eventId: string | null;
  targetId: string | null; error: string | null;
};
export class LocalStore {
  private db: DatabaseSync;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, subject TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'PENDING', extraction TEXT, attempts INTEGER NOT NULL DEFAULT 0,
        nextAttempt INTEGER NOT NULL DEFAULT 0, calendarId TEXT, eventId TEXT, targetId TEXT, error TEXT);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  }
  discover(id: string, subject = '') {
    this.db.prepare('INSERT OR IGNORE INTO items(id,subject) VALUES (?,?)').run(id, subject);
  }
  get(id: string): Item | null {
    const row = this.db.prepare('SELECT * FROM items WHERE id=?').get(id);
    return row ? { ...row, extraction: row.extraction ? deadlineExtractionSchema.parse(JSON.parse(String(row.extraction))) : null } as Item : null;
  }
  list(): Item[] {
    return (this.db.prepare('SELECT id FROM items ORDER BY rowid DESC').all()).map(row => this.get(String(row.id))!);
  }
  update(id: string, change: Partial<Omit<Item, 'id'>>) {
    const current = this.get(id);
    if (!current) throw new Error('Unknown message');
    const item = { ...current, ...change };
    this.db.prepare(`UPDATE items SET subject=?,state=?,extraction=?,attempts=?,nextAttempt=?,calendarId=?,eventId=?,targetId=?,error=? WHERE id=?`)
      .run(item.subject, item.state, item.extraction ? JSON.stringify(item.extraction) : null,
        item.attempts,item.nextAttempt,item.calendarId,item.eventId,item.targetId,item.error,id);
  }
  setting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key);
    return row ? String(row.value) : null;
  }
  setSetting(key: string, value: string) {
    this.db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);
  }
  clear() { this.db.exec("DELETE FROM items; DELETE FROM settings WHERE key != 'googleAccount';"); }
  close() { this.db.close(); }
}
