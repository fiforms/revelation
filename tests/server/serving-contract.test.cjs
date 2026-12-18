// The serving contract: what the pages, the wrapper and LAN viewers rely on from the HTTP server
// beyond the custom routes (static files, module resolution through import maps, MIME types,
// caching, Range, validators, push events). The custom routes and gates are in custom-gui.test.cjs.
// Written when the app moved off Vite's dev server, which provided all of this implicitly; the last
// section pins what Vite used to serve and the server must not.
//
// Requests are plain HTTP; events come from srv.subscribe().
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { startServer, REVELATION_ROOT } = require('../helpers/server.cjs');

const PAGES = ['/presentations.html', '/presentation.html', '/handout.html', '/media-library.html', '/pip.html'];
const SECRET = 'REVELATION-SECRET-OUTSIDE-THE-SERVED-TREES';
// GUI mode serves /css from dist/css, which only exists after `npm run build:theme` (it is gitignored).
const CSS_BUILT = fs.existsSync(path.join(REVELATION_ROOT, 'dist', 'css', 'presentations.css'));

const front = (title) => `---\ntitle: ${title}\n---\n\n# ${title}\n`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FILES = {
  'demo/presentation.md': front('Demo'),
  'demo/second.md': front('Second'),
  'demo/clip.mp4': '0123456789',
  'demo/song.mp3': 'mp3-bytes',
  'demo/pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  'demo/pic.webp': 'webp-bytes',
  'demo/presentation.thumb.jpg': 'thumb-bytes',
  '_media/0123abcd.png': 'png-bytes',
  '_media/0123abcd.mp4': 'abcdefghij',
  '_media/0123abcd.thumb.jpg': 'library-thumb',
  '_media/0123abcd.json': JSON.stringify({ title: 'Library item' })
};

let srv;
const pres = (p) => `/presentations_${srv.key}${p}`;

test.before(async () => {
  srv = await startServer({ files: FILES });
  fs.writeFileSync(path.join(srv.dirs.userData, 'secret.txt'), SECRET);
});
test.after(() => srv.close());

// Raw HTTP: fetch() adds headers of its own and will not send a custom Host or leave a path unnormalised.
function raw(base, p, { method = 'GET', headers = {} } = {}) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: hostname, port, path: p, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

// --- 1. Pages --------------------------------------------------------------------------------

test('/ and every app page are served as HTML (the wrapper waits for text/html on /)', async () => {
  for (const p of ['/', ...PAGES]) {
    const res = await raw(srv.base, p);
    assert.strictEqual(res.status, 200, p);
    assert.match(res.headers['content-type'] || '', /^text\/html/, p);
    assert.match(res.body, /<html/i, p);
  }
});

test("every inline script a page carries (e.g. an import map) is allowed by that page's CSP", async () => {
  const crypto = require('crypto');
  for (const p of PAGES) {
    const html = (await raw(srv.base, p)).body;
    const meta = html.match(/<meta\b[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/i);
    if (!meta) continue;
    const policy = meta[0].match(/\bcontent="([^"]*)"/i)[1];
    const directive = (name) => policy.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `));
    const scriptSrc = directive('script-src') || directive('default-src') || '';
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (/\bsrc=/.test(m[1])) continue;
      const hash = `'sha256-${crypto.createHash('sha256').update(m[2]).digest('base64')}'`;
      assert.ok(scriptSrc.includes(hash) || scriptSrc.includes("'unsafe-inline'"),
        `${p}: inline <script${m[1]}> is blocked by "${scriptSrc}"`);
    }
  }
});

// --- 2. The asset and module graph of every page ---------------------------------------------

// Statement-level static imports/re-exports, side-effect imports, and literal dynamic imports.
// Anchored to a statement boundary so `import`/`from` inside strings and comments rarely match.
const STATIC_IMPORT_RE = /(?:^|[;\n}])\s*(?:import|export)\s*(?:[\w$*{}\s,]*?\s*from\s*)?(['"])([^'"\n]+)\1/g;
const DYNAMIC_IMPORT_RE = /\bimport\(\s*(['"])([^'"\n]+)\1\s*\)/g;
const CSS_REF_RE = /@import\s+(?:url\(\s*)?(['"])([^'"]+)\1|url\(\s*(['"]?)([^'")]+)\3\s*\)/g;

function readImportMap(html, pageUrl) {
  const block = html.match(/<script\b[^>]*type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!block) return {};
  const imports = JSON.parse(block[1]).imports || {};
  return Object.fromEntries(Object.entries(imports).map(([k, v]) => [k, new URL(v, pageUrl).href]));
}

// Browser resolution: URLs and ./ ../ / paths directly, bare specifiers only through the import map.
function resolveSpecifier(spec, fromUrl, importMap) {
  if (/^(\.{0,2}\/|[a-z][a-z0-9+.-]*:)/i.test(spec)) return new URL(spec, fromUrl).href;
  if (importMap[spec]) return importMap[spec];
  const prefix = Object.keys(importMap).filter((k) => k.endsWith('/') && spec.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  return prefix ? importMap[prefix] + spec.slice(prefix.length) : null;
}

// Fetches everything a page loads before any of its code runs: classic and module scripts,
// stylesheets, the module graph and the stylesheets' @import/url() chain.
async function crawlPage(page) {
  const pageUrl = `${srv.base}${page}`;
  const html = await (await fetch(pageUrl)).text();
  const importMap = readImportMap(html, pageUrl);
  const queue = [];
  for (const m of html.matchAll(/<script\b([^>]*)\bsrc=["']([^"']+)["']/gi)) {
    queue.push({ url: new URL(m[2], pageUrl).href, kind: 'script', from: page });
  }
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    if (!/\brel=["']stylesheet["']/i.test(m[0])) continue;
    const href = m[0].match(/\bhref=["']([^"']+)["']/i);
    if (href) queue.push({ url: new URL(href[1], pageUrl).href, kind: 'style', from: page });
  }
  const seen = new Map();
  const problems = [];
  while (queue.length) {
    const item = queue.shift();
    if (seen.has(item.url)) continue;
    if (!item.url.startsWith(srv.base)) { problems.push(`${item.from} loads a remote URL: ${item.url}`); continue; }
    const res = await fetch(item.url);
    const type = res.headers.get('content-type') || '';
    const body = await res.text();
    seen.set(item.url, { status: res.status, type, kind: item.kind });
    const rel = item.url.slice(srv.base.length);
    if (res.status !== 200) { problems.push(`${rel} (from ${item.from}): HTTP ${res.status}`); continue; }
    if (item.kind === 'script' && !/javascript/.test(type)) problems.push(`${rel}: script served as "${type}"`);
    if (item.kind === 'style' && !/text\/css/.test(type)) problems.push(`${rel}: stylesheet served as "${type}"`);
    if (item.kind === 'script') {
      for (const re of [STATIC_IMPORT_RE, DYNAMIC_IMPORT_RE]) {
        for (const m of body.matchAll(re)) {
          const target = resolveSpecifier(m[2], item.url, importMap);
          if (target) queue.push({ url: target, kind: 'script', from: rel });
          else problems.push(`${rel} imports "${m[2]}", which the page cannot resolve (no import map entry)`);
        }
      }
    } else if (item.kind === 'style') {
      for (const m of body.matchAll(CSS_REF_RE)) {
        const ref = m[2] || m[4];
        if (/^(data:|#)/.test(ref)) continue;
        // @import pulls in CSS; url() is fonts and images, whose type is checked by status only.
        queue.push({ url: new URL(ref, item.url).href, kind: m[2] ? 'style' : 'asset', from: rel });
      }
    }
  }
  return { seen, problems };
}

const skipUnbuiltCss = (problems) => (CSS_BUILT ? problems : problems.filter((p) => !p.startsWith('/css/')));

for (const page of PAGES) {
  test(`${page}: every script, module import and stylesheet it loads is served with the right type`, async (t) => {
    const { seen, problems } = await crawlPage(page);
    if (!CSS_BUILT) t.diagnostic('dist/css is not built (npm run build:theme); /css/ URLs were not checked');
    assert.ok(seen.size > 1, 'the page loads something');
    assert.deepStrictEqual(skipUnbuiltCss(problems), []);
  });
}

test('presentation.html pulls in Reveal.js, its plugins, Socket.IO and the remote plugin', async () => {
  // A vendor bundle may merge files, so check for each library's code rather than its URL.
  const { seen } = await crawlPage('/presentation.html');
  const scripts = [...seen].filter(([, v]) => v.kind === 'script').map(([u]) => u);
  const bodies = (await Promise.all(scripts.map((u) => fetch(u).then((r) => r.text())))).join('\n');
  for (const [lib, marker] of [
    ['reveal.js', /Reveal|reveal\.js/],
    ['socket.io-client', /socket\.io/i],
    ['reveal.js-remote', /remote/i],
    ['js-yaml', /YAMLException|js-yaml/]
  ]) {
    assert.match(bodies, marker, `${lib} is not in presentation.html's module graph`);
  }
});

test('files the pages load at run time (not reachable from the HTML) are served', async (t) => {
  const expect = [
    ['/js/translations.json', /application\/json/],
    ['/reveal-remote.js', /javascript/],
    ['/_remote/ui/', /text\/html/],
    [pres('/demo/'), /text\/html/],
    [pres('/demo/handout'), /text\/html/]
  ];
  if (CSS_BUILT) {
    expect.push(['/css/reveal.js/dist/reveal.css', /text\/css/]);
    for (const f of fs.readdirSync(path.join(REVELATION_ROOT, 'dist', 'css')).filter((n) => n.endsWith('.css'))) {
      expect.push([`/css/${f}`, /text\/css/]);
    }
  } else {
    t.diagnostic('dist/css is not built; theme stylesheets were not checked');
  }
  // assets/ is served at / (Vite's publicDir): the per-version theme snapshots.
  const oldcss = path.join(REVELATION_ROOT, 'assets', 'oldcss');
  const version = fs.existsSync(oldcss) && fs.readdirSync(oldcss).find((v) => fs.existsSync(path.join(oldcss, v, 'black.css')));
  if (version) expect.push([`/oldcss/${version}/black.css`, /text\/css/]);
  else t.diagnostic('assets/oldcss has no snapshot (npm run fetch-oldcss); /oldcss was not checked');

  for (const [p, type] of expect) {
    const res = await raw(srv.base, p);
    assert.strictEqual(res.status, 200, p);
    assert.match(res.headers['content-type'] || '', type, p);
  }
});

// --- 3. Presentation files --------------------------------------------------------------------

const CONTENT_TYPES = {
  'demo/presentation.md': /^text\/markdown/,
  'demo/clip.mp4': /^video\/mp4/,
  'demo/song.mp3': /^audio\/mpeg/,
  'demo/pic.svg': /^image\/svg\+xml/,
  'demo/pic.webp': /^image\/webp/,
  'demo/presentation.thumb.jpg': /^image\/jpeg/,
  '_media/0123abcd.png': /^image\/png/,
  '_media/0123abcd.mp4': /^video\/mp4/,
  '_media/0123abcd.json': /^application\/json/
};

async function checkPresentationFiles(server) {
  const p = (rel) => `/presentations_${server.key}/${rel}`;
  for (const [rel, type] of Object.entries(CONTENT_TYPES)) {
    const res = await raw(server.base, p(rel));
    assert.strictEqual(res.status, 200, rel);
    assert.match(res.headers['content-type'] || '', type, rel);
    assert.strictEqual(res.body, FILES[rel], `${rel} is served byte for byte`);
  }

  // Editable files are always revalidated; content-addressed library media is immutable;
  // library thumbnails are regenerated in place, so they are revalidated too.
  const cache = async (rel) => (await raw(server.base, p(rel))).headers['cache-control'] || '';
  for (const rel of ['demo/presentation.md', 'demo/clip.mp4', 'demo/presentation.thumb.jpg']) {
    assert.match(await cache(rel), /no-cache/, rel);
  }
  for (const rel of ['_media/0123abcd.png', '_media/0123abcd.mp4']) {
    assert.match(await cache(rel), /max-age=31536000/, rel);
    assert.match(await cache(rel), /immutable/, rel);
  }
  assert.match(await cache('_media/0123abcd.thumb.jpg'), /no-cache/);

  // Validators: both kinds give 304, which is what makes `no-cache` cheap.
  const first = await raw(server.base, p('demo/presentation.md'));
  assert.ok(first.headers.etag, 'ETag');
  assert.ok(first.headers['last-modified'], 'Last-Modified');
  assert.strictEqual((await raw(server.base, p('demo/presentation.md'), { headers: { 'if-none-match': first.headers.etag } })).status, 304);
  assert.strictEqual((await raw(server.base, p('demo/presentation.md'), { headers: { 'if-modified-since': first.headers['last-modified'] } })).status, 304);

  // Video seeking: Range gives 206 slices; HEAD gives headers only.
  for (const rel of ['demo/clip.mp4', '_media/0123abcd.mp4']) {
    const res = await raw(server.base, p(rel), { headers: { range: 'bytes=2-4' } });
    assert.strictEqual(res.status, 206, rel);
    assert.strictEqual(res.headers['content-range'], 'bytes 2-4/10', rel);
    assert.strictEqual(res.body, FILES[rel].slice(2, 5), rel);
    assert.strictEqual(res.headers['accept-ranges'], 'bytes', rel);
  }
  const head = await raw(server.base, p('demo/clip.mp4'), { method: 'HEAD' });
  assert.strictEqual(head.status, 200);
  assert.strictEqual(head.body, '');
  assert.strictEqual(String(head.headers['content-length']), '10');

  // An unsatisfiable range never yields content (416; Vite answered 500).
  const bad = await raw(server.base, p('demo/clip.mp4'), { headers: { range: 'bytes=50-60' } });
  assert.strictEqual(bad.status, 416, `unsatisfiable range answered ${bad.status}`);
  assert.notStrictEqual(bad.body, FILES['demo/clip.mp4']);
}

test('presentation files (custom path, as the wrapper runs it): types, caching, validators, Range', async () => {
  await checkPresentationFiles(srv);
});

test('presentation files in standalone mode get the same treatment', async () => {
  // server/app.js mounts the presentations folder explicitly in both modes.
  const solo = await startServer({ standalone: true, gui: false, key: 'solo', files: FILES });
  try {
    await checkPresentationFiles(solo);
  } finally {
    await solo.close();
  }
});

// --- 4. Push events (live reload) -----------------------------------------------------------

test('editing a presentation pushes reload-presentations, then one presentations-index-updated', async () => {
  const sub = await srv.subscribe();
  try {
    fs.writeFileSync(path.join(srv.dirs.presentations, 'demo', 'presentation.md'), `${front('Demo')}\nedited\n`);
    const reload = await sub.next('reload-presentations', (d) => d.slug === 'demo');
    assert.deepStrictEqual(reload.data, { slug: 'demo', mdFile: 'presentation.md' });
    const updated = await sub.next('presentations-index-updated');
    assert.ok(Array.isArray(updated.data.changes));
    assert.ok(updated.data.changes.some((c) => c.slug === 'demo' && c.mdFile === 'presentation.md' && c.event === 'change'),
      JSON.stringify(updated.data));
  } finally {
    sub.close();
  }
});

test('a save that leaves the file unchanged is announced on request from the main process', async () => {
  // The watcher drops writes that change nothing; Electron posts presentation-saved instead, so
  // a second Ctrl+S still reaches a live presentation (js/presentations.js reloads on it).
  const sub = await srv.subscribe();
  try {
    srv.send({ type: 'presentation-saved', slug: 'demo', mdFile: 'presentation.md' });
    const reload = await sub.next('reload-presentations');
    assert.deepStrictEqual(reload.data, { slug: 'demo', mdFile: 'presentation.md' });
    srv.send({ type: 'presentation-saved', slug: 42, mdFile: 'presentation.md' });
    srv.send({ type: 'presentation-saved', slug: 'demo' });
    await sleep(200);
    assert.strictEqual(sub.received.filter((e) => e.event === 'reload-presentations').length, 1,
      'malformed messages are ignored');
  } finally {
    sub.close();
  }
});

test('a forced reload (builder re-link) flushes the watcher first, then replies', async () => {
  // A long debounce: without the flush the change would be reported seconds after the force.
  const slow = await startServer({ debounceMs: 10000, files: FILES });
  const sub = await slow.subscribe();
  try {
    fs.writeFileSync(path.join(slow.dirs.presentations, 'demo', 'presentation.md'), `${front('Demo')}\nrelinked\n`);
    await sleep(400); // let chokidar report the write; the 10 s batch timer is still running
    slow.send({ type: 'presentation-reload-now', slug: 'demo', mdFile: 'presentation.md', requestId: 'r1' });
    const change = await sub.next('reload-presentations', undefined, 2000);
    assert.deepStrictEqual(change.data, { slug: 'demo', mdFile: 'presentation.md' }, 'the pending change comes first');
    const force = await sub.next('reload-presentations', undefined, 2000);
    assert.deepStrictEqual(force.data, { slug: 'demo', mdFile: 'presentation.md', force: true });
    assert.ok(slow.posted.some((m) => m.type === 'presentation-reload-now-done' && m.requestId === 'r1'), 'replied');

    slow.send({ type: 'presentation-reload-now', slug: 42, mdFile: 'presentation.md', requestId: 'r2' });
    await sleep(200);
    assert.ok(slow.posted.some((m) => m.type === 'presentation-reload-now-done' && m.requestId === 'r2'),
      'a malformed request is still answered, so the builder never waits on it');
    assert.strictEqual(sub.received.filter((e) => e.event === 'reload-presentations').length, 2, 'but sends nothing');
  } finally {
    sub.close();
    await slow.close();
  }
});

test('a non-default markdown file carries its own name; deleting one is announced as unlink', async () => {
  const sub = await srv.subscribe();
  try {
    fs.writeFileSync(path.join(srv.dirs.presentations, 'demo', 'second.md'), `${front('Second')}\nedited\n`);
    const reload = await sub.next('reload-presentations', (d) => d.mdFile === 'second.md');
    assert.strictEqual(reload.data.slug, 'demo');

    fs.writeFileSync(path.join(srv.dirs.presentations, 'demo', 'gone.md'), front('Gone'));
    await sub.next('presentations-index-updated', (d) => d.changes.some((c) => c.mdFile === 'gone.md'));
    await sleep(300); // let chokidar settle on the new file before removing it
    fs.rmSync(path.join(srv.dirs.presentations, 'demo', 'gone.md'));
    const removed = await sub.next('presentations-index-updated', (d) => d.changes.some((c) => c.mdFile === 'gone.md' && c.event === 'unlink'));
    assert.ok(removed);
  } finally {
    sub.close();
  }
});

test('changing a media-library sidecar pushes reload-media', async () => {
  const sub = await srv.subscribe();
  try {
    fs.writeFileSync(path.join(srv.dirs.presentations, '_media', '0123abcd.json'), JSON.stringify({ title: 'Renamed' }));
    const event = await sub.next('reload-media');
    assert.match(event.data.filePath, /0123abcd\.json$/);
  } finally {
    sub.close();
  }
});

test('LAN viewers receive the same reload events (followers reload when the deck changes)', async (t) => {
  if (!srv.lanUrl) return t.skip('no non-loopback IPv4 interface on this machine');
  const sub = await srv.subscribe(srv.lanUrl);
  try {
    fs.writeFileSync(path.join(srv.dirs.presentations, 'demo', 'presentation.md'), `${front('Demo')}\nfrom the LAN test\n`);
    const reload = await sub.next('reload-presentations', (d) => d.slug === 'demo');
    assert.strictEqual(reload.data.mdFile, 'presentation.md');
  } finally {
    sub.close();
  }
});

test('a page from another origin cannot listen to the reload events', async () => {
  await assert.rejects(srv.subscribe(srv.base, { origin: 'http://attacker.example' }), /could not subscribe/);
  const sameOrigin = await srv.subscribe(srv.base, { origin: srv.base });
  sameOrigin.close();
});

// --- 5. Gates and containment -----------------------------------------------------------------

test('loopback-only routes stay closed to the LAN under every query suffix', async (t) => {
  if (!srv.lanUrl) return t.skip('no non-loopback IPv4 interface on this machine');
  const adminSrv = await startServer({ adminFiles: { 'hello.html': '<p>admin</p>' } });
  try {
    const targets = [
      [srv.lanUrl, pres('/index.json')],
      [srv.lanUrl, pres('/_media/index.json')],
      [adminSrv.lanUrl, '/admin/hello.html']
    ];
    for (const [base, p] of targets) {
      for (const q of ['', '?raw', '?import', '?url', '?inline', '?direct', '?t=1']) {
        assert.strictEqual((await raw(base, `${p}${q}`)).status, 403, `${p}${q}`);
      }
    }
  } finally {
    await adminSrv.close();
  }
});

test('no path reaches a file outside the served trees', async () => {
  const secret = path.join(srv.dirs.userData, 'secret.txt');
  const attempts = [
    pres('/../../userData/secret.txt'),
    pres('/%2e%2e/%2e%2e/userData/secret.txt'),
    pres('/demo/..%2f..%2f..%2fuserData%2fsecret.txt'),
    pres('/..%5c..%5cuserData%5csecret.txt'),
    `/plugins_${srv.key}/../userData/secret.txt`,
    `/@fs${secret}`,
    `/@fs${secret}?raw`,
    `/@fs${secret}?import`,
    `//${secret}`,
    `/${secret}`,
    `/js/../../../${path.relative('/', secret)}`
  ];
  for (const p of attempts) {
    const res = await raw(srv.base, p);
    assert.ok(!res.body.includes(SECRET), `${p} leaked a file outside the served trees (HTTP ${res.status})`);
  }
});

// --- 6. Not served -----------------------------------------------------------------------------
// Vite's dev server served its whole root, node_modules, its own client and an HTML fallback for
// any missing file. Nothing in the app needs these; the server answers 404.

const NOT_SERVED = [
  '/package.json',
  '/package-lock.json',
  '/server/config.js',
  '/server/main.js',
  '/scripts/init-presentations.js',
  '/tests/run-tests.cjs',
  '/node_modules/reveal.js/package.json',
  '/@vite/client',
  '/@fs/etc/hosts',
  '/__open-in-editor?file=package.json'
];

test('the project root, node_modules and dev-server paths are not served', async () => {
  for (const p of NOT_SERVED) {
    const res = await raw(srv.base, p);
    assert.strictEqual(res.status, 404, `${p} must not be served`);
  }
});

test('a missing file is a 404, not an HTML page', async () => {
  for (const p of [pres('/demo/missing.md'), pres('/nope/presentation.md'), '/missing-page', '/js/missing.js']) {
    const res = await raw(srv.base, p);
    assert.strictEqual(res.status, 404, p);
    assert.doesNotMatch(res.headers['content-type'] || '', /^text\/html/, p);
  }
});
