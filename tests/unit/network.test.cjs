// server/network.js: the loopback decision every gate relies on.
const test = require('node:test');
const assert = require('node:assert');
const { isLoopbackAddress, normalizeRemoteAddress, isLoopbackHost, isLoopbackRequest } = require('../../server/network.js');

test('normalizeRemoteAddress strips only the IPv4-mapped prefix; missing becomes "unknown"', () => {
  assert.strictEqual(normalizeRemoteAddress('::ffff:10.0.0.5'), '10.0.0.5');
  assert.strictEqual(normalizeRemoteAddress('::ffff:127.0.0.1'), '127.0.0.1');
  assert.strictEqual(normalizeRemoteAddress('10.0.0.5'), '10.0.0.5');
  assert.strictEqual(normalizeRemoteAddress('::1'), '::1');
  assert.strictEqual(normalizeRemoteAddress('2001:db8::ffff:1'), '2001:db8::ffff:1', 'only a leading prefix');
  for (const missing of [undefined, null, '']) assert.strictEqual(normalizeRemoteAddress(missing), 'unknown');
});

test('isLoopbackAddress: exactly 127.0.0.1 and ::1, however they are written', () => {
  for (const ok of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.ok(isLoopbackAddress(ok), ok);
  for (const no of ['127.0.0.2', '127.1', '0.0.0.0', 'localhost', '::', '::2', '::ffff:10.0.0.5', '10.0.0.5', '192.168.1.1', 'unknown', '', null, undefined]) {
    assert.ok(!isLoopbackAddress(no), String(no));
  }
});

test('isLoopbackHost: localhost, 127.0.0.1 and [::1] with or without a port; nothing else', () => {
  for (const ok of ['localhost', 'localhost:8000', 'LocalHost:1', '127.0.0.1', '127.0.0.1:8000', '[::1]', '[::1]:8000']) {
    assert.ok(isLoopbackHost(ok), ok);
  }
  // Shorthand IPv4 forms are parsed (by URL, as browsers do) to 127.0.0.1, so they really are loopback.
  for (const ok of ['127.1', '0x7f.1:8000', '2130706433']) assert.ok(isLoopbackHost(ok), ok);
  for (const no of [
    'attacker.example', 'attacker.example:8000', 'localhost.', 'a.localhost', 'localhost.attacker.example',
    '127.0.0.2', '0.0.0.0', '[::]', '::1', '192.168.1.5:8000', 'user@localhost', 'localhost/x',
    'localhost?x', 'localhost#x', 'localhost:99999', '[bad', '', null, undefined, 42
  ]) {
    assert.ok(!isLoopbackHost(no), String(no));
  }
});

test('isLoopbackRequest: needs both a loopback socket and a loopback Host', () => {
  const req = (remoteAddress, host) => ({ socket: { remoteAddress }, headers: host === undefined ? {} : { host } });
  assert.ok(isLoopbackRequest(req('127.0.0.1', 'localhost:8000')));
  assert.ok(isLoopbackRequest(req('::ffff:127.0.0.1', '127.0.0.1:8000')));
  assert.ok(!isLoopbackRequest(req('127.0.0.1', 'attacker.example:8000')), 'DNS rebinding');
  assert.ok(!isLoopbackRequest(req('10.0.0.5', 'localhost:8000')), 'spoofed Host from the LAN');
  assert.ok(!isLoopbackRequest(req('127.0.0.1')), 'no Host');
  assert.ok(!isLoopbackRequest({}), 'no socket, no headers');
  assert.ok(!isLoopbackRequest(undefined));
});
