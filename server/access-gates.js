// server/access-gates.js — the loopback-only gates in front of local-machine routes.
// Each factory returns a Connect middleware. "Loopback" is `isLoopbackRequest` from network.js:
// the socket is 127.0.0.1 / ::1 AND the Host header is localhost / 127.0.0.1 / [::1], so a
// DNS-rebinding page (loopback socket, attacker's name in Host) is refused. NOTE: behind a same-machine reverse proxy every forwarded request
// presents 127.0.0.1, so these gates pass for the whole internet; public relay mode exists for that
// deployment and removes every route these gates protect (see server/public-relay.js).
//   createSandboxOriginGate()  `Origin: null` is refused from everywhere, except /peer/*. Nothing in the
//                              app sends it (the builder preview iframe has had allow-same-origin
//                              since 0f9e884), and any website can: a sandboxed iframe on a page the
//                              presenter opens arrives from loopback with an opaque origin. Vite's CORS
//                              is off (vite.config.js), so this is a backstop, not the only guard.
//   createIndexJsonGate()      any path ending /index.json (presentations + _media) is loopback only.
//                              Compared AFTER percent-decoding (serve-static decodes before it opens
//                              the file, so `index%2Ejson` would otherwise slip past), with `\` as a
//                              separator, and with the names Windows treats as the same file
//                              (`index.json.`, `index.json `, `index.json::$DATA`) folded in.
//   createAdminGate()          /admin (the wrapper's http_admin pages) is loopback only.
//   createOpenInEditorBlock()  404s Vite's built-in /__open-in-editor for everyone. Vite mounts it
//                              after plugin middlewares with no auth; it spawns an editor process (and
//                              on Windows a synchronous PowerShell probe) for any existing file, and a
//                              plain <img> GET from any web page reaches it. Must be mounted first.
// Mounted by vite.plugins.js in the order documented in its header.
const { isLoopbackRequest, normalizeRemoteAddress } = require('./network');

function createSandboxOriginGate() {
  return (req, res, next) => {
    const origin = String(req.headers?.origin || '').trim().toLowerCase();
    if (origin === 'null' && !String(req.url || '').startsWith('/peer/')) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('403 Forbidden: opaque (sandboxed) origins are not served');
      return;
    }
    next();
  };
}

// The request pathname as the static handlers will see it: percent-decoded and lower-cased.
// Falls back to the raw pathname when it does not decode (the static handlers answer 400 to those).
// Returns '' for an unparseable URL.
function decodedPathname(url) {
  let pathname = '';
  try {
    pathname = new URL(url || '', 'http://localhost').pathname;
  } catch (_) {
    return '';
  }
  try {
    pathname = decodeURIComponent(pathname);
  } catch (_) { /* malformed escape — keep the raw form */ }
  return pathname.toLowerCase();
}

// True when the last path segment names index.json, as any of our platforms would open it.
function isIndexJsonPath(pathname) {
  const segments = pathname.split(/[\\/]+/).filter(Boolean);
  const last = (segments[segments.length - 1] || '')
    .replace(/:.*$/, '')        // NTFS alternate data stream: index.json::$DATA
    .replace(/[. ]+$/, '');     // Windows drops trailing dots and spaces
  return last === 'index.json';
}

function createIndexJsonGate() {
  return (req, res, next) => {
    if (isIndexJsonPath(decodedPathname(req.url))) {
      const isLocalhost = isLoopbackRequest(req);

      if (!isLocalhost) {
        const clientIp = normalizeRemoteAddress(req.socket?.remoteAddress);
        console.log(`Attempted access from ${clientIp} blocked.`);
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('403 Forbidden: index.json access denied (localhost only)');
        return;
      }
    }

    next();
  };
}

function createAdminGate() {
  return (req, res, next) => {
    if (!isLoopbackRequest(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('403 Forbidden: admin access is localhost only');
      return;
    }
    next();
  };
}

const OPEN_IN_EDITOR_PATH = '/__open-in-editor';

function createOpenInEditorBlock() {
  return (req, res, next) => {
    // Connect matches mount paths case-insensitively; decoding as well costs nothing.
    if (!decodedPathname(req.url).startsWith(OPEN_IN_EDITOR_PATH)) return next();
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('404 Not Found');
  };
}

module.exports = {
  createSandboxOriginGate, createIndexJsonGate, createAdminGate, createOpenInEditorBlock,
  isIndexJsonPath, decodedPathname
};
