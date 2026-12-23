# defuddle-wasm

These files are the `defuddle-wasm` crate of https://github.com/joshuarli/defuddle-rs at commit `d13d3e40f1598fc880f09a31e1a7d821dcd9a0d4`, built with its `wasm-release` profile, bound with `wasm-bindgen --target web`, and optimized with `wasm-opt -Oz --strip-debug --enable-bulk-memory --enable-nontrapping-float-to-int`. They are unmodified.

To update them, run `node scripts/build-defuddle-wasm.mjs` in https://github.com/joshuarli/tansu, copy `extension-loupe/.generated/defuddle-wasm/` here, and change the commit above.
