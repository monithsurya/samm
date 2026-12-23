# Y — Organizational Change Intelligence

Y contains a Next.js frontend and a separate NestJS backend in one pnpm workspace.

## Setup (fresh machine)

1. Install dependencies from the repository root:

   ```bash
   pnpm install
   ```

2. Create the **frontend** env file (`.env.local`, gitignored):

   ```bash
   cp .env.example .env.local
   ```

   Defaults to `NEXT_PUBLIC_API_URL=http://localhost:3001`. Never put secrets in frontend env vars.

3. Create the **backend** env file (`backend/.env`, gitignored):

   ```bash
   cp backend/.env.example backend/.env
   ```

   Fill in:

   - `DATABASE_URL` — Neon PostgreSQL pooled connection string (`?sslmode=require`)
   - `FRONTEND_URL` — `http://localhost:3000`
   - `GOOGLE_CLIENT_ID` — Google OAuth 2.0 Web Client ID
   - `GOOGLE_CLIENT_SECRET` — Google OAuth 2.0 Web Client Secret
   - `GOOGLE_REDIRECT_URI` — `http://localhost:3001/auth/google/callback`
   - `COOKIE_SAMESITE` — `lax` (local)
   - `COOKIE_SECURE` — `false` (local HTTP) / `true` (production HTTPS)

4. In **Google Cloud Console → APIs & Services → Credentials → your OAuth 2.0 Client**, configure:

   - **Authorized JavaScript origins:** `http://localhost:3000`
   - **Authorized redirect URIs:** `http://localhost:3001/auth/google/callback`

5. Apply database migrations (includes Phase 1 authentication tables: `User`, `Account`, `Session`, `OAuthState`):

   ```bash
   pnpm --filter @y/backend db:migrate:deploy
   ```

## Run the backend

```bash
pnpm --filter @y/backend start:dev
```

Runs at <http://localhost:3001> (generates Prisma Client automatically).

- Health check: `GET http://localhost:3001/health` → `{"status":"ok","database":"connected"}`
- Auth status: `GET http://localhost:3001/auth/status`
- Google sign-in start: `GET http://localhost:3001/auth/google`
- Google OAuth callback: `GET http://localhost:3001/auth/google/callback`
- Current session: `GET http://localhost:3001/auth/me`
- Sign out: `POST http://localhost:3001/auth/logout`

## Run the frontend

In another terminal:

```bash
pnpm dev
```

Runs at <http://localhost:3000>. Always open `http://localhost:3000` (not `127.0.0.1`) so session cookies match `localhost:3001`.

## Build & test

```bash
pnpm build
pnpm --filter @y/backend build
pnpm --filter @y/backend test:auth
```

## Structure

- `app/` — Next.js App Router pages (`/` landing, `/signin`, `/workspace`, `/workspace/connected/*`) and global styles
- `components/` — reusable frontend components (including `components/auth/` and `components/nexus/`)
- `lib/` — frontend utilities (`lib/auth.ts`)
- `backend/src/main.ts` — NestJS entry point (port 3001, CORS, security headers)
- `backend/src/app.module.ts` — backend root module
- `backend/src/auth/` — Google OAuth 2.0 / OIDC + HTTP-only session authentication
- `backend/src/health/` — health-check module and controller
- `backend/prisma/` — Prisma schema and migrations
- `pnpm-workspace.yaml` — includes the frontend and backend packages
