# X thread archive

Open a post on [x.com](https://x.com) and choose **Download thread** in the extension popup. The save uses the same Onefile polyglot format as **Save page**: a universal self-extracting `Title (timestamp).u.zip.html` with the thread in readable HTML, bundled images, and the Markdown source in `script#x-thread-markdown`.

Sign in to X in the same browser. If the page payload is incomplete, reload the post once so the extension can capture a fresh `TweetDetail` GraphQL request.

The terminal X archive tools still own large bookmark and profile exports; this path only archives the thread for the active status tab.