#!/usr/bin/env node
// =============================================================================
// server/main.js — the REVELation server without Vite: Node http/https + express hosting the stack
// from server/app.js, plus the app's own static files. Replaces `vite` at run time (TODO.md in the
// wrapper, "Replace the Vite dev server at runtime").
//
// CLI (the wrapper forks this as an Electron utility process, as it did vite/bin/vite.js):
//   node server/main.js [--port 8000] [--host [address]] [--public-server]
//     --host alone listens on every interface (network mode); without it, on localhost only.
//     HTTPS when VITE_HTTPS_CERT and VITE_HTTPS_KEY are both set (same names as under Vite).
//     Everything else comes from the environment variables listed in server/config.js.
//   The port is strict: if it is taken the process exits non-zero (the wrapper picks a free port
//   first; silently moving to another port, as Vite did, would leave the wrapper on the wrong one).
//
// API (tests):
//   startRevelationServer({ port = 8000, host = 'localhost', https = null, ...appOptions })
//     -> Promise<{ app, httpServer, port, watcherReady, close() }>   https: { cert, key } (contents)
//     Resolves once listening; watcherReady resolves when the file watcher's initial scan is done.
//
// WHAT IS SERVED, after server/app.js's stack (which answers every dynamic and per-user route):
//   the pages in server/pages.js PAGES, transformed (speaker-view hash, import map)
//   /js/**        the browser modules (js/), unbundled
//   /vendor/**    dist/vendor/: the npm packages the pages import, built by `npm run build:vendor`
//   /**           assets/ (what Vite called publicDir: /oldcss/<version>/...)
//   anything else 404. Not the project root, node_modules, server/, scripts/ or any source file.
// Public relay mode serves only server/public-relay.js's router.
// =============================================================================
'use strict';
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const express = require('express');
const serveStatic = require('serve-static');
const { createRevelationApp } = require('./app.js');
const { transformPage, loadImportMap, PAGES } = require('./pages.js');

const ROOT = path.resolve(__dirname, '..');
const VENDOR_DIR = path.join(ROOT, 'dist', 'vendor');

function createExpressApp(rt) {
  const app = express();
  app.disable('x-powered-by');
  app.set('env', 'production'); // error pages without stack traces
  app.set('etag', 'weak');
  app.use(rt.router);
  if (rt.config.isPublicServerMode) {
    app.use(notFound); // the relay router answers everything itself; these are backstops
    app.use(onError);
    return app;
  }

  // Pages. The import map is re-read per request (it is tiny), so `npm run build:vendor` needs no restart.
  app.get(Object.keys(PAGES), (req, res, next) => {
    const page = PAGES[req.path]; // routing is not strict: `/pip.html/` matches the route but no page
    if (!page) return next();
    fs.readFile(path.join(ROOT, page.file), 'utf8', (err, html) => {
      if (err) return next();
      const importMap = page.importMap ? loadImportMap(path.join(VENDOR_DIR, 'importmap.json')) : null;
      res.type('html');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(transformPage(html, { importMap }));
    });
  });
  app.use('/js', serveStatic(path.join(ROOT, 'js'), { index: false }));
  app.use('/vendor', serveStatic(VENDOR_DIR, { index: false }));
  app.use(serveStatic(path.join(ROOT, 'assets'), { index: false }));
  app.use(notFound);
  app.use(onError);
  return app;
}

function notFound(req, res) {
  res.status(404).type('text/plain').send('404 Not Found');
}

// Client errors (a bad Range is a 416 from serve-static, a malformed path a 400) are answered with
// their status and not logged; only real failures (5xx) reach the log, which the wrapper shows.
// eslint-disable-next-line no-unused-vars
function onError(err, req, res, next) {
  const status = Number(err.status || err.statusCode) || 500;
  if (status >= 500) console.error(`❌ ${req.method} ${req.originalUrl}:`, err.stack || err);
  if (res.headersSent) return res.destroy();
  res.status(status).type('text/plain').send(status >= 500 ? 'Internal Server Error' : String(err.message || status));
}

function startRevelationServer({ port = 8000, host = 'localhost', https: tls = null, ...appOptions } = {}) {
  const rt = createRevelationApp(appOptions);
  const handler = createExpressApp(rt);
  const httpServer = tls ? https.createServer(tls, handler) : http.createServer(handler);

  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => {
      httpServer.off('error', reject);
      const watcherReady = rt.start(httpServer);
      let closed = null;
      resolve({
        app: rt,
        httpServer,
        port: httpServer.address().port,
        watcherReady,
        close() {
          closed ??= (async () => {
            await rt.close();
            await new Promise((done) => {
              httpServer.close(() => done());
              httpServer.closeAllConnections?.();
            });
          })();
          return closed;
        }
      });
    });
  });
}

function parseArgs(argv) {
  const args = { port: 8000, host: 'localhost' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port') args.port = Number(argv[++i]);
    else if (arg.startsWith('--port=')) args.port = Number(arg.slice(7));
    else if (arg === '--host') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { args.host = next; i += 1; } else args.host = '0.0.0.0';
    } else if (arg.startsWith('--host=')) args.host = arg.slice(7) || '0.0.0.0';
  }
  if (!Number.isInteger(args.port) || args.port < 0 || args.port > 65535) {
    throw new Error(`Invalid --port: ${args.port}`);
  }
  return args;
}

async function main() {
  const { port, host } = parseArgs(process.argv.slice(2));
  const certFile = process.env.VITE_HTTPS_CERT;
  const keyFile = process.env.VITE_HTTPS_KEY;
  const tls = certFile && keyFile ? { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) } : null;

  const server = await startRevelationServer({ port, host, https: tls });
  const url = server.app.startupUrl(server.port, { https: !!tls, network: host !== 'localhost' && host !== '127.0.0.1' });
  console.log(`REVELation server listening on ${tls ? 'https' : 'http'}://${host}:${server.port}`);
  if (url) console.log(`\n🌐 Open your presentations at:\n   \x1b[36m${url}\x1b[0m\n`);

  const shutdown = () => { server.close().finally(() => process.exit(0)); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

module.exports = { startRevelationServer, parseArgs };

if (require.main === module) {
  main().catch((err) => {
    console.error(`❌ ${err.code === 'EADDRINUSE' ? `Port in use: ${err.message}` : err.stack || err.message}`);
    process.exit(1);
  });
}
