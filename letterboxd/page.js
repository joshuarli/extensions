async function letterboxdPage(request) {
  const LETTERBOXD_ORIGIN = "https://letterboxd.com";
  const CLOUDFLARE = /<title>\s*(?:just a moment|checking your browser)|id=["'](?:challenge-form|cf-challenge-running)["']/i;
  const AUTH_PATH = /^\/(?:sign-in|login)\/?$/;
  const FILM_PATH = /^https:\/\/letterboxd\.com\/film\/([^/]+)\/$/;
  const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "keygen", "link", "menuitem", "meta", "param", "source", "track", "wbr"]);
  const EMPTY_ATTRIBUTES = new Set(["allowfullscreen", "allowpaymentrequest", "async", "autofocus", "autoplay", "checked", "class", "contenteditable", "controls", "default", "defer", "disabled", "draggable", "formnovalidate", "hidden", "id", "ismap", "itemscope", "loop", "multiple", "muted", "nomodule", "novalidate", "open", "playsinline", "readonly", "required", "reversed", "selected", "style", "truespeed"]);
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const fetchBase = new URL(request.base || LETTERBOXD_ORIGIN).origin;
  const cfg = {
    rate: typeof request.rate === "number" ? request.rate : 0,
    pause_ms: typeof request.pause_ms === "number" ? request.pause_ms : 0,
    recovery: Array.isArray(request.recovery) ? request.recovery : [20000, 60000],
    server_retries: typeof request.server_retries === "number" ? request.server_retries : 2,
    server_backoff_ms: typeof request.server_backoff_ms === "number" ? request.server_backoff_ms : 5000,
    fetch_timeout_ms: typeof request.fetch_timeout_ms === "number" ? request.fetch_timeout_ms : 30000,
  };
  const limiter = globalThis.__letterboxdPageLimiter = globalThis.__letterboxdPageLimiter || { nextStart: 0 };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

  async function pace(count) {
    if (cfg.rate <= 0) return;
    const now = Date.now();
    const start = Math.max(now, limiter.nextStart);
    const step = Math.ceil(count * 1000 / cfg.rate);
    limiter.nextStart = start + step;
    if (start > now) await sleep(start - now);
  }

  function fetchUrl(url) {
    if (!request.base) return url;
    const base = request.base.replace(/\/$/u, "");
    if (url === base || url.startsWith(base + "/")) return url;
    const parsed = new URL(url, LETTERBOXD_ORIGIN);
    return base + parsed.pathname + parsed.search;
  }

  function sameFetchOrigin(url) {
    try {
      return new URL(url).origin === fetchBase;
    } catch {
      return false;
    }
  }

  function responsePath(url) {
    try {
      return new URL(url).pathname;
    } catch {
      return "";
    }
  }

  function secondsText(ms) {
    const whole = Math.floor(ms / 1000);
    const rem = ms % 1000;
    if (rem === 0) return String(whole);
    let fraction = String(rem + 1000).slice(1);
    while (fraction.endsWith("0")) fraction = fraction.slice(0, -1);
    return whole + "." + fraction;
  }

  function isChallenge(response) {
    return response.cfMitigated === "challenge" || CLOUDFLARE.test(response.text);
  }

  function isSessionFailure(response) {
    if (response.status === 429) return true;
    if (isChallenge(response)) return true;
    if (!sameFetchOrigin(response.url)) return false;
    return AUTH_PATH.test(responsePath(response.url));
  }

  function checkFetched(response) {
    if (isChallenge(response)) {
      throw new Error("Letterboxd returned a Cloudflare challenge. Open the public site in the attached browser and retry.");
    }
    let origin = "";
    try {
      origin = new URL(response.url).origin;
    } catch {
      origin = "";
    }
    if (origin !== fetchBase) {
      throw new Error("Letterboxd redirected outside " + LETTERBOXD_ORIGIN + ": " + origin);
    }
    if (AUTH_PATH.test(responsePath(response.url))) {
      throw new Error("Letterboxd redirected to sign-in for a public page. Sign-in is required for this route.");
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error("Letterboxd returned HTTP " + response.status + " for " + response.url);
    }
  }

  async function fetchRaw(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException("Letterboxd fetch timed out.", "TimeoutError")), cfg.fetch_timeout_ms);
    try {
      const response = await fetch(fetchUrl(url), { credentials: "include", signal: controller.signal });
      return {
        status: response.status,
        url: response.url,
        cfMitigated: response.headers.get("cf-mitigated"),
        text: await response.text(),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function challengeError(url) {
    const error = new Error("Letterboxd returned a Cloudflare challenge.");
    error.challengeUrl = url;
    return error;
  }

  async function refreshSession(backoff, notes) {
    notes.push("Letterboxd session expired; refreshing browser clearance with a real navigation.");
    const response = await fetchRaw(LETTERBOXD_ORIGIN + "/films/");
    if (!response.url) throw new Error("Letterboxd session refresh navigation returned no response.");
    notes.push("Waiting " + secondsText(backoff) + "s for the session to recover before retrying.");
    await sleep(backoff);
  }

  async function fetchBatch(urls, notes) {
    let sessionAttempts = 0;
    let serverRetries = 0;
    while (true) {
      await pace(urls.length);
      const responses = await Promise.all(urls.map((url) => fetchRaw(url)));
      for (let index = 0; index < responses.length; index += 1) {
        if (isChallenge(responses[index])) {
          throw challengeError(responses[index].url || urls[index]);
        }
      }
      const sessionFailed = responses.some(isSessionFailure);
      const serverFailed = responses.some((response) => response.status >= 500);
      if (sessionFailed) {
        if (sessionAttempts >= cfg.recovery.length) {
          for (const response of responses) checkFetched(response);
          return responses;
        }
        await refreshSession(cfg.recovery[sessionAttempts], notes);
        sessionAttempts += 1;
        continue;
      }
      if (serverFailed && serverRetries < cfg.server_retries) {
        serverRetries += 1;
        notes.push("Letterboxd returned a server error; retrying in " + secondsText(cfg.server_backoff_ms) + "s.");
        await sleep(cfg.server_backoff_ms);
        continue;
      }
      for (const response of responses) checkFetched(response);
      return responses;
    }
  }

  function objectRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
  }

  function stringProperty(value, key) {
    const property = objectRecord(value)?.[key];
    return typeof property === "string" && property.trim() !== "" ? property : null;
  }

  function numberProperty(value, key) {
    const property = objectRecord(value)?.[key];
    return typeof property === "number" && Number.isFinite(property) ? property : null;
  }

  function values(value) {
    if (value === undefined || value === null) return [];
    return Array.isArray(value) ? value : [value];
  }

  function compactWhitespace(value) {
    return value.replace(/\u00a0/gu, " ").replace(/\s+/gu, " ").trim();
  }

  function elementText(element) {
    return compactWhitespace(element?.textContent ?? "");
  }

  function absoluteLetterboxdUrl(href) {
    if (href === null || href === "") return null;
    const url = new URL(href, LETTERBOXD_ORIGIN);
    if (url.origin !== LETTERBOXD_ORIGIN) return null;
    return url.toString();
  }

  function linkedName(anchor) {
    const url = absoluteLetterboxdUrl(anchor.getAttribute("href"));
    const name = elementText(anchor);
    return url === null || name === "" ? null : { name, url };
  }

  function linkedNames(section) {
    if (!section) return [];
    return Array.from(section.querySelectorAll("a[href]")).flatMap((anchor) => {
      const link = linkedName(anchor);
      return link === null ? [] : [link];
    });
  }

  function proseText(element) {
    const parts = [];
    const walk = (node) => {
      if (node.nodeType === 3) {
        parts.push(node.nodeValue ?? "");
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toLowerCase();
      if (tag === "br") {
        parts.push("\n");
        return;
      }
      for (const grandchild of Array.from(node.childNodes)) walk(grandchild);
      if (["p", "div", "blockquote", "li", "ul", "ol"].includes(tag)) parts.push("\n\n");
    };
    for (const child of Array.from(element.childNodes)) walk(child);
    return parts.join("")
      .replace(/\u00a0/gu, " ")
      .replace(/[ \t]+\n/gu, "\n")
      .replace(/\n[ \t]+/gu, "\n")
      .replace(/[ \t]{2,}/gu, " ")
      .replace(/\n{3,}/gu, "\n\n")
      .trim();
  }

  function escapeText(value) {
    return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/\u00a0/gu, "&#160;");
  }

  function serializeAttr(name, value) {
    if (value === "" && EMPTY_ATTRIBUTES.has(name)) {
      if (["id", "class", "style"].includes(name)) return null;
      return name;
    }
    return name + "=\"" + value.replace(/"/gu, "&quot;") + "\"";
  }

  function serializeNode(node) {
    if (node.nodeType === 3) return escapeText(node.nodeValue ?? "");
    if (node.nodeType !== 1) return "";
    const tag = node.tagName.toLowerCase();
    let out = "<" + tag;
    for (const attr of Array.from(node.attributes)) {
      const rendered = serializeAttr(attr.name.toLowerCase(), attr.value);
      if (rendered !== null) out += " " + rendered;
    }
    if (VOID_TAGS.has(tag)) return out + ">";
    out += ">";
    for (const child of Array.from(node.childNodes)) out += serializeNode(child);
    return out + "</" + tag + ">";
  }

  function innerHtml(element) {
    let out = "";
    for (const child of Array.from(element.childNodes)) out += serializeNode(child);
    return out;
  }

  function documentFromHtml(html) {
    return new DOMParser().parseFromString(html, "text/html");
  }

  function parseJsonLd(document) {
    const records = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).flatMap((script) => {
      const text = (script.textContent ?? "")
        .replace(/^\s*\/\*\s*<!\[CDATA\[\s*\*\/\s*/u, "")
        .replace(/\s*\/\*\s*\]\]>\s*\*\/\s*$/u, "");
      if (text.trim() === "") return [];
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed;
      const graph = objectRecord(parsed)?.["@graph"];
      return Array.isArray(graph) ? graph : [parsed];
    }).flatMap((entry) => {
      const record = objectRecord(entry);
      return record === null ? [] : [record];
    });
    return records.find((entry) => {
      const type = entry["@type"];
      return type === "Movie" || Array.isArray(type) && type.includes("Movie");
    }) ?? {};
  }

  function peopleFromJsonLd(source) {
    return values(source).flatMap((entry) => {
      const name = typeof entry === "string" ? entry : stringProperty(entry, "name");
      const sameAs = objectRecord(entry)?.["sameAs"];
      const url = typeof sameAs === "string" ? absoluteLetterboxdUrl(sameAs) : null;
      return name === null || url === null ? [] : [{ name, url }];
    });
  }

  function panelSections(panel) {
    if (panel === null) return [];
    const children = Array.from(panel.children);
    return children.flatMap((child, index) => {
      if (child.tagName.toLowerCase() !== "h3") return [];
      const body = children[index + 1];
      if (!body || body.tagName.toLowerCase() === "h3") return [];
      const heading = elementText(child.querySelector(".crewrole.-full") ?? child.querySelector("span") ?? child);
      return heading === "" ? [] : [{ heading, body }];
    });
  }

  function detailSection(panel, names) {
    const lower = new Set(names.map((name) => name.toLowerCase()));
    return panelSections(panel).find((section) => lower.has(section.heading.toLowerCase()))?.body ?? null;
  }

  function parseDateText(value) {
    const match = /^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})$/u.exec(value);
    if (!match) return null;
    const month = MONTHS.indexOf(match[2]);
    if (month < 0) return null;
    const year = Number(match[3]);
    const day = Number(match[1]);
    const date = new Date(Date.UTC(year, month, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
    return date.toISOString().slice(0, 10);
  }

  function parseReleases(panel) {
    if (panel === null) return [];
    const children = Array.from(panel.children);
    const releases = [];
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      if (!child.classList.contains("release-table-title")) continue;
      const type = elementText(child);
      const table = children[index + 1];
      if (!table || !table.classList.contains("release-table")) continue;
      for (const item of Array.from(table.children).filter((entry) => entry.classList.contains("listitem"))) {
        const date = parseDateText(elementText(item.querySelector(".date")));
        if (date === null) continue;
        const countries = Array.from(item.querySelectorAll(".release-country")).map((country) => ({
          name: elementText(country.querySelector(".name")),
          certification: elementText(country.querySelector(".release-certification-badge .label")) || null,
          note: elementText(country.querySelector(".release-note")) || null,
        })).filter((country) => country.name !== "");
        releases.push({ date, type, countries });
      }
    }
    return releases;
  }

  function parseCount(value) {
    if (value === null) return null;
    const compact = value.replace(/\u00a0/gu, " ");
    const abbreviated = /([\d,.]+)([KMB])\b/iu.exec(compact);
    const match = abbreviated ?? /([\d,.]+)/u.exec(compact);
    if (!match) return null;
    const number = Number(match[1].replace(/,/gu, ""));
    if (!Number.isFinite(number)) return null;
    const scale = abbreviated?.[2]?.toUpperCase() === "K" ? 1000
      : abbreviated?.[2]?.toUpperCase() === "M" ? 1000000
      : abbreviated?.[2]?.toUpperCase() === "B" ? 1000000000
      : 1;
    return Math.round(number * scale);
  }

  function parseStatistics(html) {
    if (html === null) return null;
    const document = documentFromHtml(html);
    const statistic = (className) => {
      const label = document.querySelector(".production-statistic." + className)?.getAttribute("aria-label") ?? null;
      return parseCount(label);
    };
    return {
      watched: statistic("-watches"),
      listed: statistic("-lists"),
      liked: statistic("-likes"),
    };
  }

  function parseDistribution(html) {
    if (html === null) return [];
    const document = documentFromHtml(html);
    const counts = Array.from(document.querySelectorAll(".rating-histogram .barcolumn[title]")).map((bar) => {
      const title = bar.getAttribute("title");
      if (title !== null && /^No\s+/u.test(title)) return 0;
      const count = parseCount(title);
      if (count === null) throw new Error("Letterboxd returned an unreadable rating histogram count.");
      return count;
    });
    if (counts.length !== 0 && counts.length !== 10) {
      throw new Error("Letterboxd returned " + counts.length + " rating histogram buckets instead of 10.");
    }
    return counts;
  }

  function parseDurationMinutes(value) {
    if (typeof value !== "string") return null;
    const match = /^PT(?:(\d+)H)?(?:(\d+)M)?/u.exec(value);
    if (!match) return null;
    return Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
  }

  function parseStarRating(label) {
    if (label === null) return null;
    const stars = [...label].filter((character) => character === "★").length;
    const half = label.includes("½") ? 0.5 : 0;
    return stars + half;
  }

  function parseReviews(document) {
    const reviews = [];
    const truncated = [];
    const articles = Array.from(document.querySelectorAll("section.js-popular-reviews article.production-viewing"));
    for (let index = 0; index < articles.length; index += 1) {
      const article = articles[index];
      const viewingId = article.getAttribute("data-viewing-id");
      const username = article.getAttribute("data-person");
      if (viewingId === null || username === null) throw new Error("Letterboxd popular review is missing its viewing or author identifier.");
      const body = article.querySelector(".js-review-body");
      const bodyText = body === null ? "" : proseText(body);
      const fullTextUrl = body?.getAttribute("data-full-text-url") ?? null;
      if (bodyText.trimEnd().endsWith("…") && fullTextUrl !== null) {
        truncated.push({ viewingId, fullTextUrl });
      }
      const commentText = elementText(article.querySelector('a[href$="#comments"] .label'));
      reviews.push({
        rank: index + 1,
        viewingId,
        authorUsername: username,
        authorDisplayName: elementText(article.querySelector(".displayname")) || username,
        rating: parseStarRating(article.querySelector(".inline-rating svg")?.getAttribute("aria-label") ?? null),
        bodyHtml: body === null ? "" : innerHtml(body).trim(),
        language: body?.getAttribute("lang") ?? null,
        containsSpoilers: article.querySelector(".js-spoiler-container") !== null,
        likeCount: Number(article.querySelector(".like-link-target")?.getAttribute("data-count") ?? 0),
        commentCount: parseCount(commentText) ?? 0,
      });
    }
    return { reviews, truncated };
  }

  function artworkUrl(value) {
    if (value === null || value === "") return null;
    const url = new URL(value, LETTERBOXD_ORIGIN);
    if (url.protocol !== "https:") throw new Error("Letterboxd returned a non-HTTPS artwork URL.");
    return url.toString();
  }

  function imageFromJsonLd(value) {
    if (typeof value === "string") return value;
    for (const entry of values(value)) {
      const url = stringProperty(entry, "url");
      if (url !== null) return url;
    }
    return null;
  }

  function parseJsonPayload(jsonText) {
    const parsed = JSON.parse(jsonText);
    const record = objectRecord(parsed);
    if (record === null) throw new Error("Letterboxd film JSON did not contain an object.");
    return record;
  }

  function parseFilmPage(input) {
    const document = documentFromHtml(input.html);
    const canonicalHref = document.querySelector('link[rel="canonical"]')?.getAttribute("href");
    const jsonLd = parseJsonLd(document);
    const json = parseJsonPayload(input.jsonText);
    const canonical = absoluteLetterboxdUrl(canonicalHref ?? stringProperty(jsonLd, "url"))
      ?? (typeof json["url"] === "string" ? absoluteLetterboxdUrl(json["url"]) : null);
    if (canonical === null || !/^https:\/\/letterboxd\.com\/film\/[^/]+\/$/u.test(canonical)) {
      throw new Error("Letterboxd film page has no valid canonical film URL.");
    }
    const slug = new URL(canonical).pathname.split("/")[2];
    const details = document.querySelector("#tab-panel-details");
    const genresPanel = document.querySelector("#tab-panel-genres");
    const crewPanel = document.querySelector("#tab-panel-crew");
    const crew = panelSections(crewPanel).map((section) => ({
      role: section.heading,
      people: linkedNames(section.body),
    })).filter((credit) => credit.people.length > 0);
    const directorCredit = crew.find((credit) => credit.role === "Director" || credit.role === "Directors");
    if (!directorCredit?.people.length) {
      const jsonLdDirectors = peopleFromJsonLd(jsonLd["director"]);
      if (jsonLdDirectors.length > 0) crew.unshift({ role: "Director", people: jsonLdDirectors });
    }
    const studios = linkedNames(detailSection(details, ["Studio", "Studios"]));
    const countries = linkedNames(detailSection(details, ["Country", "Countries"]));
    const primaryLanguages = linkedNames(detailSection(details, ["Language", "Primary Language"]));
    const spokenLanguages = linkedNames(detailSection(details, ["Spoken Languages", "Spoken Language"]));
    const alternativeText = elementText(detailSection(details, ["Alternative Titles", "Alternative Title"])?.querySelector("p")
      ?? detailSection(details, ["Alternative Titles", "Alternative Title"]));
    const genresSection = detailSection(genresPanel, ["Genres", "Genre"]);
    const themesSection = detailSection(genresPanel, ["Themes", "Theme"]);
    const genres = linkedNames(genresSection).filter((link) => link.url.includes("/films/genre/")).map((link) => link.name);
    const themes = linkedNames(themesSection).filter((link) => link.url.includes("/films/theme/") || link.url.includes("/films/mini-theme/"));
    const cast = Array.from(document.querySelectorAll("#tab-panel-cast .cast-list > a[href]")).flatMap((anchor) => {
      const person = linkedName(anchor);
      if (person === null) return [];
      const character = compactWhitespace(anchor.getAttribute("title") ?? "");
      return [{ ...person, character: character === "" ? null : character }];
    });
    const releases = parseReleases(document.querySelector("#tab-panel-releases-by-date"));
    const releaseDates = releases.map((release) => release.date);
    const schemaDate = stringProperty(jsonLd, "dateCreated") ?? stringProperty(jsonLd, "datePublished");
    if (schemaDate !== null && /^\d{4}-\d{2}-\d{2}$/u.test(schemaDate)) releaseDates.push(schemaDate);
    const releaseDate = releaseDates.length === 0 ? null : releaseDates.reduce((minimum, date) => date < minimum ? date : minimum);
    const imdbHref = document.querySelector('a[data-track-action="IMDb"]')?.getAttribute("href") ?? null;
    const imdb = imdbHref === null ? null : /(?:^|\/)tt\d+/u.exec(imdbHref)?.[0].replace(/^\//u, "") ?? null;
    const tmdbHref = document.querySelector('a[data-track-action="TMDB"]')?.getAttribute("href") ?? null;
    const tmdbMatch = tmdbHref === null ? null : /themoviedb\.org\/(movie|tv)\/(\d+)/u.exec(tmdbHref);
    const aggregate = objectRecord(jsonLd["aggregateRating"]);
    const backdrop = document.querySelector("#backdrop");
    const meta = (name) => document.querySelector('meta[property="' + name + '"]')?.getAttribute("content") ?? null;
    const reviews = parseReviews(document);
    const title = stringProperty(jsonLd, "name") ?? stringProperty(json, "name") ?? meta("og:title");
    if (title === null) throw new Error("Letterboxd film page has no movie title: " + canonical);
    const letterboxdId = numberProperty(json, "id");
    if (letterboxdId === null) throw new Error("Letterboxd film page has no numeric film id: " + canonical);
    const film = {
      capturedAt: input.capturedAt,
      ids: {
        letterboxd: letterboxdId,
        slug,
        imdb,
        tmdb: tmdbMatch === null ? null : Number(tmdbMatch[2]),
        tmdbType: tmdbMatch === null ? null : tmdbMatch[1] === "tv" ? "tv" : "movie",
      },
      title,
      originalTitle: stringProperty(json, "originalName"),
      year: numberProperty(json, "releaseYear") ?? (schemaDate === null ? null : Number(schemaDate.slice(0, 4))),
      tagline: elementText(document.querySelector(".production-synopsis .tagline")) || null,
      synopsis: stringProperty(jsonLd, "description") ?? meta("og:description"),
      runtimeMinutes: numberProperty(json, "runTime") ?? parseDurationMinutes(jsonLd["duration"]),
      releaseDate,
      genres: genres.length > 0 ? genres : values(jsonLd["genre"]).flatMap((entry) => typeof entry === "string" ? [entry] : []),
      themes: themes.map((theme) => theme.name),
      studios: studios.length > 0 ? studios.map((studio) => studio.name) : peopleFromJsonLd(jsonLd["productionCompany"]).map((studio) => studio.name),
      countries: countries.map((country) => country.name),
      primaryLanguage: primaryLanguages[0]?.name ?? null,
      spokenLanguages: spokenLanguages.map((language) => language.name),
      alternativeTitles: alternativeText === "" ? [] : alternativeText.split(",").map((title) => title.trim()).filter((title) => title !== ""),
      cast,
      crew,
      releases,
      artwork: {
        posterUrl: artworkUrl(imageFromJsonLd(jsonLd["image"]) ?? meta("og:image")),
        backdropUrl: artworkUrl(backdrop?.getAttribute("data-backdrop") ?? null),
      },
      ratings: aggregate === null && input.histogramHtml === null ? null : {
        value: numberProperty(aggregate, "ratingValue"),
        count: numberProperty(aggregate, "ratingCount"),
        reviewCount: numberProperty(aggregate, "reviewCount"),
        distribution: parseDistribution(input.histogramHtml),
      },
      statistics: parseStatistics(input.statsHtml),
      popularReviews: reviews.reviews,
    };
    return { film, truncatedReviews: reviews.truncated };
  }

  function parseFullReviewText(html) {
    const document = documentFromHtml('<div id="review-body">' + html + "</div>");
    const body = document.querySelector("#review-body");
    if (body === null || proseText(body) === "") throw new Error("Letterboxd full review text was empty.");
    return { bodyHtml: innerHtml(body).trim() };
  }

  function parseReleaseIndexPage(html) {
    const document = documentFromHtml(html);
    const entries = Array.from(document.querySelectorAll('[data-item-link^="/film/"]')).flatMap((element, index) => {
      const href = element.getAttribute("data-item-link");
      if (href === null) return [];
      const url = absoluteLetterboxdUrl(href);
      return url === null ? [] : [{ href: url, position: index + 1 }];
    });
    return {
      entries,
      hasNext: document.querySelector("li.paginate-next a, a.next") !== null,
    };
  }

  function errorMessage(error) {
    if (error && error.name === "TimeoutError") return "Letterboxd fetch timed out.";
    if (error && typeof error.message === "string") return error.message;
    return String(error);
  }

  async function readFilm(url, capturedAt) {
    const notes = [];
    try {
      const found = FILM_PATH.exec(url);
      if (found === null) throw new Error("Unrecognized Letterboxd film URL: " + url);
      const slug = found[1];
      const urls = [
        url,
        LETTERBOXD_ORIGIN + "/film/" + slug + "/json/",
        LETTERBOXD_ORIGIN + "/csi/film/" + slug + "/stats/",
        LETTERBOXD_ORIGIN + "/csi/film/" + slug + "/rating-histogram/",
      ];
      const responses = await fetchBatch(urls, notes);
      const parsed = parseFilmPage({
        html: responses[0].text,
        jsonText: responses[1].text,
        statsHtml: responses[2].text,
        histogramHtml: responses[3].text,
        capturedAt,
      });
      let film = parsed.film;
      if (parsed.truncatedReviews.length > 0) {
        const fullUrls = parsed.truncatedReviews.map((review) => review.fullTextUrl);
        const fullResponses = await fetchBatch(fullUrls, notes);
        const bodies = new Map();
        for (let index = 0; index < parsed.truncatedReviews.length; index += 1) {
          const review = parsed.truncatedReviews[index];
          if (index >= fullResponses.length) throw new Error("Letterboxd returned no full review text for " + review.viewingId);
          bodies.set(review.viewingId, parseFullReviewText(fullResponses[index].text).bodyHtml);
        }
        film = {
          ...film,
          popularReviews: film.popularReviews.map((review) => bodies.has(review.viewingId)
            ? { ...review, bodyHtml: bodies.get(review.viewingId) }
            : review),
        };
      }
      await sleep(cfg.pause_ms);
      return { url, kind: "ok", film, error: null, challengeUrl: null, notes };
    } catch (error) {
      if (error && error.challengeUrl) {
        return { url, kind: "challenge", film: null, error: null, challengeUrl: error.challengeUrl, notes };
      }
      await sleep(cfg.pause_ms);
      return { url, kind: "error", film: null, error: errorMessage(error), challengeUrl: null, notes };
    }
  }

  async function readIndex(url) {
    const notes = [];
    try {
      const responses = await fetchBatch([url], notes);
      const page = parseReleaseIndexPage(responses[0].text);
      await sleep(cfg.pause_ms);
      return { url, kind: "ok", page, error: null, challengeUrl: null, notes };
    } catch (error) {
      if (error && error.challengeUrl) {
        return { url, kind: "challenge", page: null, error: null, challengeUrl: error.challengeUrl, notes };
      }
      await sleep(cfg.pause_ms);
      return { url, kind: "error", page: null, error: errorMessage(error), challengeUrl: null, notes };
    }
  }

  async function readParsedFilm(urls, capturedAt) {
    const notes = [];
    try {
      const wanted = [urls.html, urls.json];
      const statsIndex = urls.stats === null || urls.stats === undefined ? -1 : wanted.length;
      if (statsIndex >= 0) wanted.push(urls.stats);
      const histogramIndex = urls.histogram === null || urls.histogram === undefined ? -1 : wanted.length;
      if (histogramIndex >= 0) wanted.push(urls.histogram);
      const responses = await fetchBatch(wanted, notes);
      const parsed = parseFilmPage({
        html: responses[0].text,
        jsonText: responses[1].text,
        statsHtml: statsIndex >= 0 ? responses[statsIndex].text : null,
        histogramHtml: histogramIndex >= 0 ? responses[histogramIndex].text : null,
        capturedAt,
      });
      return { kind: "ok", parsed, error: null, notes };
    } catch (error) {
      return { kind: "error", parsed: null, error: errorMessage(error), notes };
    }
  }

  async function readFullReview(url) {
    const notes = [];
    try {
      const responses = await fetchBatch([url], notes);
      return { kind: "ok", full: parseFullReviewText(responses[0].text), error: null, notes };
    } catch (error) {
      return { kind: "error", full: null, error: errorMessage(error), notes };
    }
  }

  async function challengeState(url) {
    try {
      const response = await fetchRaw(url);
      return { clear: !isChallenge(response) };
    } catch {
      return { clear: false };
    }
  }

  const op = request.op;
  if (op === "films") {
    return await Promise.all((request.films || []).map((url) => readFilm(url, request.capturedAt)));
  }
  if (op === "index") {
    return await Promise.all((request.pages || []).map((url) => readIndex(url)));
  }
  if (op === "parse-film") {
    return await readParsedFilm(request.urls, request.capturedAt);
  }
  if (op === "parse-full-review") {
    return await readFullReview(request.url);
  }
  if (op === "challenge") {
    return await challengeState(request.url);
  }
  throw new Error("Unknown page operation: " + op);
}
