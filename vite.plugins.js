// =============================================================================
// vite.plugins.js — hosts the REVELation back end (server/app.js) inside Vite's dev server, as one
// Vite plugin (`generate-presentation-index`, loaded from vite.config.js). CommonJS.
//
// Being phased out: server/main.js hosts the same stack in a plain Node server, which is what the
// app should run (see TODO.md in the wrapper, "Replace the Vite dev server at runtime"). Until the
// wrapper switches, this keeps `vite` working with identical routes; the only Vite-specific parts
// are the hook wiring below.
//
// USE
//   vite.config.js:  plugins: [require('./vite.plugins.js')()]      // configured from the environment
//   tests/code:      require('./vite.plugins.js').createRevelationPlugin({ presentationsDir, key, ... })
//   Options and their environment fallbacks: server/config.js; parentPort and indexRebuildDebounceMs:
//   server/app.js. Creating the plugin has no side effects; the app is built on the first hook.
//   Process arguments --host and --https (or VITE_HTTPS_CERT+KEY) are read only to print the startup URL.
//
// HOOKS
//   transformIndexHtml  server/pages.js transformPage() without an import map (Vite resolves bare
//                       imports itself, and a map after Vite's client script would be ignored).
//   configureServer     mounts app.router ahead of Vite's own middleware, so /__open-in-editor and
//                       every gate run first, and starts the app on Vite's HTTP server. Pages get
//                       live-reload notices from /server-events-socket, not Vite's HMR channel.
//   closeBundle         releases the app (also on HTTP server close; close() is idempotent).
// Anything the stack does not answer falls through to Vite, which serves its whole root: that is
// the surface tests/server/serving-contract.test.cjs lists as Vite-only.
// =============================================================================
'use strict';
const { createRevelationApp } = require('./server/app.js');
const { transformPage } = require('./server/pages.js');

function createRevelationPlugin(options = {}) {
  let app = null;
  const getApp = () => (app ??= createRevelationApp(options));

  return {
    name: 'generate-presentation-index',
    transformIndexHtml(html) {
      return transformPage(html);
    },
    buildStart() {
      const { config, index } = getApp();
      if (config.isPublicServerMode) return;
      index.safeGenerate('buildStart');
      index.generateMediaIndex();
    },
    async closeBundle() {
      await app?.close();
    },
    configureServer(server) {
      const rt = getApp();
      server.middlewares.use(rt.router);
      server.httpServer?.once('close', () => { rt.close(); });
      rt.start(server.httpServer);

      const { argv } = rt.config;
      server.httpServer?.once('listening', () => {
        const url = rt.startupUrl(server.httpServer.address().port, {
          network: argv.includes('--host'),
          https: argv.includes('--https') || !!(process.env.VITE_HTTPS_CERT && process.env.VITE_HTTPS_KEY)
        });
        if (url) console.log(`\n🌐 Open your presentations at:\n   \x1b[36m${url}\x1b[0m\n`);
      });
    }
  };
}

// vite.config.js calls the export with no arguments (configured from the environment).
module.exports = createRevelationPlugin;
module.exports.createRevelationPlugin = createRevelationPlugin;
