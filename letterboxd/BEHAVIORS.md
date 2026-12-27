# Behaviors and tests

Every ported behavior has a named XSH test.

## Command line and messages (`tests/options.xsh`)

- `--help`/`-h`, `--version`/`-v`, bare invocation, and `films --help`: `help_and_version_flags_print_and_exit_zero`.
- `LETTERBOXD_BUILD_REVISION` validation: `build_revision_must_be_a_git_revision_or_unbuilt`.
- Unknown command, unexpected argument, unknown option, missing value, flag with value, repeated option, exit status 2 and usage text: `unknown_commands_and_unexpected_arguments_exit_two`.
- Defaults, `--out`, `--year`, `--month`, `--all`, `--pause-ms`, `--rate`, `--concurrency`, `--cdp-url`, `--slugs-file`, single-dash options, `DL_ROOT` default: `each_option_parses_with_its_default_and_overrides`.
- Ranges and incompatible combinations with usage errors: `option_ranges_and_combinations_are_rejected`.
- Slug list comments/blanks/case-insensitive dedupe and path-escape rejection: `slug_list_ignores_blanks_and_comments_and_dedupes_case_insensitively`.

## URL, token and artwork rules (`tests/operations.xsh`)

- Release index URLs and per-scan token binding, invalid page/token: `release_index_urls_tie_pages_to_one_scan_token`.
- Release-year bounds: `release_year_urls_reject_out_of_range_years`.
- Ordinary and uppercase slug handling: `film_slugs_accept_ordinary_slugs_and_build_lowercase_urls`.
- Path-escape and length rejection for slugs: `film_slugs_reject_path_escapes`.
- Relative/absolute origin resolution and outside-origin refusal: `letterboxd_urls_resolve_relative_paths_and_refuse_other_origins`.
- HTTPS artwork resolution and refusal of HTTP artwork: `artwork_urls_require_https_and_resolve_against_letterboxd`.
- UUID-shaped unique scan tokens: `scan_tokens_are_unique_uuid_shaped_tokens`.

## HTML parsing and film records (`tests/parse.xsh`)

- Differential TypeScript/XSH equality for all fixtures (companion-2025, missing-you-2025, ne-zha-2, empty histogram, missing review body, full review, release index): `differential_fixture_parsers_match_the_typescript_parser`.
- Empty histogram buckets default to zero: `empty_histogram_buckets_count_as_zero_ratings`.
- Earliest release date and grouped release rows, cast/crew, alternative titles, statistics: `earliest_release_uses_grouped_release_tables_not_first_row`.
- TMDB TV identifiers and null runtime: `tmdb_tv_identifiers_come_from_external_link`.
- Original title and truncated review detection: `original_titles_and_truncated_reviews_are_detected`.
- Missing review body and language: `popular_review_without_body_is_empty`.
- Full-review prose/html extraction and empty response: `full_review_text_extracts_prose_and_keeps_html`.
- Release index page entries, position and next-page flag: `release_index_page_extracts_72_entries_and_next`.
- Truncated non-final and empty release index pages: `release_index_rejects_truncated_nonfinal_page`.
- Missing canonical URL, title and numeric id errors: `film_page_errors_name_missing_canonical_title_and_id`.
- Entities, quotes, void tags, implied close and serialization: `parser_handles_entities_quotes_void_tags_and_implied_closes`.
- Histogram bucket/count errors and non-object JSON: `histogram_and_json_payload_errors_are_reported`.

## SQLite schema, migrations and read APIs (`tests/store.xsh`)

- Round trip, normalized relations, counters, zlib block, artwork and release/cast rows: `store_round_trips_film_through_normalized_relations`.
- Resave replacement and lookup dedupe: `resave_replaces_a_films_rows_and_deduplicates_lookups`.
- Non-unique IMDb/TMDB indexes: `distinct_films_may_share_imdb_and_tmdb_ids`.
- Artwork template factoring and corrupt marker rejection: `artwork_template_urls_factor_and_round_trip`.
- Slug conflicts roll back without deleting existing film: `save_rejects_slug_conflict_without_deleting_either_film`.
- Invalid batch rollback: `save_rolls_back_a_batch_when_a_film_is_invalid`.
- Taxonomy dedupe in order: `taxonomy_names_are_deduplicated_in_order`.
- Scan position set/overwrite/clear: `scan_positions_are_stored_and_cleared_per_release_year`.
- Month positions discard once via `scan_positions_scope`: `month_scan_positions_are_dropped_once_on_open`.
- Review/artwork/release/cast read reconstruction: `film_read_apis_reconstruct_reviews_artwork_releases_and_cast`.
- Duplicate/unsorted ranks keep bodies paired: `review_bodies_stay_with_their_review_when_ranks_duplicate_or_unsorted`.
- Out-of-range schema rejection: `archive_from_another_schema_version_is_rejected`.
- v4 to v9 migration preserving rows/FTS: `v4_archive_migrates_preserving_every_record_to_v9`.
- Interrupted v5–v8 stamps resume to v9: `interrupted_versions_5_through_8_resume_to_v9`.
- False v9 stamp repair: `false_v9_stamp_with_a_v4_shape_is_repaired`.
- Future schema rejection without file change: `future_schema_version_is_rejected_without_modifying_the_file`.
- Review HTML zlib layout: `review_html_is_compressed_with_zlib_at_the_storage_boundary`.
- **Required interop**: TypeScript-written archive read by XSH and XSH-written archive read by TypeScript with equal rows: `xsh_store_opens_typescript_archive_and_both_produce_equal_rows`.

## Dedicated profile and browser launch (`tests/profile.xsh`)

- `XDG_STATE_HOME`/`HOME` profile path: `profile_directory_uses_xdg_state_home_or_home`.
- `DevToolsActivePort` parsing/rejection: `active_port_reads_devtools_active_port_and_rejects_bad_values`.
- Dedicated launch arguments: `launch_argv_uses_the_dedicated_profile_and_ephemeral_port`.
- Browser executable selection: `first_executable_picks_the_first_runnable_candidate`.
- Launch and reuse of profile browser, missing browser error: `ensure_reuses_a_running_profile_browser_and_starts_one_when_absent`.
- Launch timeout message: `ensure_times_out_when_the_launched_browser_never_answers`.

## Client fetch, retry, challenge and sign-in (`tests/client.xsh`)

- Film fetch and save from slugs file: `client_fetches_a_film_from_slugs_file_and_saves_it`.
- Skip archived slugs: `client_skips_slugs_already_in_the_archive`.
- Session refresh navigation, wait and retry after sign-in redirect: `client_refreshes_an_expired_session_and_retries`.
- Exhaust recovery attempts and sign-in error: `client_gives_up_when_sign_in_keeps_redirecting`.
- Server 5xx retry and final HTTP error: `client_retries_server_errors_up_to_the_limit_then_fails`.
- Cloudflare challenge wait, page poll, reload and continue: `client_waits_for_a_cloudflare_challenge_to_clear_and_reloads`.
- Cloudflare challenge timeout reason: `client_challenge_timeout_stops_with_the_challenge_reason`.
- Outside-origin redirect and HTTP 404 messages: `client_refuses_redirects_outside_letterboxd_and_reports_http_status`.
- Truncated full review expansion through endpoint: `client_expands_truncated_reviews_through_the_full_text_endpoint`.
- Rate/concurrency validation before opening tab: `client_validates_rate_and_concurrency_before_opening_a_tab`.
- Driver failure message keeps archive: `client_reports_driver_failures_and_keeps_the_archive`.

## Crawl, resume, batching, lock and signals (`tests/crawl.xsh`)

- Month scan, status lines, scan row and stdout summary: `month_crawl_saves_films_and_records_the_scan`.
- Slugs skip archived films and reject invalid slug list exit 2: `crawl_by_slugs_skips_archived_films_and_rejects_invalid_slugs`.
- Batch flush and rotation exit 42 persisting films: `batch_flush_and_rotation_budget_persist_completed_films`.
- `--all` newest-first and completion month 0/scan-position clear: `all_crawl_runs_newest_first_and_marks_completed_years`.
- Resume alignment validation/restart from page 1: `all_crawl_resumes_from_a_saved_page_and_restarts_when_alignment_changed`.
- Empty index and no month matches errors: `month_crawl_reports_no_films_or_no_matching_month`.
- Archive lock conflict then lock release: `a_running_archive_lock_refuses_a_second_run`.
- Lost browser flushes saved film and resume finishes: `lost_browser_keeps_saved_films_and_resume_finishes`.
- SIGINT/SIGTERM/SIGHUP/SIGQUIT notice, exit codes, flush and resume: `stop_signals_int_term_hup_quit_flush_and_resume`.
- Second stop signal forces original signal exit: `second_stop_signal_forces_exit_by_the_original_signal`.

## Ops XSH replacement (`tests/ops.xsh`)

- Atomic WAL-safe online backup and failure cleanup: `sqlite_backup_copies_a_live_wal_database_atomically`.
- Film count or `-1`: `film_count_prints_the_count_or_minus_one`.
- Snapshot validation and missing/empty/no-films errors: `validate_sqlite_reports_valid_snapshots_and_bad_files`.
- Dotted JSON field printing and silent failure: `json_field_reads_dotted_fields_and_fails_silently`.
- Sorted indent-2 manifest JSON: `write_manifest_writes_sorted_indent_two_json`.
- Shell scripts are POSIX `sh -n` clean and Python-free: `ops_shell_scripts_are_posix_sh_without_python`.
