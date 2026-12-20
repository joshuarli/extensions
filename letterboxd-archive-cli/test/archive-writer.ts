import { openArchiveStore } from "../src/sqlite-store.ts";
import type { FilmMetadata } from "../../letterboxd-archive-core/src/model.ts";

const [path, seed] = process.argv.slice(2);
if (path === undefined || seed === undefined) throw new Error("usage: archive-writer DATABASE FILM_JSON");
const film = JSON.parse(seed) as FilmMetadata;
const store = openArchiveStore(path);
let stopping = false;
process.on("SIGTERM", () => {
  stopping = true;
});
for (let batch = 0; !stopping; batch += 1) {
  store.saveFilms(Array.from({ length: 20 }, (_, index) => {
    const id = 1 + batch * 20 + index;
    return { ...film, ids: { ...film.ids, letterboxd: id, slug: `film-${id}` }, title: `Film ${id}` };
  }));
  store.saveScanPosition(2025, batch + 1, `/film/film-${(batch + 1) * 20}/`);
  await new Promise((resolve) => setTimeout(resolve, 1));
}
store.close();
