# Swachham Super Admin — Web

A browser admin panel for super admins. It uses the same backend APIs as the mobile app (`/api/super-admin/*`), so the data, permissions and invoice numbering are identical.

**Pages:** Dashboard (transaction summary, daily revenue, pending approvals) · Invoices (preview, issue/download GST PDF, item report, issued-invoice history) · Outstanding report.

Sign-in is the same as the app: mobile OTP, then username + password. The session lives in `sessionStorage`, so it ends when the browser is closed.

## How it runs

`server.js` (Express) serves the built React app and proxies `/api/*` to the backend given by `BACKEND_URL`. The browser only ever talks to this one origin, so the backend's `CLIENT_URL` / CORS settings do not need changing.

## Local development

```bash
cd admin-web
npm install
# point at the Railway backend (or http://localhost:5000 for a local one)
BACKEND_URL=https://swachhamapp2-production.up.railway.app npm run dev
# PowerShell: $env:BACKEND_URL="https://swachhamapp2-production.up.railway.app"; npm run dev
```

Open http://localhost:5173.

## Deploy on Railway

1. In your Railway project: **New → GitHub Repo →** this repo (adds a second service beside the backend).
2. Service **Settings → Root Directory:** `admin-web`. `railway.json` there sets the build (`npm run build`; Railway installs dependencies itself), the start command (`npm start`) and the `/health` check.
3. **Variables:** `BACKEND_URL=https://swachhamapp2-production.up.railway.app`
   (or `http://${{<backend-service>.RAILWAY_PRIVATE_DOMAIN}}:${{<backend-service>.PORT}}` to use Railway's private network).
4. **Settings → Networking → Generate Domain** (or add a custom domain such as `admin.swachham.co.in`).

## Adding more screens

Add a page under `src/pages/`, a route + sidebar link in `src/main.tsx`, and call the backend with `api('GET', '/api/super-admin/...')`. The mobile client in `mobile/src/services/superAdminApi.ts` documents every endpoint and response shape. Use `download(path, params)` for any PDF/XLSX endpoint.
