# letterboxd-client-core

Public Letterboxd client used by `letterboxd-archive-cli`. It attaches to a
Chromium CDP endpoint, navigates once to Letterboxd so same-origin browser
fetches carry the browser's public-session context, and reads release-index
CSI fragments plus film, JSON, statistics, rating-histogram, and full-review
endpoints. Film pages are parsed offline; individual film pages are not
navigated or rendered. Artwork, media, fonts, and stylesheets are blocked
during the initial navigation, except Cloudflare challenge assets. When that
navigation lands on a Cloudflare check, the client brings the tab to the
front and waits up to five minutes for someone to complete it in the
browser, then loads the page again.

The release-index reader expects every nonfinal CSI page to contain all 72
film entries. A short page is an error rather than a silently incomplete
month. Film extraction covers Letterboxd, IMDb, and TMDB identifiers; titles,
runtime, release tables, genres, themes, studios, countries, languages,
cast/crew, artwork, aggregate ratings, public statistics, and the twelve
popular review cards embedded in film HTML. Truncated popular-review bodies
are expanded through Letterboxd's public full-text endpoint.

The client does not inspect or persist cookies and does not require a
signed-in account. Callers pass the CDP endpoint; a headless browser works
only while Letterboxd's Cloudflare checks pass without interaction. Image files, comments, recent reviews, lists,
watch availability, and member activity are outside this client.
