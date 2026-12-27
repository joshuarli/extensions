import { DatabaseSync } from "node:sqlite";

export function openFilms(path: string): DatabaseSync {
  const database = new DatabaseSync(path);
  database.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS films (id INTEGER PRIMARY KEY, synopsis TEXT)");
  return database;
}

export function saveFilms(database: DatabaseSync, first: number, count: number, synopsis: string): void {
  const insert = database.prepare("INSERT OR REPLACE INTO films VALUES (?, ?)");
  database.exec("BEGIN");
  for (let id = first; id < first + count; id += 1) insert.run(id, synopsis);
  database.exec("COMMIT");
}

if (import.meta.main) {
  const [path, synopsis] = process.argv.slice(2);
  if (path === undefined || synopsis === undefined) throw new Error("usage: archive-writer DATABASE SYNOPSIS");
  const database = openFilms(path);
  let stopping = false;
  process.on("SIGTERM", () => {
    stopping = true;
  });
  for (let first = 1; !stopping; first += 20) {
    saveFilms(database, first, 20, synopsis);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  database.close();
}
