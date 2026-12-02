# letterboxd-archive-core

Pure metadata and archive model for Letterboxd. It validates film records at
the parse boundary. It has no browser, CLI, or filesystem dependency; SQLite
storage lives in `letterboxd-archive-cli`.

Schema version 3 records film identifiers, descriptive metadata, release
tables, cast/crew, artwork URLs, aggregate ratings, public statistics, and
popular reviews. Ratings, statistics, likes, and review popularity are point
in time values; each film carries `capturedAt` for that snapshot. Version 3
trims what version 2 stored redundantly or derivably: canonical and review
URLs deterministic from slugs, the internal letterboxd lid, the 2x backdrop
crop, fan-count display strings, taxonomy filter URLs, author avatars, and
plain-text copies of review HTML. Directors are one crew role rather than a
duplicate array. The archive keeps image URLs as strings and does not
download artwork or store comments, recent reviews, lists, watch
availability, or member activity.
