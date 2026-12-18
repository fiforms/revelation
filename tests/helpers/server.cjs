// Starts a REAL REVELation server on an ephemeral port, against throwaway directories, in this
// process. Two implementations behind one interface, so every tests/server/ suite runs against both:
//   plain  server/main.js (Node http + express) — what the app runs
//   vite   Vite's dev server with vite.plugins.js — kept until Vite is removed
// Chosen by REVELATION_TEST_SERVER (default: plain); `npm run tests` runs the server suites once per
// implementation. Both build the app with explicit options (server/config.js, server/app.js), so
// nothing here touches process.env or process.parentPort and any number of servers, in any mode,
// can run in one test process.
//
//   const srv = await startServer({ files: { 'demo/presentation.md': '# hi' } });
//   await fetch(`${srv.base}/presentations_${srv.key}/index.json`);
//   srv.send({ type: 'register-media-token', token, absolutePath, mimeType });   // as Electron would
//
// Options: files / pluginFiles / adminFiles (relative path -> content, written to the temp dirs),
// relay (public relay mode), gui (default true), key, standalone (serve the temp dir as a standalone
// presentations_<key> folder instead of a custom path), debounceMs (index rebuild debounce),
// ffmpegBin (path), quiet (default true: mute the server's console output while it runs), impl
// (override the environment's choice).
// Returns { impl, base, port, key, dirs: { presentations, userData, admin, plugins }, posted, send,
// parentPort, setFfmpegBin, lanUrl, subscribe, close }.
//   impl          'plain' or 'vite'; tests branch on it only for deliberately different behaviour
//   posted        messages the server sent to the "main process" (parentPort.postMessage)
//   send          deliver a message as the Electron main process would (parentPort 'message')
//   lanUrl        http://<non-loopback IPv4>:<port>, or null on a machine without one. Requests made
//                 through it arrive from a non-loopback address, so the loopback-only gates apply.
//                 (tests/unit/access-gates.test.cjs checks the gates without needing a LAN interface.)
//   subscribe(base?, { origin }?) connect to /server-events-socket as a page does, from `base`
//                 (default loopback; pass lanUrl to connect as a LAN viewer). Resolves to
//                 { received, next(event, predicate?, timeoutMs?), close() }: received is every
//                 { event, data } so far; next() waits for the first matching one not yet consumed.
// Nothing here launches Electron. close() releases everything the server started.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { io } = require('socket.io-client');

const REVELATION_ROOT = path.resolve(__dirname, '..', '..');
const KEY = 'testkey1';
const IMPLS = ['plain', 'vite'];
const DEFAULT_IMPL = process.env.REVELATION_TEST_SERVER || 'plain';
if (!IMPLS.includes(DEFAULT_IMPL)) throw new Error(`REVELATION_TEST_SERVER must be one of ${IMPLS.join(', ')}`);

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return null;
}

function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

// The plain server's pages need dist/vendor (gitignored, built by `npm run build:vendor`). Build it
// when missing. Test files run in parallel processes, so build into a private directory and rename
// it into place; whoever loses the race discards its copy.
let vendorReady = null;
function ensureVendor() {
  vendorReady ??= (async () => {
    const { buildVendor, OUT_DIR } = require('../../scripts/build-vendor.js');
    if (fs.existsSync(path.join(OUT_DIR, 'importmap.json'))) return;
    const tmp = `${OUT_DIR}.tmp-${process.pid}`;
    await buildVendor({ outDir: tmp, quiet: true });
    try {
      fs.renameSync(tmp, OUT_DIR);
    } catch {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  })();
  return vendorReady;
}

// --- server events ------------------------------------------------------------------------------

function subscribeServerEvents(base, { origin } = {}) {
  const socket = io(base, {
    path: '/server-events-socket',
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
    ...(origin ? { extraHeaders: { origin } } : {})
  });
  const received = [];
  let consumed = 0;
  const waiters = new Set();

  const deliver = () => {
    for (const waiter of [...waiters]) {
      for (let i = consumed; i < received.length; i += 1) {
        if (!waiter.match(received[i])) continue;
        consumed = i + 1;
        waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(received[i]);
        break;
      }
    }
  };

  socket.on('server-event', (msg) => {
    received.push({ event: msg?.event, data: msg?.data });
    deliver();
  });

  const sub = {
    received,
    next(event, predicate = () => true, timeoutMs = 8000) {
      return new Promise((resolve, reject) => {
        const waiter = { match: (m) => m.event === event && predicate(m.data), resolve };
        waiter.timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`no "${event}" event within ${timeoutMs} ms; received: ${JSON.stringify(received)}`));
        }, timeoutMs);
        waiters.add(waiter);
        deliver();
      });
    },
    close() { socket.close(); }
  };

  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(sub));
    socket.once('connect_error', (err) => { socket.close(); reject(new Error(`could not subscribe to server events at ${base}: ${err.message}`)); });
  });
}

// --- the two hosts ------------------------------------------------------------------------------

// vite.config.js minus its plugin: the real server settings (cors, aliases, warmup) apply, and the
// harness supplies a plugin instance configured from options instead of from the environment.
async function startVite(options) {
  const vite = await import('vite');
  const { createRevelationPlugin } = require('../../vite.plugins.js');
  const loaded = await vite.loadConfigFromFile(
    { command: 'serve', mode: 'development' }, path.join(REVELATION_ROOT, 'vite.config.js'), REVELATION_ROOT
  );
  const config = { ...loaded.config, plugins: [], configFile: false };
  const server = await vite.createServer({
    ...config,
    root: REVELATION_ROOT,
    plugins: [createRevelationPlugin(options)],
    logLevel: 'silent',
    server: { ...config.server, port: 0, host: '0.0.0.0', strictPort: false },
    optimizeDeps: { noDiscovery: true, include: [] }
  });
  await server.listen();
  return { port: server.httpServer.address().port, close: () => server.close() };
}

async function startPlain(options) {
  await ensureVendor();
  const { startRevelationServer } = require('../../server/main.js');
  const server = await startRevelationServer({ port: 0, host: '0.0.0.0', ...options });
  // Tests write files right after starting; a file added during chokidar's initial scan is never
  // reported, so wait for it (Vite's slower startup used to hide this).
  await server.watcherReady;
  return { port: server.port, close: () => server.close() };
}

async function startServer({
  files = {},
  adminFiles = null,
  pluginFiles = {},
  relay = false,
  gui = true,
  standalone = false,
  key = KEY,
  debounceMs = 100,
  ffmpegBin = null,
  quiet = true,
  impl = DEFAULT_IMPL
} = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'revelation-server-test-'));
  const dirs = {
    presentations: path.join(tmp, 'presentations'),
    userData: path.join(tmp, 'userData'),
    admin: path.join(tmp, 'admin'),
    plugins: path.join(tmp, 'plugins')
  };
  // Standalone mode finds its folder by the presentations_ prefix inside baseDir.
  const baseDir = path.join(tmp, 'base');
  if (standalone) dirs.presentations = path.join(baseDir, `presentations_${key}`);
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
  writeTree(dirs.presentations, files);
  writeTree(dirs.plugins, pluginFiles);
  if (adminFiles) writeTree(dirs.admin, adminFiles);

  // Stand-in for Electron's utility-process channel.
  const posted = [];
  const parentPort = Object.assign(new EventEmitter(), { postMessage: (message) => posted.push(message) });
  const send = (data) => parentPort.emit('message', { data });

  let currentFfmpeg = ffmpegBin;
  const options = {
    env: {}, // hermetic: nothing is read from process.env
    argv: [],
    parentPort,
    indexRebuildDebounceMs: debounceMs,
    ffmpegBin: () => currentFfmpeg,
    ...(relay
      ? { publicRelay: true }
      : standalone
        ? { baseDir, gui, userDataDir: dirs.userData, ...(adminFiles ? { adminDir: dirs.admin } : {}) }
        : {
            presentationsDir: dirs.presentations, key, pluginsDir: dirs.plugins, gui, userDataDir: dirs.userData,
            ...(adminFiles ? { adminDir: dirs.admin } : {})
          })
  };

  const realLog = console.log;
  const realWarn = console.warn;
  if (quiet) { console.log = () => {}; console.warn = () => {}; }

  let host;
  try {
    host = impl === 'vite' ? await startVite(options) : await startPlain(options);
  } catch (err) {
    if (quiet) { console.log = realLog; console.warn = realWarn; }
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  const { port } = host;
  const lan = lanAddress();
  const subscriptions = new Set();

  return {
    impl,
    base: `http://127.0.0.1:${port}`,
    port,
    key,
    dirs,
    posted,
    send,
    parentPort,
    setFfmpegBin(bin) { currentFfmpeg = bin; },
    lanUrl: lan ? `http://${lan}:${port}` : null,
    async subscribe(base = `http://127.0.0.1:${port}`, opts) {
      const sub = await subscribeServerEvents(base, opts);
      subscriptions.add(sub);
      return sub;
    },
    async close() {
      for (const sub of subscriptions) sub.close();
      await host.close();
      if (quiet) { console.log = realLog; console.warn = realWarn; }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };
}

module.exports = { startServer, ensureVendor, REVELATION_ROOT, KEY, IMPLS };
