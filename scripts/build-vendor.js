#!/usr/bin/env node
// scripts/build-vendor.js — `npm run build:vendor`: bundles the npm packages the pages import by bare
// specifier into browser ESM files in dist/vendor/, and writes dist/vendor/importmap.json mapping each
// specifier to its file. server/pages.js puts that map into every page it serves, so `import Reveal
// from 'reveal.js'` resolves in the browser without a dev server rewriting it.
//
// Bare specifiers are kept in js/ (not rewritten to /vendor/ paths) because js/compiler/ also runs in
// Node: lib/exportPresentation.js and the tests import it, and there `js-yaml` must be the package.
//
// One esbuild run with code splitting, so code two packages share (none today, but e.g. a future
// plugin using socket.io-client) is one chunk rather than two copies. Add an entry here when a page
// starts importing a new package; tests/server/serving-contract.test.cjs fails on any bare specifier
// the map does not cover.
'use strict';
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const SOCKET_IO_CLIENT_ESM = path.join(ROOT, 'node_modules/socket.io-client/dist/socket.io.esm.min.js');
const OUT_DIR = path.join(ROOT, 'dist', 'vendor');
const WEB_PATH = '/vendor';

// bare specifier -> output file name (without .js)
const ENTRIES = {
  'reveal.js': 'reveal',
  'reveal.js/plugin/markdown': 'reveal-plugin-markdown',
  'reveal.js/plugin/notes': 'reveal-plugin-notes',
  'reveal.js/plugin/zoom': 'reveal-plugin-zoom',
  'reveal.js/plugin/search': 'reveal-plugin-search',
  'reveal.js-remote/plugin/remote.js': 'reveal-remote-plugin',
  'reveal.js-remote/plugin/remotezoomsync.js': 'reveal-remote-zoomsync',
  'socket.io-client': 'socket.io-client',
  'js-yaml': 'js-yaml',
  marked: 'marked'
};

async function buildVendor({ outDir = OUT_DIR, quiet = false } = {}) {
  fs.rmSync(outDir, { recursive: true, force: true });
  await esbuild.build({
    absWorkingDir: ROOT,
    // esbuild resolves package specifiers as entry points, with the browser conditions (ESM builds).
    entryPoints: Object.entries(ENTRIES).map(([specifier, out]) => ({ in: specifier, out })),
    outdir: outDir,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2020',
    // Unminified: these run on the presenter's machine, and readable stack traces are worth more there
    // than the bytes.
    minify: false,
    chunkNames: 'chunks/[name]-[hash]',
    // socket.io-client's own prebuilt browser ESM (as vite.config.js aliased it): smaller than
    // bundling its sources, and the same file in the vendor modules and the offline bundle.
    alias: { 'socket.io-client': SOCKET_IO_CLIENT_ESM },
    logLevel: quiet ? 'error' : 'warning'
  });
  const importMap = {
    imports: Object.fromEntries(Object.entries(ENTRIES).map(([specifier, out]) => [specifier, `${WEB_PATH}/${out}.js`]))
  };
  fs.writeFileSync(path.join(outDir, 'importmap.json'), `${JSON.stringify(importMap, null, 2)}\n`);
  if (!quiet) console.log(`✅ ${Object.keys(ENTRIES).length} vendor modules -> ${path.relative(ROOT, outDir)}/`);
  return importMap;
}

module.exports = { buildVendor, ENTRIES, OUT_DIR, WEB_PATH };

if (require.main === module) {
  buildVendor().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
