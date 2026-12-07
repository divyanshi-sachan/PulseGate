# ADR-0062: Website stack, static prerender and the HTML acceptance check

- **Status:** Accepted (implemented; nothing is deployed)
- **Date:** 2026-12-07
- **Source:** `docs/product/UI_IMPLEMENTATION_ROADMAP.md` Phase 1; Milestone 0 item F spike.

## Decision
- `apps/site`: React 19 rendered with `renderToStaticMarkup` by a small script (Vite SSR build only). No prerender
  library and no router. **The site ships no JavaScript**; the architecture diagram uses `<details>`. Hydration arrives
  with the playground app, if and when it needs it.
- `packages/design` holds `tokens.css`, moved unchanged from the dashboard; the dashboard imports it.
- `packages/ui` is **not** created yet: the site shares no React component with the dashboard.
- The build script is `build:site`, not `build`, so the gateway image build does not compile the site.
- `pnpm site:check-html` (CI) checks the built files: title, description, canonical, Open Graph, one `<h1>`, JSON-LD,
  required content and tables, labels, sitemap, robots, internal links, no inline script or style, no third parties.
- The domain is not chosen (roadmap R9): canonical URLs default to `https://pulsegate.example`; set `SITE_ORIGIN`.

## Not built
Generated configuration and admin API references, concept pages, charts, a component accessibility run (axe).
