import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Zero-account local APK relay middleware embedded in Vite dev/preview server.
 * Accepts `POST /notify` directly from `com.lifeline.poc` (`app-standard-debug.apk`)
 * and serves `GET /api/incidents` to the web control room with zero cloud accounts.
 */
function lifelineLocalRelayPlugin(): Plugin {
  const bufferedIncidents: Array<Record<string, unknown>> = [];

  const handler = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next: () => void) => {
    const urlPath = (req.url ?? '').split('?')[0];
    if (urlPath === '/health' && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, mode: 'zero-account-local-relay', count: bufferedIncidents.length }));
      return;
    }

    if (urlPath === '/api/incidents' && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.end(JSON.stringify({ ok: true, source: 'local-relay', incidents: bufferedIncidents }));
      return;
    }

    if ((urlPath === '/notify' || urlPath === '/api/incidents') && req.method === 'POST') {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        try {
          const body = JSON.parse(raw || '{}') as Record<string, unknown>;
          if (!body.incidentId) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: 'incidentId is required' }));
            return;
          }
          const idx = bufferedIncidents.findIndex((i) => i.incidentId === body.incidentId);
          if (idx >= 0) bufferedIncidents[idx] = body;
          else bufferedIncidents.unshift(body);
          if (bufferedIncidents.length > 50) bufferedIncidents.length = 50;

          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.end(
            JSON.stringify({
              ok: true,
              status: 'PROVIDER_ACCEPTED',
              messageId: `local-${String(body.incidentId)}-${Date.now()}`
            })
          );
        } catch {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: 'Invalid JSON body' }));
        }
      });
      return;
    }

    if ((urlPath === '/notify' || urlPath === '/api/incidents') && req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.end();
      return;
    }

    next();
  };

  return {
    name: 'lifeline-local-relay',
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    }
  };
}

export default defineConfig({
  plugins: [react(), lifelineLocalRelayPlugin()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom'],
          leaflet: ['leaflet'],
          firebase: ['firebase/app', 'firebase/auth', 'firebase/firestore']
        }
      }
    }
  },
  server: {
    port: 5173,
    host: '127.0.0.1'
  }
});
