// js/server-events.js — live-reload notices from the REVELation server (browser side of
// server/server-events.js). Replaces the pages' `import.meta.hot.on(...)` listeners, which only
// worked under Vite's dev server.
//
//   import { onServerEvent } from './server-events.js';
//   onServerEvent('reload-presentations', ({ slug, mdFile }) => { ... });   // -> unsubscribe()
//
// Events: reload-presentations { slug, mdFile }, presentations-index-updated { changes },
// reload-media { filePath }. One Socket.IO connection per page, opened on the first subscription,
// websocket transport only (no long-polling: Electron windows share Chromium's six HTTP/1.1
// connections per origin, and a held poll would take one of them). Reconnects on its own after the
// server restarts.
//
// Inert in offline and hosted exports (file://, window.offlineMarkdown, window.__revelationHostedRoute):
// there is no REVELation server behind those pages, so nothing would ever arrive.
// Users: presentations.js, presentationlist.js, handout.js, media-library.js, and the wrapper's
// plugins/mediafx/media-picker.js (whose page carries its own import map for socket.io-client).
import { io } from 'socket.io-client';

export const SERVER_EVENTS_SOCKET_PATH = '/server-events-socket';

let socket = null;
const handlers = new Map();

// False in offline/hosted exports and outside a browser: onServerEvent() is then a no-op.
export function serverEventsAvailable() {
  if (typeof window === 'undefined') return false;
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return false;
  return window.offlineMarkdown === undefined && !window.__revelationHostedRoute;
}

function connect() {
  socket = io({ path: SERVER_EVENTS_SOCKET_PATH, transports: ['websocket'] });
  socket.on('server-event', (msg) => {
    for (const handler of handlers.get(msg?.event) || []) {
      try {
        handler(msg.data);
      } catch (err) {
        console.error(`[server-events] ${msg.event} handler failed:`, err);
      }
    }
  });
}

export function onServerEvent(event, handler) {
  if (!serverEventsAvailable()) return () => {};
  if (!socket) connect();
  if (!handlers.has(event)) handlers.set(event, new Set());
  handlers.get(event).add(handler);
  return () => handlers.get(event)?.delete(handler);
}

// Closes the connection and forgets every subscriber (tests; a page simply unloads).
export function disconnectServerEvents() {
  socket?.close();
  socket = null;
  handlers.clear();
}
