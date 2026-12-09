---
status: resolved
trigger: "Runtime GPUInitializationError: WebGL2 is required to display this map at BengaluruMap.useEffect (components/BengaluruMap.tsx:179:17)"
created: 2026-12-09
updated: 2026-12-09T20:18:00+05:30
---

# Debug Session: MapLibre GL WebGL2 GPUInitializationError on /stations

## Symptoms

- **Expected:** `/stations` renders the Bengaluru area air quality map with station AQI pins and area selection without crashing, even when WebGL2 is unavailable.
- **Actual:** `new maplibregl.Map(...)` at `frontend/components/BengaluruMap.tsx:179` throws `Runtime GPUInitializationError: WebGL2 is required to display this map...` inside `useEffect`, crashing the `/stations` view.
- **Errors:** `GPUInitializationError` thrown by `maplibre-gl` (`^6.19.0`) when `canvas.getContext('webgl2', attributes)` returns `null`.
- **Timeline:** Introduced in commit `087d819` when `BengaluruMap.tsx` replaced the previous CSS coordinate grid with MapLibre GL JS v6.19.0.
- **Reproduction:** Open `/stations` in a browser/environment without WebGL2 support (or where WebGL2 context creation fails).

## Root Cause

`maplibre-gl` v6.19.0 strictly requires a WebGL2 rendering context (`_setupPainter()` throws `GPUInitializationError` synchronously when `getContext('webgl2')` returns `null`, and emits an `error` event if context restoration fails). `BengaluruMap.tsx` invoked `new maplibregl.Map(...)` unconditionally inside `useEffect` without probing WebGL2 support, catching constructor errors, or handling MapLibre `error` events.

## Fix & Verification

- **Fix:**
  - Added [`frontend/lib/map-utils.ts`](file:///home/omprakash/Documents/SkyWatch/frontend/lib/map-utils.ts) with `hasWebGL2Support()` (probes `webgl2` and releases the probe context via `WEBGL_lose_context`), `isGpuInitializationError()`, Web Mercator projection helpers (`lngLatToWorldPixel`, `worldPixelToLngLat`, `getVisibleTiles`, `computeStationViewportBounds`), and `boundaryGeoJsonToSvgPaths()`.
  - Updated [`frontend/components/BengaluruMap.tsx`](file:///home/omprakash/Documents/SkyWatch/frontend/components/BengaluruMap.tsx) to check `hasWebGL2Support()` before instantiating MapLibre, wrap `new maplibregl.Map(...)` in `try/catch`, handle MapLibre `GPUInitializationError` `error` events, fix theme/boundary ref freshness, and render an interactive `FallbackBengaluruMap` (CARTO raster tiles, SVG municipal boundary, draggable pan, zoom controls, AQI pins, area inspector, and `Fit Bengaluru areas`) when WebGL2 is unavailable.
  - Added fallback styling in [`frontend/app/globals.css`](file:///home/omprakash/Documents/SkyWatch/frontend/app/globals.css).
  - Added unit tests in [`frontend/lib/map-utils.test.mjs`](file:///home/omprakash/Documents/SkyWatch/frontend/lib/map-utils.test.mjs).
- **Verification:**
  - `node --test --experimental-strip-types lib/map-utils.test.mjs`: 8/8 passed.
  - `pnpm exec tsc --noEmit`: passed with exit code 0.
  - `.venv/bin/ruff check .`: passed.
  - `.venv/bin/pytest -q --tb=short`: 120 passed.
  - `curl -s http://localhost:3000/stations`: HTTP 200, renders `Bengaluru area air quality map` and `Monitoring areas`.
  - Limitation: No headless browser/Playwright binary is installed in this workspace to execute live client-side DOM rendering in a WebGL2-disabled browser; client fallback behavior is verified via unit tests on `hasWebGL2Support`, `isGpuInitializationError`, projection/tile/SVG helpers, and `tsc --noEmit`.
