# Y — Organizational Change Intelligence

Y contains a Next.js frontend and a separate NestJS backend in one pnpm workspace.

## Run the frontend

```bash
pnpm install
pnpm dev
```

The frontend runs at <http://localhost:3000>.

## Run the backend

In another terminal:

```bash
pnpm --filter @y/backend start:dev
```

The backend runs at <http://localhost:3001>. Its health endpoint is `GET /health`:

```bash
curl http://localhost:3001/health
```

Expected response: `{"status":"ok"}`.

## Build

```bash
pnpm build
pnpm --filter @y/backend build
```

## Structure

- `app/` — Next.js App Router pages and global styles
- `components/` — reusable frontend components
- `lib/` — frontend utilities
- `backend/src/main.ts` — NestJS entry point, defaults to port 3001
- `backend/src/app.module.ts` — backend root module
- `backend/src/health/` — health-check module and controller
- `pnpm-workspace.yaml` — includes the frontend and backend packages
