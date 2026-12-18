# REVELation Tests

`npm run tests` runs everything below. It needs Node 22.7+ (ES modules are imported directly) and never opens a browser or Electron.

```
npm run tests            # fixtures, then unit and server tests
npm run tests:fixtures   # compiler fixtures only (fast)
npm run tests:generate   # regenerate fixture references from the current compiler
```

## 1. Compiler fixtures (`run-tests.cjs`, `fixtures/`)

Each `fixtures/<name>/presentation.md` stores generated reference output in `reference/reveal.md` (the simplified markdown
passed to Reveal.js) and `reference/handout.html`. The runner `import()`s the real modules in `js/compiler/` and
`plugins/credit_ccli/`, so new exports, imports and modules need no change to the test code. If a comparison fails, actual
output is written to `tests/_actual/<name>/`.

## 2. The server

The back end is one middleware stack, `server/app.js` (`createRevelationApp(options)`), composed from factories in
`server/` (see the header of each file). Two hosts mount it: `server/main.js`, the plain Node server the app runs, and
`vite.plugins.js`, the Vite dev-server plugin kept until Vite is removed. Options replace the environment variables
(`server/config.js` lists both); each instance keeps its own state and releases its file watcher, sockets and
parent-port listener when the server closes. That is what the tests build on.

### Unit tests (`unit/*.test.cjs`): each `server/` module on its own, no server

| File | Module | Covers |
|------|--------|--------|
| `frontmatter.test.cjs` | `js/frontmatter.js`, `js/imports-loader.js` | browser-side front-matter split/parse (CRLF, malformed flagged, `---` inside values), the compiler's malformed-YAML placeholder, and the `imports:` merge with a fake `fetch` |
| `config.test.cjs` | `config.js` | mode selection, option/env precedence, GUI index paths, lazy `ffmpegBin`, no `process.env` access |
| `pip-core.test.cjs` | `js/pip-core.js` | which URL `pip.html` may embed (absolute http/https only, obfuscated `javascript:` refused), colour validation, and which `postMessage` events are acted on (sender and origin checks, peer-URL validation) |
| `pip-page.test.cjs` | `js/pip.js` | the page script run against a fake DOM: what reaches the iframe, which messages reach `electronAPI`, the fallbacks |
| `network.test.cjs` | `network.js` | the loopback decision: which addresses count, mapped IPv6, missing values |
| `peer-protocol.test.cjs` | `peer-protocol.js` | **known-answer vectors** for every wire string (hashes computed independently), domain separation, non-throwing verify; the module may require only `crypto` |
| `access-gates.test.cjs` | `access-gates.js` | loopback gates driven with **fake remote addresses** (IPv4, IPv6, mapped, missing), so no LAN interface is needed |
| `presentation-index.test.cjs` | `presentation-index.js` | index entries and every exclusion rule, README deck refresh, media index, GUI index route |
| `presentation-watcher.test.cjs` | `presentation-watcher.js` | debounce, batching, unchanged-content filter, folder removal, `close()` (fake chokidar, recording `send`) |
| `media-share.test.cjs` | `media-share.js` | token rules, parent messages, Range handling, per-instance registries |
| `thumbnails.test.cjs` | `thumbnails.js` | concurrency cap, de-duplication, failure recovery, `/thumbs` route, legacy `.webp` fallback (fake ffmpeg) |
| `pages.test.cjs` | `pages.js` | the page transform: speaker-view hash, import map placed before the first script, its hash added to `script-src` (or a `script-src` built from `default-src`); which pages get a map |
| `brokers.test.cjs` | both socket brokers | sanitizers, isolation between instances, shutdown semantics |
| `theme-fonts.test.cjs` | `css/source/*.scss`, `scripts/prepare-reveal-themes.js` | offline fonts: compiles every theme as `build:theme` does and fails on any remote URL (Google Fonts or other CDN) or any local font/image file that does not exist; the prepare script leaves `node_modules` untouched |

### Server tests (`server/*.test.cjs`): real servers over HTTP and Socket.IO, once per implementation

`helpers/server.cjs` starts a server on an ephemeral port with throwaway directories, built from explicit options (no
`process.env`, no `process.parentPort`). `REVELATION_TEST_SERVER` picks the implementation: `plain` (default,
`server/main.js`) or `vite` (`vite.plugins.js` inside Vite, with the settings from `vite.config.js`); `npm run tests` runs
every server suite once with each. It returns `{ impl, base, dirs, send, posted, parentPort, setFfmpegBin, lanUrl,
subscribe, close }`: `send()` delivers a message as the Electron main process would, and `subscribe(base?, { origin }?)`
connects to `/server-events-socket` as a page does. Tests branch on `impl` only for deliberately different behaviour. The
plain server needs `dist/vendor/`; the helper builds it when missing.

| File | Covers |
|------|--------|
| `custom-gui.test.cjs` | the wrapper's configuration end to end: index generation and cache, loopback gates from a real non-loopback address, `Origin: null`, URL rewrites, CSP hash, `/media-share`, `/thumbs`, `/publish`, `/admin`, watcher-driven reindexing |
| `serving-contract.test.cjs` | what the host provides beyond the stack and the pages rely on: every page is HTML and every inline script it carries (the import map) is allowed by its CSP; the whole script/module/stylesheet graph of each page resolves (bare specifiers only through an import map) with the right types; run-time assets (translations, themes, `/oldcss`); presentation-file types, `Cache-Control`, ETag/Last-Modified 304s, Range and HEAD; reload events (`reload-presentations`, `presentations-index-updated`, `reload-media`) from loopback and the LAN; loopback gates under `?raw`/`?import`/...; no path escapes the served trees. The last section pins the Vite-only surface (project root, `node_modules`, `/@vite/client`, the 200 HTML fallback for missing files) and expects 404 from the plain server. `/css/` checks need `npm run build:theme` and are skipped with a diagnostic otherwise |
| `server-events-client.test.cjs` | `js/server-events.js` (the pages' live-reload helper) run in Node against a real server: delivery to the right subscribers, a failing handler does not stop the others, unsubscribe, and inert in offline and hosted exports |
| `pip.test.cjs` | `pip.html` as served: strict CSP, no inline script, modules served; (also listed in the relay 404 surface) |
| `relay.test.cjs` | public relay mode: deny-by-default 404 surface, no peer endpoints, remote UI, both sockets |
| `sockets.test.cjs` | Reveal Remote broker and presenter-plugin rooms through the full server |
| `modes.test.cjs` | a relay, a custom-path and a standalone server in one process; isolation; `close()` releases everything |
| `peer.test.cjs` | `server/peer-server.js` on a plain `http.Server`: pairing, PIN lockout, nonces, signatures, socket grants |

Notes:

- Servers are independent, so a file may start several (any mode). Standalone mode runs against a temp folder
  (`baseDir`), never the checked-out `presentations_*`.
- Requests through the machine's LAN address arrive from a non-loopback address; those assertions skip on a machine with no
  LAN interface. `unit/access-gates.test.cjs` covers the same gates without needing one.
- Keep test output quiet: `node --test` children report over stdout, and a stray line from the code under test can corrupt
  that stream. The harness mutes the server's console output; unit tests that load server modules do the same.

## What is still inline in `server/app.js`

`buildRouter()` mounts the static trees (`/css`, `/publish`, the presentations and plugins folders, `/admin`, the remote
UI), the slug/handout URL rewrite and `/reveal-remote.js` directly, and `server/main.js` the pages, `/js`, `/vendor` and
`assets/`. They are thin wrappers over `serve-static` or a few lines of string handling and are covered by
`server/custom-gui.test.cjs` and `server/serving-contract.test.cjs`. Extract them only if they grow logic of their own.
