// js/server-events.js, the pages' live-reload helper, run in Node against a real server: it connects
// to /server-events-socket the way a page does and hands each event to its subscribers; in offline
// and hosted exports (no REVELation server behind the page) it never connects.
// socket.io-client reads the page URL from the global `location`, so the tests set `window` and
// `location` to what a served page would have.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server.cjs');

const front = (title) => `---\ntitle: ${title}\n---\n\n# ${title}\n`;
let srv;
let helper;

test.before(async () => {
  srv = await startServer({ files: { 'demo/presentation.md': front('Demo') } });
  helper = await import('../../js/server-events.js');
});
test.after(async () => {
  helper.disconnectServerEvents();
  delete globalThis.window;
  delete globalThis.location;
  await srv.close();
});

function asPage(url, extra = {}) {
  globalThis.location = new URL(url);
  globalThis.window = { location: globalThis.location, ...extra };
}

test('inert where no REVELation server is behind the page', () => {
  asPage('file:///home/me/export/index.html');
  assert.strictEqual(helper.serverEventsAvailable(), false, 'file:// export');
  asPage(`${srv.base}/x.html`, { offlineMarkdown: '# deck' });
  assert.strictEqual(helper.serverEventsAvailable(), false, 'offline export served over http');
  asPage('https://example.org/deck/', { __revelationHostedRoute: '/deck/' });
  assert.strictEqual(helper.serverEventsAvailable(), false, 'WordPress-hosted deck');
  assert.strictEqual(typeof helper.onServerEvent('reload-media', () => {}), 'function', 'still returns an unsubscribe');
});

test('on a served page, subscribers receive the events meant for them, and can unsubscribe', async () => {
  asPage(`${srv.base}/presentation.html?slug=demo&key=${srv.key}`);
  assert.strictEqual(helper.serverEventsAvailable(), true);

  const reloads = [];
  const media = [];
  helper.onServerEvent('reload-presentations', (data) => reloads.push(data));
  const stopMedia = helper.onServerEvent('reload-media', (data) => media.push(data));
  helper.onServerEvent('reload-presentations', () => { throw new Error('one failing handler must not stop the others'); });

  // Let the socket connect before the change, as a page would have long before any edit.
  const watcher = await srv.subscribe();
  await new Promise((r) => setTimeout(r, 300));
  const realError = console.error;
  console.error = () => {};
  try {
    fs.writeFileSync(path.join(srv.dirs.presentations, 'demo', 'presentation.md'), `${front('Demo')}\nedited\n`);
    await watcher.next('reload-presentations');
    await new Promise((r) => setTimeout(r, 200));
    assert.deepStrictEqual(reloads, [{ slug: 'demo', mdFile: 'presentation.md' }]);
    assert.deepStrictEqual(media, [], 'reload-media subscribers heard nothing');

    stopMedia();
    fs.writeFileSync(path.join(srv.dirs.presentations, '_media.json'), '{}'); // not under _media/: no event
    fs.mkdirSync(path.join(srv.dirs.presentations, '_media'), { recursive: true });
    fs.writeFileSync(path.join(srv.dirs.presentations, '_media', 'item.json'), '{}');
    await watcher.next('reload-media');
    await new Promise((r) => setTimeout(r, 200));
    assert.deepStrictEqual(media, [], 'unsubscribed handler not called');
  } finally {
    console.error = realError;
    watcher.close();
  }
});
