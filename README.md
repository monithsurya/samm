# Y — Landing Page

Interactive concept landing page. Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS 4, Three.js, Motion and Geist. No backend.

## Run locally
```bash
corepack enable          # or: npm i -g pnpm@9
pnpm install
pnpm dev                 # http://localhost:3000
pnpm build               # static export to ./out
pnpm start               # serve ./out
```

## Structure
- `app/` — layout, page and global styles
- `components/gallery-corridor.tsx` — interactive Three.js corridor adapted to Y's content
- `components/dependency-graph.tsx` — original static React Flow concept map
- `public/y-logo.svg` — Y mark
