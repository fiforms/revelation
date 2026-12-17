// server/network.js — remote-address helpers shared by the access gates and the peer endpoints.
//   normalizeRemoteAddress(addr)  strips the IPv4-mapped IPv6 prefix ("::ffff:10.0.0.5" -> "10.0.0.5");
//                                 'unknown' for a missing address
//   isLoopbackAddress(addr)       true only for 127.0.0.1 and ::1 (after normalizing); false for a
//                                 missing address, "localhost", or any other 127.x.x.x
//   isLoopbackHost(hostHeader)    true only for a Host of localhost, 127.0.0.1 or [::1] (any port)
//   isLoopbackRequest(req)        both of the above: the socket is loopback AND the browser was asked
//                                 for a loopback name. The Host half stops DNS rebinding: a web page on
//                                 this machine that points its own hostname at 127.0.0.1 arrives from
//                                 loopback, but with its own name in Host. (allowedHosts is `true` in
//                                 vite.config.js, so Vite does not check Host itself.)
// NOTE: behind a same-machine reverse proxy every forwarded request presents 127.0.0.1, so a loopback
// check passes for the whole internet; see server/public-relay.js. Pure, no dependencies.
// Used by server/access-gates.js and server/peer-server.js.
function normalizeRemoteAddress(address) {
  if (!address) return 'unknown';
  return address.startsWith('::ffff:') ? address.replace('::ffff:', '') : address;
}

function isLoopbackAddress(address) {
  if (!address) return false;
  const normalized = normalizeRemoteAddress(address);
  return normalized === '127.0.0.1' || normalized === '::1';
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLoopbackHost(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader) return false;
  let hostname;
  try {
    const parsed = new URL(`http://${hostHeader}`);
    // Host is name[:port] only; anything else (userinfo, a path) is not a Host a browser sends.
    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return false;
    hostname = parsed.hostname.toLowerCase();
  } catch (_) {
    return false;
  }
  return LOOPBACK_HOSTNAMES.has(hostname);
}

function isLoopbackRequest(req) {
  return isLoopbackAddress(req?.socket?.remoteAddress) && isLoopbackHost(req?.headers?.host);
}

module.exports = { normalizeRemoteAddress, isLoopbackAddress, isLoopbackHost, isLoopbackRequest };
