import Database from "better-sqlite3";
export function openDatabase(filename: string) {
  const db = new Database(filename);
  db.pragma("foreign_keys = ON");
  db.exec(`
BEGIN;
CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY NOT NULL,type TEXT NOT NULL,root TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS courses(
source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
slug TEXT NOT NULL, manifest TEXT NOT NULL CHECK(json_valid(manifest)), PRIMARY KEY(source_id,slug));
CREATE TABLE IF NOT EXISTS progress(
source_id TEXT NOT NULL,slug TEXT NOT NULL,item_id TEXT NOT NULL,
completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0,1)),
position_seconds REAL NOT NULL DEFAULT 0 CHECK(position_seconds>=0),
duration_seconds REAL NOT NULL DEFAULT 0 CHECK(duration_seconds>=0),
updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
PRIMARY KEY(source_id,slug,item_id),
FOREIGN KEY(source_id,slug) REFERENCES courses ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS notes(
id INTEGER PRIMARY KEY, source_id TEXT NOT NULL,slug TEXT NOT NULL,item_id TEXT NOT NULL,
position_seconds REAL NOT NULL CHECK(position_seconds>=0),markdown TEXT NOT NULL,
created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
FOREIGN KEY(source_id,slug) REFERENCES courses ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS notes_item ON notes(source_id,slug,item_id);
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(
source_id UNINDEXED,slug UNINDEXED,item_id UNINDEXED,position_seconds UNINDEXED,title,reading,transcript);
CREATE TRIGGER IF NOT EXISTS remove_search AFTER DELETE ON courses BEGIN
DELETE FROM search WHERE source_id=old.source_id AND slug=old.slug;
END;
COMMIT;`);
  return db;
}
