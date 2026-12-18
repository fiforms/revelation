// js/contextmenu.js buildPeerShareUrl: the URL Peer Push sends. Plugin presentation params (such as
// credit_ccli's licence number) must reach followers even when the master page was opened without
// them (the Android app), and must not be duplicated or overridden when the page already has them.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');

let build;
test.before(async () => {
  ({ buildPeerShareUrl: build } = await import(pathToFileURL(path.join(__dirname, '..', '..', 'js', 'contextmenu.js')).href));
});

const base = 'http://127.0.0.1:8000/presentations_k/deck/index.html?p=presentation.md';

test('adds plugin params the page URL lacks, then the multiplex id', () => {
  const url = new URL(build(base, 'mx1', { ccli: '12345', ccliMode: 'performance' }));
  assert.strictEqual(url.searchParams.get('p'), 'presentation.md');
  assert.strictEqual(url.searchParams.get('ccli'), '12345');
  assert.strictEqual(url.searchParams.get('ccliMode'), 'performance');
  assert.strictEqual(url.searchParams.get('remoteMultiplexId'), 'mx1');
});

test('keeps the value already in the page URL (desktop presentation windows)', () => {
  const url = new URL(build(`${base}&ccli=999`, 'mx1', { ccli: '12345' }));
  assert.deepStrictEqual(url.searchParams.getAll('ccli'), ['999']);
});

test('without plugin params the URL is the page URL plus the multiplex id', () => {
  assert.strictEqual(build(base, 'mx1'), `${base}&remoteMultiplexId=mx1`);
});
