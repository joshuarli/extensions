# Onefile CLI

Save a web page from the terminal as the same universal self-extracting `.u.zip.html` archive as the Onefile extension:

```sh
pnpm dl onefile save https://example.com/
pnpm dl onefile save https://example.com/ --out ./saved
pnpm dl onefile save https://example.com/ --portable
pnpm dl onefile save https://example.com/ --backend=bctl --session onefile
pnpm dl onefile save https://example.com/ --cdp-url http://127.0.0.1:9222
pnpm dl onefile explode "./saved/Example.u.zip.html"
pnpm dl onefile explode "./saved/Example.u.zip.html" --out ./exported
pnpm dl onefile repack "./saved/Example.u.zip.html" --portable
```

The command opens a new tab, waits for load, captures the page, writes the archive, prints its path, and closes that tab. An existing file is never overwritten. Missing resources are recorded in the archive banner and `metadata.json` and reported on stderr. See [the format](../extension-onefile/FORMAT.md) for viewing and extraction details.

`--portable` writes `Title (timestamp).portable.html` instead: the same page and ZIP, with the ZIP embedded as base64 so images render from `file://` in any browser without a local server. It costs about a third more bytes for the payload and is not itself a ZIP.

`explode` writes a folder containing the page with the viewer removed and every archive entry at its path (`resources/<index>.<ext>`, origin-path scripts), so it renders from `file://` with no JavaScript. The default output directory is the archive's own directory; the folder is named after the archive.

`repack` converts an existing archive between layouts: it explodes the input in memory and rebuilds it, preserving the page, entry bytes and MIME types, and metadata. `--portable` writes the inline layout; omit it for the appended layout. The output keeps the input's base name and swaps the suffix.

An interrupt closes the capture tab and leaves completed archives in place. The native command re-raises SIGINT or SIGTERM after cleanup. The old Node command returned an ordinary exit code of 130 on Ctrl-C.

The native [Onefile command](../onefile/main.xsh) reads the same generated capture and loader scripts as the suite. Saving requires `shadowdriver-tab` on PATH. The driver limits the tab to the initial origin. If a page redirects to a different origin, supply the final URL directly. URLs with embedded credentials are refused. Each resource request checks redirects and limits the body to 5 MB. Only the origin observed by the driver can authorize local copies. This URL check cannot prevent DNS rebinding.

To test both layouts with a fresh browser profile, set `SHADOWDRIVER_CHROMIUM_BINARY` to the Chromium executable and run the native suite. The fixture uses a loopback server. The [TypeScript reader](../onefile-core/src/explode.ts) checks the saved page, image, module dependency and missing resource. The old command under `reference/` is only for tests.

The default output directory is `$DL_ROOT/onefile` (`~/.local/share/dl/onefile` when unset). `ONEFILE_OUT` sets the directory directly. `--out` takes precedence over both.

The default browser backend attaches to Helium at `http://127.0.0.1:9222`. `--cdp-url` or `ONEFILE_CDP_URL` attaches to another CDP endpoint. `--backend=bctl` launches or reuses a bctl appliance and obtains its CDP URL; `--session` selects the session (default `onefile`). `ONEFILE_BACKEND`, `ONEFILE_SESSION`, and `ONEFILE_BCTL` set the backend, session, and bctl executable. An explicit CDP URL takes precedence over launching bctl. Run `pnpm dl onefile --help` for the command reference.
