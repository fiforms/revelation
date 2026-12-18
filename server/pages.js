// server/pages.js — the app's HTML pages and the one transform applied when serving them.
//
// transformPage(html, { importMap }) -> html
//   1. presentation.html's CSP names the speaker view's inline script by hash. Reveal's notes plugin
//      writes that script into an about:blank popup that inherits the CSP, so the hash is computed
//      from the installed plugin and substituted for the 'sha256-NOTES_VIEW_SCRIPT_HASH' placeholder.
//   2. With an importMap (server/main.js passes dist/vendor/importmap.json), inserts
//      <script type="importmap"> before the page's first script and adds its hash to the page CSP's
//      script-src. Under Vite this is skipped: Vite rewrites bare imports itself, and its injected
//      client script would come first and make the browser ignore a later map.
// PAGES: the URL paths that are pages -> { file, importMap }. server/main.js serves exactly these;
// nothing else in the root is reachable. importMap: false for pages that import nothing by bare
// specifier; pip.html in particular keeps its strict CSP free of inline scripts (S3 in the wrapper's
// doc/dev/KNOWN_ISSUES.md).
// loadImportMap(file) -> the parsed map, or null (with a warning) when the vendor bundle is not built.
// Used by vite.plugins.js (transformIndexHtml) and server/main.js.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const NOTES_HASH_PLACEHOLDER = "'sha256-NOTES_VIEW_SCRIPT_HASH'";

const PAGES = {
  '/': { file: 'index.html', importMap: false },
  '/index.html': { file: 'index.html', importMap: false },
  '/presentations.html': { file: 'presentations.html', importMap: true },
  '/presentation.html': { file: 'presentation.html', importMap: true },
  '/handout.html': { file: 'handout.html', importMap: true },
  '/media-library.html': { file: 'media-library.html', importMap: true },
  '/pip.html': { file: 'pip.html', importMap: false }
};

const sha256 = (text) => `'sha256-${crypto.createHash('sha256').update(text).digest('base64')}'`;

let notesHash;
function computeNotesViewScriptHash() {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'node_modules/reveal.js/dist/plugin/notes.mjs'), 'utf8');
    const start = src.indexOf('write("');
    if (start < 0) throw new Error('speaker view markup not found');
    let end = start + 7;
    while (end < src.length && !(src[end] === '"' && src[end - 1] !== '\\')) end++;
    // The markup is a plain double-quoted JS string literal; let the JS parser unescape it.
    const html = vm.runInNewContext(src.slice(start + 6, end + 1));
    const script = html.match(/<script>([\s\S]*?)<\/script>/);
    if (!script) throw new Error('inline script not found');
    return sha256(script[1]);
  } catch (err) {
    console.warn(`⚠️  Could not compute speaker-view CSP hash (${err.message}); the speaker view will be blocked.`);
    return '';
  }
}

// Adds `source` to script-src of the page's CSP meta tag (its content attribute is double-quoted;
// the policy itself contains single quotes). A policy without script-src falls back to default-src
// for scripts, so one is added with default-src's sources plus `source`.
function addToScriptSrc(html, source) {
  return html.replace(/<meta\b[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/i, (meta) =>
    meta.replace(/(\bcontent=")([^"]*)(")/i, (_, open, policy, close) => {
      const directives = policy.split(';').map((d) => d.trim()).filter(Boolean);
      const at = directives.findIndex((d) => /^script-src\s/i.test(d));
      if (at >= 0) {
        directives[at] = `${directives[at]} ${source}`;
      } else {
        const fallback = directives.find((d) => /^default-src\s/i.test(d));
        directives.push(`script-src ${fallback ? fallback.replace(/^default-src\s+/i, '') : "'self'"} ${source}`);
      }
      return `${open}${directives.join('; ')};${close}`;
    }));
}

function transformPage(html, { importMap = null } = {}) {
  let out = html;
  if (out.includes(NOTES_HASH_PLACEHOLDER)) {
    notesHash ??= computeNotesViewScriptHash();
    out = out.replace(NOTES_HASH_PLACEHOLDER, notesHash);
  }
  if (importMap) {
    const json = JSON.stringify(importMap);
    const tag = `<script type="importmap">${json}</script>`;
    const firstScript = out.search(/<script\b/i);
    out = firstScript >= 0
      ? `${out.slice(0, firstScript)}${tag}\n  ${out.slice(firstScript)}`
      : out.replace(/<\/head>/i, `  ${tag}\n</head>`);
    out = addToScriptSrc(out, sha256(json));
  }
  return out;
}

function loadImportMap(file = path.join(ROOT, 'dist', 'vendor', 'importmap.json')) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    console.warn('⚠️  dist/vendor/importmap.json is missing: run `npm run build:vendor`, or pages will not load their modules.');
    return null;
  }
}

module.exports = { transformPage, loadImportMap, PAGES, NOTES_HASH_PLACEHOLDER };
