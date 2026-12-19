import type { FilmMetadata } from "../../letterboxd-archive-core/src/model.ts";

/** Deterministic PRNG (mulberry32) so benchmark fixtures are reproducible. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST_NAMES = [
  "Ava", "Liam", "Mia", "Noah", "Zoe", "Felix", "Ines", "Kenji", "Priya", "Omar",
  "Lucia", "Mateo", "Anya", "Dario", "Sana", "Peter", "Ingrid", "Tomas", "Yuki", "Ravi",
  "Chloe", "Hugo", "Nina", "Marco", "Elena", "Jonas", "Rosa", "Adeel", "Marta", "Silas",
];
const LAST_NAMES = [
  "Anderson", "Bennett", "Carter", "Delgado", "Ellis", "Fischer", "Garcia", "Hayes", "Ito", "Johansson",
  "Kowalski", "Lindqvist", "Meyer", "Nguyen", "Okafor", "Patel", "Rossi", "Silva", "Thatcher", "Ueda",
  "Vargas", "Weber", "Xu", "Yamamoto", "Zhang", "Abara", "Bouchard", "Celik", "Dube", "Espinosa",
];
const TITLE_WORDS = [
  "Silent", "Last", "First", "Broken", "Hidden", "Golden", "Red", "Blue", "Midnight", "Paper",
  "Iron", "Glass", "Wild", "Sweet", "Dark", "Bright", "Lonely", "Quiet", "Fierce", "Gentle",
  "River", "Mountain", "City", "Summer", "Winter", "Harbor", "Garden", "Desert", "Ocean", "Valley",
];
const TITLE_NOUNS = [
  "Song", "Story", "Road", "House", "Heart", "King", "Girl", "Man", "War", "Love",
  "Dreams", "Memory", "Night", "Day", "Fire", "Sea", "Land", "Sun", "Moon", "Star",
  "Hunt", "Return", "Escape", "Promise", "Shadow", "Light", "Journey", "Fall", "Rise", "Child",
];
const GENRES = ["Drama", "Comedy", "Thriller", "Horror", "Animation", "Action", "Romance", "Documentary", "Crime", "Science Fiction", "Fantasy", "War", "Mystery", "Adventure", "Musical", "Family", "Western", "Biography", "History", "Sport"];
const THEMES = ["Coming of age", "Family", "Love", "Death", "Friendship", "Betrayal", "Redemption", "Survival", "Power", "Memory", "Revenge", "Identity", "War", "Justice", "Loneliness", "Twisted dark psychological thriller"];
const STUDIOS = ["A24", "Universal Pictures", "Netflix Films", "StudioCanal", "Arrow Films", "Blitz", "WunderKinder", "Lionsgate", "Sony Pictures", "Warner Bros.", "Paramount Pictures", "BBC Film", "Criterion", "Mubi", "Vertigo", "Curzon"];
const COUNTRIES = ["USA", "United Kingdom", "France", "Germany", "Japan", "South Korea", "Italy", "Spain", "Canada", "Australia", "Brazil", "Mexico", "India", "Sweden", "Norway", "Poland", "Netherlands", "Argentina", "Chile", "China"];
const LANGUAGES = ["English", "French", "German", "Spanish", "Japanese", "Korean", "Italian", "Portuguese", "Hindi", "Swedish", "Norwegian", "Polish", "Dutch", "Mandarin", "Arabic", "Russian"];
const ROLES = ["Director", "Writer", "Producer", "Cinematography", "Original Music Composer", "Editor", "Production Design", "Sound", "Casting Director"];
const RELEASE_TYPES = ["Premiere", "Theatrical", "Digital", "DVD", "Blu-ray", "Streaming", "Limited", "Festival"];
const CERTIFICATIONS: Record<string, string[]> = {
  USA: ["G", "PG", "PG-13", "R", "NC-17", "NR"],
  "United Kingdom": ["U", "PG", "12A", "12", "15", "18", "R18"],
  France: ["TP", "U", "10", "12", "16", "18"],
  Germany: ["0", "6", "12", "16", "18"],
  Japan: ["G", "PG-12", "R15+", "R18+"],
  "South Korea": ["All", "12+", "15+", "19+"],
};
const REVIEW_WORDS = [
  "beautifully", "stunning", "haunting", "moving", "quiet", "powerful", "flawed", "brilliant",
  "lingering", "tense", "warm", "cold", "exacting", "gentle", "relentless", "elegant", "raw",
  "the", "a", "and", "of", "in", "film", "story", "ending", "characters", "cinematography",
  "performance", "scene", "theme", "pacing", "soundtrack", "director", "actor", "light",
];

function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)]!;
}

function pickDistinct<T>(random: () => number, values: readonly T[], count: number): T[] {
  const pool = [...values];
  const out: T[] = [];
  for (let i = 0; i < Math.min(count, pool.length); i++) {
    out.push(pool.splice(Math.floor(random() * pool.length), 1)[0]!);
  }
  return out;
}

function slugify(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "");
}

function reviewBody(random: () => number, tier: "short" | "long"): string {
  // Calibrated to fixtures: most bodies 20-750 bytes; ~2% of long-form bodies
  // reach 1500-4000 bytes after full-text expansion.
  const target = tier === "long" ? 1200 + Math.floor(random() * 2800) : 24 + Math.floor(random() * 720);
  const words: string[] = [];
  let length = 0;
  while (length < target) {
    const word = pick(random, REVIEW_WORDS);
    words.push(word);
    length += word.length + 1;
  }
  return "<p>" + words.join(" ") + "</p>";
}

export interface GenerateOptions {
  readonly count: number;
  readonly seed: number;
  readonly startId?: number;
}

/** Generate `count` synthetic films with popularity-stratified shapes. */
export function* generateFilms(options: GenerateOptions): Generator<FilmMetadata> {
  const random = mulberry32(options.seed);
  const startId = options.startId ?? 100_000;
  for (let index = 0; index < options.count; index++) {
    const id = startId + index;
    const roll = random();
    const tier = roll < 0.7 ? "obscure" : roll < 0.95 ? "mid" : "popular";
    const year = 1870 + Math.floor(random() * 156);
    const title = pick(random, TITLE_WORDS) + " " + pick(random, TITLE_NOUNS);
    const slug = slugify(title) + "-" + year + "-" + id;
    const hasImdb = random() < 0.92;
    const hasTmdb = random() < 0.9;
    const ratingCount = tier === "obscure" ? 1 + Math.floor(random() * 500)
      : tier === "mid" ? 500 + Math.floor(random() * 49_500)
      : 50_000 + Math.floor(random() * 1_950_000);
    const distribution: number[] = [];
    let remaining = ratingCount;
    for (let bucket = 0; bucket < 9; bucket++) {
      const value = Math.floor(remaining * (0.03 + random() * 0.11));
      distribution.push(value);
      remaining -= value;
    }
    distribution.push(Math.max(remaining, 0));
    const reviewCount = Math.min(ratingCount, Math.floor(ratingCount * 0.35));
    const popularCount = tier === "obscure" ? (random() < 0.3 ? 3 + Math.floor(random() * 4) : 0)
      : tier === "mid" ? (random() < 0.85 ? 12 : 4 + Math.floor(random() * 5))
      : 12;
    const reviews = [];
    for (let r = 0; r < popularCount; r++) {
      const username = "user-" + Math.floor(random() * 20_000);
      reviews.push({
        rank: r + 1,
        viewingId: String(700_000_000 + id * 12 + r),
        authorUsername: username,
        authorDisplayName: username,
        rating: random() < 0.15 ? null : Math.round((0.5 + random() * 4.5) * 2) / 2,
        bodyHtml: reviewBody(random, random() < 0.02 ? "long" : "short"),
        language: random() < 0.85 ? "en" : pick(random, ["fr", "de", "es", "ja", "ko"]),
        containsSpoilers: random() < 0.2,
        likeCount: Math.floor(random() * (tier === "popular" ? 50_000 : 200)),
        commentCount: Math.floor(random() * 20),
      });
    }
    const castCount = tier === "obscure" ? 2 + Math.floor(random() * 6) : 8 + Math.floor(random() * 20);
    const cast = [];
    for (let c = 0; c < castCount; c++) {
      const first = pick(random, FIRST_NAMES);
      const last = pick(random, LAST_NAMES);
      cast.push({
        name: first + " " + last,
        url: "https://letterboxd.com/actor/" + slugify(first + " " + last) + "/",
        character: random() < 0.7 ? pick(random, ["Detective", "Maria", "The Stranger", "Captain", "Elena", "Junior"]) + " " + pick(random, ["Smith", "Jones", "Kim", "Garcia"]) : null,
      });
    }
    const crew = ROLES.slice(0, tier === "popular" ? 8 : 3 + Math.floor(random() * 4)).map((role) => ({
      role,
      people: Array.from({ length: 1 + Math.floor(random() * 3) }, () => {
        const first = pick(random, FIRST_NAMES);
        const last = pick(random, LAST_NAMES);
        return { name: first + " " + last, url: "https://letterboxd.com/" + role.toLowerCase().replace(/[^a-z]+/gu, "-") + "/" + slugify(first + " " + last) + "/" };
      }),
    }));
    const countrySet = pickDistinct(random, COUNTRIES, tier === "obscure" ? 1 : 1 + Math.floor(random() * 3));
    const primaryLanguage = pick(random, LANGUAGES);
    const spoken = pickDistinct(random, LANGUAGES, tier === "obscure" ? 1 : 1 + Math.floor(random() * 4));
    if (!spoken.includes(primaryLanguage)) spoken.push(primaryLanguage);
    const releaseCount = tier === "obscure" ? Math.floor(random() * 4) : Math.floor(random() * 30) + 1;
    const releases = [];
    for (let r = 0; r < releaseCount; r++) {
      const country = pick(random, countrySet);
      releases.push({
        date: year + "-" + String(1 + Math.floor(random() * 12)).padStart(2, "0") + "-" + String(1 + Math.floor(random() * 28)).padStart(2, "0"),
        type: pick(random, RELEASE_TYPES),
        countries: [{ name: country, certification: pick(random, CERTIFICATIONS[country] ?? ["NR"]), note: random() < 0.2 ? "Festival screening" : null }],
      });
    }
    const month = String(1 + Math.floor(random() * 12)).padStart(2, "0");
    const day = String(1 + Math.floor(random() * 28)).padStart(2, "0");
    yield {
      capturedAt: "2026-01-01T00:00:00.000Z",
      ids: {
        letterboxd: id,
        slug,
        imdb: hasImdb ? "tt" + String(1_000_000 + id).padStart(7, "0") : null,
        tmdb: hasTmdb ? id * 3 + 7 : null,
        tmdbType: hasTmdb ? (random() < 0.95 ? "movie" : "tv") : null,
      },
      title,
      originalTitle: random() < 0.25 ? title + " (Original)" : null,
      year,
      tagline: random() < 0.6 ? pick(random, TITLE_WORDS) + " " + pick(random, TITLE_NOUNS) + "." : null,
      synopsis: random() < 0.9 ? ("A " + pick(random, TITLE_WORDS).toLowerCase() + " tale of " + pick(random, TITLE_NOUNS).toLowerCase() + " unfolds across " + pick(random, COUNTRIES) + ", where " + pick(random, FIRST_NAMES) + " " + pick(random, LAST_NAMES) + " must confront the past.").repeat(1 + Math.floor(random() * 2)) : null,
      runtimeMinutes: 45 + Math.floor(random() * 160),
      releaseDate: year + "-" + month + "-" + day,
      genres: pickDistinct(random, GENRES, 1 + Math.floor(random() * 4)),
      themes: pickDistinct(random, THEMES, Math.floor(random() * 5)),
      studios: pickDistinct(random, STUDIOS, 1 + Math.floor(random() * 3)),
      countries: countrySet,
      primaryLanguage,
      spokenLanguages: spoken,
      alternativeTitles: Array.from({ length: Math.floor(random() * 6) }, (_, i) => title + " (" + pick(random, COUNTRIES) + " " + (i + 1) + ")"),
      cast,
      crew,
      releases,
      artwork: {
        posterUrl: random() < 0.9 ? "https://a.ltrbxd.com/resized/film-poster/" + String(id).split("").join("/") + "/" + id + "-" + slug + "-0-600-0-900-crop.jpg?v=" + (id * 2654435761 % 16 ** 8).toString(16).padStart(10, "0") : null,
        backdropUrl: random() < 0.85 ? "https://a.ltrbxd.com/resized/alternative-backdrop/" + String(id).split("").join("/") + "/tmdb/" + "k" + String(id * 31).slice(0, 32) + "-1920-1920-1080-1080-crop-000000.jpg?v=" + (id * 40503 % 16 ** 8).toString(16).padStart(10, "0") : null,
      },
      ratings: { value: Math.round((1 + random() * 4) * 10) / 10, count: ratingCount, reviewCount, distribution },
      statistics: {
        watched: Math.floor(ratingCount * (0.8 + random() * 0.8)),
        listed: Math.floor(ratingCount * 0.2),
        liked: Math.floor(ratingCount * 0.3),
      },
      popularReviews: reviews,
    };
  }
}
