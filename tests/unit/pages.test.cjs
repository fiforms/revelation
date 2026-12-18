// server/pages.js: the page transform shared by server/main.js and vite.plugins.js.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { transformPage, PAGES, NOTES_HASH_PLACEHOLDER } = require('../../server/pages.js');

const MAP = { imports: { 'reveal.js': '/vendor/reveal.js' } };
const mapHash = `'sha256-${crypto.createHash('sha256').update(JSON.stringify(MAP)).digest('base64')}'`;
const page = (csp, body = '<script type="module" src="/js/a.js"></script>') =>
  `<html><head>${csp ? `<meta http-equiv="Content-Security-Policy" content="${csp}">` : ''}</head><body>${body}</body></html>`;
const policyOf = (html) => html.match(/content="([^"]*)"/)[1];

test('without an import map, only the speaker-view placeholder changes', () => {
  const html = page(`default-src 'self'; script-src 'self' ${NOTES_HASH_PLACEHOLDER}`);
  const out = transformPage(html);
  assert.ok(!out.includes('NOTES_VIEW_SCRIPT_HASH'));
  assert.match(policyOf(out), /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'$/);
  assert.ok(!out.includes('importmap'));
  assert.strictEqual(transformPage(page(null)), page(null), 'a page without the placeholder is untouched');
});

test('the import map goes before the first script and its hash into script-src', () => {
  const out = transformPage(page("default-src 'self' data:; script-src 'self'; object-src 'none'"), { importMap: MAP });
  assert.ok(out.indexOf('type="importmap"') < out.indexOf('src="/js/a.js"'));
  assert.strictEqual(policyOf(out), `default-src 'self' data:; script-src 'self' ${mapHash}; object-src 'none';`);
});

test('a policy without script-src gets one built from default-src', () => {
  const out = transformPage(page("default-src 'self' https:; style-src 'unsafe-inline'"), { importMap: MAP });
  assert.strictEqual(policyOf(out), `default-src 'self' https:; style-src 'unsafe-inline'; script-src 'self' https: ${mapHash};`);
});

test('a page with no CSP or no script still gets the map', () => {
  assert.ok(transformPage(page(null), { importMap: MAP }).includes(`<script type="importmap">${JSON.stringify(MAP)}</script>`));
  const noScript = transformPage('<html><head></head><body></body></html>', { importMap: MAP });
  assert.match(noScript, /<script type="importmap">[^<]*<\/script>\n<\/head>/);
});

test('PAGES: pip.html and the landing page carry no import map', () => {
  assert.strictEqual(PAGES['/pip.html'].importMap, false);
  assert.strictEqual(PAGES['/'].importMap, false);
  assert.strictEqual(PAGES['/presentation.html'].importMap, true);
});
