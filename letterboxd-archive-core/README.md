# letterboxd-archive-core

Pure metadata and archive model for Letterboxd. It validates persisted film
records and provides stable film-key and upsert operations. It has no browser,
CLI, or filesystem dependency.

Schema version 2 records film identifiers, descriptive metadata, release
tables, cast/crew, artwork URLs, aggregate ratings, public statistics, and
popular reviews. Ratings, statistics, likes, and review popularity are point
in time values; each film carries `capturedAt` for that snapshot. The archive
keeps image URLs as strings and does not download artwork or store comments,
recent reviews, lists, watch availability, or member activity.
