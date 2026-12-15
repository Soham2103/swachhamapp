/**
 * Production server for the Swachham Super Admin web panel (Railway).
 *
 *  - /api/*  -> forwarded to the existing backend (BACKEND_URL), so the
 *               browser talks to a single origin and no CORS change is needed.
 *  - /health -> Railway health check.
 *  - else    -> the built React app (dist/), with SPA fallback to index.html.
 */
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProxyMiddleware } from 'http-proxy-middleware';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const BACKEND_URL = process.env.BACKEND_URL;

if (!BACKEND_URL) {
  console.error('BACKEND_URL is not set (e.g. https://your-backend.up.railway.app).');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(
  '/api',
  createProxyMiddleware({
    target: BACKEND_URL,
    changeOrigin: true,
    xfwd: true, // pass the real client IP so the backend's rate limits stay per-user
    pathRewrite: (p) => '/api' + p,
  })
);

app.get('/health', (_req, res) => res.json({ ok: true }));

const dist = path.join(__dirname, 'dist');
app.use(express.static(dist, { maxAge: '1h', index: false }));
app.get(/.*/, (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(dist, 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[admin-web] listening on ${PORT}, proxying /api -> ${BACKEND_URL}`);
});
