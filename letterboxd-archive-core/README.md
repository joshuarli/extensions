# letterboxd-archive-core

Pure metadata and archive model for Letterboxd. It validates persisted film
records and provides stable film-key and upsert operations. It has no browser,
CLI, or filesystem dependency.

The archive keeps image URLs as strings. It does not download artwork or store
reviews, comments, ratings, or other member activity.
