# letterboxd-client-core

Public Letterboxd client used by `letterboxd-archive-cli`. It attaches to a
Chromium CDP endpoint, loads paginated release-date lists, and fetches film
details through the browser context's HTTP request client. Film pages are not
navigated or rendered. Artwork, media, fonts, and stylesheets are blocked while
loading release lists.

The client does not inspect or persist cookies and does not require a signed-in
account. Its CDP endpoint can use a headless browser, subject to Letterboxd's
Cloudflare checks.

The client stores no state. It exposes title, release date, synopsis, genres,
directors, cast, poster URL, and backdrop URL. Image files and member activity
are outside this client.
