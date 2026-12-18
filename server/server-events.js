// server/server-events.js — /server-events-socket (Socket.IO): server -> page notices.
// Carries the file-watcher events that make pages live-reload (server/presentation-watcher.js):
//   reload-presentations         { slug, mdFile }   a presentation's markdown changed
//   presentations-index-updated  { changes: [...] } one batched notice per index rebuild
//   reload-media                 { filePath }       a media-library sidecar changed
// Each arrives on the client as one `server-event` message { event, data }; js/server-events.js is
// the browser side (onServerEvent(name, handler)). Pages used to get these over Vite's HMR
// websocket; this channel works the same under Vite and under server/main.js.
//
// Receive-only: clients cannot send anything. Same-origin only: a browser connection whose Origin
// does not match its Host is refused, so a web page the presenter visits cannot listen in (the
// payloads name presentations and, for reload-media, a local path). Clients without an Origin
// (Node, the tests) are allowed, as on every other route. LAN viewers are same-origin with the
// server they loaded the page from, so followers keep reloading with the presenter.
//
// createServerEvents() -> { attach(httpServer), send(payload), close() }
//   send takes the watcher's payload ({ type: 'custom', event, data }; other types are ignored).
//   close() drops the clients and stops the engine, leaving the HTTP server to its owner.
const { Server } = require('socket.io');

const SERVER_EVENTS_SOCKET_PATH = '/server-events-socket';

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host.toLowerCase() === String(req.headers.host || '').toLowerCase();
  } catch {
    return false;
  }
}

function createServerEvents() {
  let io = null;

  function attach(httpServer) {
    if (io || !httpServer) return io;
    io = new Server(httpServer, {
      path: SERVER_EVENTS_SOCKET_PATH,
      serveClient: false,
      // No CORS grant: only pages from this server may use the polling transport.
      allowRequest: (req, callback) => callback(null, isSameOrigin(req)),
      // Notices are tiny and server -> client only.
      maxHttpBufferSize: 1024
    });
    io.on('connection', (socket) => {
      socket.onAny(() => {}); // nothing clients send is acted on
    });
    return io;
  }

  function send(payload) {
    if (!io || !payload || payload.type !== 'custom' || typeof payload.event !== 'string') return;
    io.emit('server-event', { event: payload.event, data: payload.data ?? null });
  }

  function close() {
    const active = io;
    io = null;
    if (!active) return;
    // Not io.close(): that would also close the HTTP server, which belongs to the caller.
    active.disconnectSockets(true);
    active.engine.close();
  }

  return { attach, send, close };
}

module.exports = { createServerEvents, SERVER_EVENTS_SOCKET_PATH, isSameOrigin };
