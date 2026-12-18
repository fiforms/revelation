#!/usr/bin/env node
// scripts/build-offline.js — `npm run build:offline`: bundles js/offline.js (the presentation page's
// modules, npm packages included) into one classic script, dist/js/offline-bundle.js, for exported
// presentations that run without a server (file://, or hosted by the WordPress plugin).
// lib/exportPresentation.js in the wrapper copies it into standalone/offline exports, and
// scripts/wp-sync-runtime-assets.js into WordPress/. Replaces `vite build` (same input and output).
'use strict';
const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const SOCKET_IO_CLIENT_ESM = path.join(ROOT, 'node_modules/socket.io-client/dist/socket.io.esm.min.js');
const OUT_FILE = path.join(ROOT, 'dist', 'js', 'offline-bundle.js');

async function buildOffline({ outFile = OUT_FILE, quiet = false } = {}) {
  await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: [path.join(ROOT, 'js', 'offline.js')],
    outfile: outFile,
    bundle: true,
    format: 'iife', // a classic <script>: exports open from file:// where module scripts are refused
    platform: 'browser',
    target: 'es2020',
    minify: false, // WordPress sync minifies its own copy; this one stays readable
    // Nothing in the offline graph needs import.meta; an iife has none, so esbuild substitutes {}.
    logOverride: { 'empty-import-meta': 'silent' },
    // socket.io-client's own prebuilt browser ESM (as vite.config.js aliased it): smaller than
    // bundling its sources, and the same file in the vendor modules and the offline bundle.
    alias: { 'socket.io-client': SOCKET_IO_CLIENT_ESM },
    logLevel: quiet ? 'error' : 'warning'
  });
  if (!quiet) console.log(`✅ ${path.relative(ROOT, outFile)}`);
}

module.exports = { buildOffline, OUT_FILE };

if (require.main === module) {
  buildOffline().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
