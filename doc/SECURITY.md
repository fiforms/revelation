# Security Model

The trust tiers this software intends to enforce for the HTTP/WebSocket surface
created by [`../server/main.js`](../server/main.js) and the stack in [`../server/app.js`](../server/app.js) (with the other modules in [`../server/`](../server/)) and the Electron wrapper
that drives it: what each tier is allowed to do, and where the boundaries
actually live in code.

This document describes the model only. The audit findings that were measured
against it live elsewhere, keyed `F1`–`F9`:

- **Fixed** — see the Security section of the wrapper's
  [`CHANGELOG.md`](../../CHANGELOG.md).
- **Open, deferred or withdrawn** — see the wrapper's
  [`TODO.md`](../../TODO.md).

Related: [REVERSE_PROXY.md](REVERSE_PROXY.md) for proxying a normal instance,
and [`doc/dev/PUBLIC_RELAY.md`](../../doc/dev/PUBLIC_RELAY.md) for running a
socket-only relay.

Model last reviewed 2026-09-20.

---

## Threat model in one paragraph

The app runs on a presenter's own computer. **Anyone with local console access,
or with the app's secret `key`, is fully trusted** — they can read every
presentation, drive every screen, and trigger media conversion, file writes and
subprocess execution. That is the nature of the product and is not a
vulnerability. The boundaries worth defending are the two *outer* tiers: a LAN
neighbour who merely discovers the service, and an audience member who was given
a link to one presentation.

One deliberate exception qualifies that second boundary. When a collaboration
plugin is enabled, viewers holding a link are *meant* to be able to change the
shared slide space — navigate the deck, draw on the whiteboard, push a verse.
See [the collaboration carve-out](#open-collaboration-plugins--accepted-design); that carve-out is
part of the model, not a gap in it.

---

## Trust tiers

| Tier | Who | Should be able to | Must **not** be able to |
|---|---|---|---|
| **T0 — Operator** | Console user of the machine; anything reaching the app over loopback | Everything | — |
| **T1 — Key holder** | Anyone who knows `config.key` (it appears in every shared presentation URL) | Read presentations and media; render decks | Reach the control API, read app config, execute code in the Electron app |
| **T2 — Invited viewer** | Given one presentation or multiplex link | View that content; follow the presenter | Modify content, control other viewers' decks, enumerate the library |
| **T2c — Collaborating viewer** | An invited viewer, when a collaboration plugin is enabled | Everything T2 can, **plus** drive the shared slide space — see [the collaboration carve-out](#open-collaboration-plugins--accepted-design) | Execute code, read files, reach the control API, enumerate the library |
| **T3 — LAN prober** | Discovers `http://<host>:8000/` with no link and no key | Learn that a presenter app is running | Enumerate presentations, read files, obtain keys/PINs, trigger any operation |
| **T4 — Paired peer** | A follower instance paired over mDNS with the PIN | Receive slide-sync commands | Extract signing material or act as the app toward third parties |

---

## Secrets and what each one gates

| Secret | Entropy | Gates | Where it leaks to |
|---|---|---|---|
| `config.key` | 64 bits (`crypto`) | `/presentations_<key>/`, `/plugins_<key>/`, `/thumbs_<key>/`, API server on :8900 | **Every shared presentation link** (`/presentation.html?slug=…&key=…`) |
| `presentationPublishKey` | 64 bits (`crypto`) | `/publish/<key>.html` | The URL-publish screen link |
| `mdnsPairingPin` | 6 digits (`crypto`) | `/peer/pair` only (v2 protocol; `/peer/socket-info` and `/peer/challenge` require a follower signature instead) | Shown in the presenter info panel |
| `rsaPrivateKey` | RSA | WordPress publish auth only | Never served |
| `peerRsaPrivateKey` | RSA | Peer pairing and peer socket auth | Never served |
| Reveal-remote `remoteId` | UUIDv4 | Remote-control channel for one deck | Presenter's remote QR code |
| Reveal-remote `multiplexId` | UUIDv4 | Follower/multiplex channel | Every follower link |
| `presenterLiveRoomId` | 128 bits (`crypto`, per server session) | The `bibletext-live` live-verse room | Every deck, via `reveal-remote.js` |
| `/media-share/<token>` | 192 bits (`crypto`) | One registered media file | Deck HTML |

> **The key is global, not per-presentation.** Handing someone a link to one
> presentation hands them T1 for the entire library. The only thing standing
> between a T2 viewer and the rest of the library is that `index.json` is
> loopback-only, so they cannot *enumerate* slugs — they can still fetch any
> slug they can guess or that was ever mentioned to them. Treat "share a link"
> as "share the library, unlisted".

---

## Enforcement mechanisms in use

- **Loopback check** — `isLoopbackRequest(req)` in
  [`../server/network.js`](../server/network.js): the socket address is
  `127.0.0.1`/`::1` **and** the `Host` header is `localhost`, `127.0.0.1` or
  `[::1]`. The Host half stops DNS rebinding (a web page that points its own
  hostname at 127.0.0.1 arrives from loopback with that name in `Host`), which
  matters because the server accepts any `Host` (LAN and reverse-proxy access are intended). Used for
  `/admin`, `/peer/status` and `*/index.json`. Commands to
  followers are not sent over HTTP at all: the main process hands them to the
  server process over `parentPort`, so no web page can reach that path.
- **No opaque origins, no CORS** — the HTTP routes send no CORS headers, and the sandbox-origin gate answers `Origin: null` with 403
  from every address (except `/peer/*`). A sandboxed iframe on any web page the
  presenter opens arrives from loopback with `Origin: null`; nothing in the app
  sends it (the builder preview iframe has `allow-same-origin`).
- **Secret in the URL path** — `/presentations_<key>/`, `/plugins_<key>/`,
  `/thumbs_<key>/`, `/publish/<publishKey>.html`, `/media-share/<token>`.
  Not enumerable: `serve-static` does not emit directory listings and
  `index: false` is set on the presentations mount.
- **PIN + lockout** — `enforcePairingPin()` in [`../server/peer-server.js`](../server/peer-server.js):
  fail-closed, 3 failures per remote address, 60 s block, `timingSafeEqual`
  comparison. Guards enrollment (`/peer/pair`) only.
- **Follower key signatures** — after enrollment the master stores each
  follower's peer public key (`peer-followers.json`). `/peer/socket-info` and
  `/peer/challenge` need a follower signature over a master-issued, single-use,
  HMAC-authenticated nonce. The PIN is never sent again, and followers are
  revoked one at a time from Settings.
- **RSA challenge/response** — the `/peer-commands` Socket.IO server requires
  a server-signed `token:expiresAt:socketPath` bearer payload, using the
  dedicated peer keypair and a domain-separated signature. Tokens are
  server-issued and bound to the follower they were issued to.
- **Feature flag** — the whole `/peer/*` tree 403s unless
  `config.mdnsPublish === true`.
- **Bind address** — in `localhost` mode the server is started without `--host`, so
  nothing but loopback can connect at all. The API server on :8900 is always
  bound to `127.0.0.1`, and its port defaults clear of the range the local server scans for a free port.
- **CSP** — `presentation.html` ships
  `script-src 'self'; object-src 'none'; base-uri 'self'`, which is what keeps
  injected markup from becoming code execution (see F3 in CHANGELOG.md).
- **`pip.html` (picture-in-picture shell)** — reachable without a key (T3) and opened by the
  wrapper in a window that has the presentation preload, so it is treated as a trust boundary.
  Its `?src=` must be an absolute `http:`/`https:` URL (`js/pip-core.js`; `javascript:`,
  `data:`, `blob:`, `file:` and relative values are refused), its `?color=` must be a valid
  CSS colour, and it acts on a `postMessage` only if the sender is the embedded frame or the
  page itself *and* the origin is the page's own, so an external page shown in the frame
  cannot make the presenter push a URL to paired peers or close the window. The page has no
  inline script and a meta CSP (`default-src 'none'; script-src 'self'; frame-src http: https:;
  …`) as a backstop. Tests: `tests/unit/pip-core.test.cjs`, `pip-page.test.cjs`,
  `tests/server/pip.test.cjs`.

---

## Endpoint map

"Custom-path mode" is the wrapper's normal GUI mode: the wrapper sets `PRESENTATIONS_DIR_OVERRIDE` and `PLUGINS_DIR_OVERRIDE`, and the server then mounts the keyed `/presentations_<key>/`, `/plugins_<key>/`, `/thumbs_<key>/` and `/admin` routes. A standalone server without those overrides does not mount them.

| Path | Reachable by | Gate |
|---|---|---|
| `/`, `/presentations.html`, `/presentation.html`, `/handout.html`, `/media-library.html` | T3 | none — the pages listed in `server/pages.js`. Nothing else in the project root is served: no `node_modules`, `server/`, `scripts/`, `package.json` or other source; any other path is a plain-text 404 (no HTML fallback) |
| `/js/**`, `/vendor/**` | T3 | none (the browser modules and the vendor bundle built from npm packages; no secrets) |
| `/css/**`, `/oldcss/<ver>/**` | T3 | none (compiled themes from `dist/css` or `css/`, and `assets/`; no secrets) |
| `/reveal-remote.js` | T3 | none — generated by the wrapper: the socket server URLs and `presenterLiveRoomId` (see the secrets table) |
| `/pip.html`, `/js/pip*.js` | T3 | none, but the page validates its own input and ships a CSP (see "Enforcement mechanisms"); not served by the public relay |
| `/presentations_<key>/**` | T1 | key in path |
| `/plugins_<key>/**` | T1 | custom-path mode only; key in path — **serves server-side plugin source** (F7, open) |
| `/thumbs_<key>/**` | T1 | custom-path mode only; key in path — **spawns ffmpeg**: image/video files inside the presentations dir only, 2 at a time, 200 queued, 30 s limit |
| `**/index.json` | T0 | loopback, compared after percent-decoding and with Windows name aliases (`index.json.`, `::$DATA`) folded in; also covers `_media/index.json`, so followers cannot read the media index and lose the high-quality variant lookup |
| `/admin/**` | T0 | loopback; custom-path mode only |
| `/peer/status` | T0 | loopback + `mdnsPublish` |
| `/peer/public-key` | T3 | `mdnsPublish` only — public by design, same data mDNS broadcasts |
| `/peer/auth-nonce` | T3 | `mdnsPublish` only — stateless HMAC nonce, no data |
| `/peer/pair` | T3→T4 | `mdnsPublish` + PIN (fail-closed, 3-strike lockout) |
| `/peer/socket-info`, `/peer/challenge` | T4 | `mdnsPublish` + enrolled follower key signature over a single-use nonce |
| `/publish/<publishKey>.html` | T2 | 64-bit key in filename |
| `/media-share/<token>` | T2 | 192-bit token |
| `/_remote/ui/**` | T3 | none (static UI only) |
| `/socket.io` (Reveal Remote) | T3 | none; per-channel UUID | 
| `/peer-commands` | T4 | RSA bearer, token bound to an enrolled follower |
| `/presenter-plugins-socket` | T2c | room id only — **open by design**, see [the collaboration carve-out](#open-collaboration-plugins--accepted-design) |
| `/server-events-socket` | T3, same origin only | `Origin` must match `Host` (a missing `Origin` is allowed); receive-only: the server pushes the file watcher's reload notices (`reload-presentations` {slug, mdFile}, `presentations-index-updated`, `reload-media` {filePath}) and ignores anything a client sends (`server/server-events.js`) |
| `http://127.0.0.1:8900/api/**` | T0 + key | loopback bind + `key` |

---

## Open-collaboration plugins — accepted design

Five plugins use the `/presenter-plugins-socket` Socket.IO server (its own `path`), and all five treat
a shared room as **a collaborative space in which every participant is a peer**:

| Plugin | What a participant may do | Room id |
|---|---|---|
| `slidecontrol` | Navigate the deck for everyone: next/prev, jump to slide, blank, overview | `remoteMultiplexId` |
| `markerboard` | Draw on, clear, and restore the shared whiteboard | `remoteMultiplexId` |
| `bibletext-live` | Push the live verse shown on every magic slide | `presenterLiveRoomId` (per server session) |
| `captions` | Push live caption text | `remoteMultiplexId` |
| `videostream` | Drive shared video playback | `remoteMultiplexId` |

---

**This is intended behaviour, not a defect.** That server has no
authentication and no publish/subscribe split: holding the room id is the
permission. A room id is not a capability the app tries to protect — it is in
the multiplex link handed to every viewer.

Accordingly, **T2c is the operative tier whenever any of these plugins is
enabled**: sharing a presentation link is equivalent to granting collaborator
rights in that slide space. The T2 restrictions above ("must not modify
content, control other viewers' decks") describe the app only when none of
these plugins is enabled.

---

These five declare `"collaboration": true` in their `plugin-manifest.json`,
alongside a `collaboration_detail` string naming the specific abilities a
viewer gains. Settings badges them, shows the detail when the plugin is
expanded, and displays a standing banner listing whichever are enabled — so the
operational rule below is visible at the moment of choosing, not only here. A
new plugin that accepts `presenter-plugin:event` from other participants must
set the same flag; see [`doc/dev/PLUGINS.md`](../../doc/dev/PLUGINS.md).

---

### Running a public relay

The Socket.IO servers can be hosted on a public server so that participants
off the LAN can join — this is what `revealremote.fiforms.org` is. That
deployment is the one place where the reverse-proxy weakness in the loopback gates above genuinely
bites: behind a same-machine proxy every forwarded request presents
`127.0.0.1`, so every `isLoopbackAddress()` gate passes for the entire
internet.

---

**Public relay mode** exists for exactly this. Start the server with
`REVELATION_PUBLIC_SERVER=1` (or `--public-server`, or `npm run relay`) and it
serves only:

| Path | What |
|---|---|
| `/socket.io` | Reveal Remote broker |
| `/presenter-plugins-socket` | Presenter-plugins channel |
| `/_remote/ui/**` | The static remote-control UI (self-contained) |
| `/` | A one-line liveness string, no host details |

---

Everything else returns a flat `404`. The mode does not gate the local-machine
features — it **never registers them**: no presentations, plugins, thumbnails
(so no `ffmpeg`), media tokens, `/publish`, `/admin`, `/peer/*`, `index.json`,
file watching, or the app's pages and scripts. `peerServer.attachSocketServer()` and the `/peer/*` middleware are
not mounted either, since peer pairing authenticates against a `config.json` a
relay has no business holding. The presentations directory is never resolved,
so a relay needs no presentation data on disk at all.

Because nothing loopback-gated is mounted, the proxy question does not arise:
there is nothing behind the gate to reach. Do not run a relay in the app's
normal mode and try to firewall the extra routes — use this mode.

Verified against a live server with 36 probes covering the allowed paths,
the app's pages, source files and dev-server paths, traversal escapes, every
local-machine route, and the three Socket.IO servers. (The probes date from when
the app ran on Vite; `tests/server/relay.test.cjs` now pins the same surface.)

---

### Operational rule

> **If any collaboration plugin is enabled, share presentation and multiplex
> links only with a small group of trusted people.** There is no per-viewer
> permission, no read-only mode, and no way to eject a participant. Anyone who
> obtains the link — or forwards it onward — can drive the shared space for
> everyone in it.

---

Two consequences worth stating plainly, because they are easy to under-estimate:

- **Revocation means invalidating the room id.** Un-sharing a link does
  nothing on its own. Restart the app to mint a new `presenterLiveRoomId` for
  `bibletext-live`, or start a new multiplex session for the other four. (Before
  the F3 fix this meant rotating `config.key`, which also broke every shared
  link and every published URL.)
- **The room is LAN-bound by default, but need not be.** Traffic stays on this
  machine's local server unless *Route Live Features Through the Public Server*
  is enabled in Settings, which moves it to a public internet relay — at which
  point a participant no longer has to be on your network, only to hold the
  room id.

---

### What the carve-out does *not* cover

Accepting open collaboration means accepting that participants can change what
the room displays. It does not extend to letting them escape the room:

- **No code execution.** A participant may set slide *content*, not run script
  in another viewer's page. The `bibletext-live` allowlist sanitizer (F3) and the
  `presentation.html` CSP both enforce this and remain load-bearing.
- **No access to anything outside the shared space.** The library, local files,
  app config and the control API stay off-limits — those are T0/T1 boundaries
  and are unaffected by this carve-out.
- **No leaking the access key.** Room ids must never be derived from
  `config.key`. `bibletext-live` (formerly part of `bibletext`) once named its room `live-<config.key>`, which put
  the install's master secret into the socket server's room table — fixed in
  F3; rooms now use a per-session `presenterLiveRoomId`, and the other four
  plugins use the `remoteMultiplexId`. A room id is shared with everyone in the
  room and with whoever operates the socket server, so it must gate nothing but
  the room.

---

### Deferred: publish/subscribe permission split

A future design could separate *publish* from *subscribe* on this server —
a presenter-held token permitting broadcast, with viewers subscribed read-only
and navigation intent relayed through the presenter. **Not planned.** There is
no concrete use case today for a viewer who should see the shared space but not
participate in it, and the open model is what makes the collaborative
whiteboard and audience-driven navigation work at all. Revisit only if a
deployment appears that needs mixed-permission rooms — for example a public
broadcast where the audience should watch but not draw.

---

## Reporting a vulnerability

Please report security issues privately to the maintainers rather than opening a
public issue.
