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

1. **WebGL2 GPU initialization:** `maplibre-gl` v6.19.0 strictly requires a WebGL2 rendering context (`_setupPainter()` throws `GPUInitializationError` synchronously when `getContext('webgl2')` returns `null`, and emits an `error` event if context restoration fails). `BengaluruMap.tsx` originally called `new maplibregl.Map(...)` unconditionally without probing WebGL2 support or handling failures.
2. **CARTO basemap API key watermark:** Both MapLibre and the initial 2D fallback pointed at `basemaps.cartocdn.com`, which now serves `"API KEY REQUIRED carto.com/basemaps/apikey"` watermark tiles even though the user configured their OpenAQ key.
3. **Dense pin overlap & text/border overflows:** Colocated Bengaluru monitoring stations overlapped as full-width pills, and several CSS containers (`.banner` fixed `36px` height, `.correlation` `50px` sample column, `.station-item` flex layout, `.rank-row`, `.area-inspector` metrics, `.rail-meta`, `.panel-head select`, and `.breakpoints` table) lacked `min-width: 0` / wrapping constraints, allowing text to overflow box borders.

## Fix & Verification

- **Fix:**
  - Updated [`frontend/lib/map-utils.ts`](file:///home/omprakash/Documents/SkyWatch/frontend/lib/map-utils.ts) to replace CARTO tiles with keyless Esri `World_Light_Gray_Base`/`Reference` (light) and `World_Dark_Gray_Base`/`Reference` (dark), add `hasWebGL2Support()`, `isGpuInitializationError()`, Web Mercator projection helpers, and `computeLabeledStationIds()` collision-free label placement.
  - Updated [`frontend/components/BengaluruMap.tsx`](file:///home/omprakash/Documents/SkyWatch/frontend/components/BengaluruMap.tsx) to switch both MapLibre and `FallbackBengaluruMap` to keyless Esri tiles, apply collision-free compact/expandable station pins, replace the `"WebGL2 unavailable"` badge with calm map attribution, auto-fit Bengaluru bounds on fallback mount, and restructure `.area-inspector` metrics cleanly.
  - Updated [`frontend/components/skywatch.tsx`](file:///home/omprakash/Documents/SkyWatch/frontend/components/skywatch.tsx) and [`frontend/app/globals.css`](file:///home/omprakash/Documents/SkyWatch/frontend/app/globals.css) to eliminate text/border overflows across `.banner`, `.rank-row`, `.station-item`, `.correlation`, `.suppressed`, `.topbar`, `.rail-meta`, `.panel-head select`, `.cell-wrap`, and `.breakpoints`, with quiet hover/press transitions.
  - Updated unit tests in [`frontend/lib/map-utils.test.mjs`](file:///home/omprakash/Documents/SkyWatch/frontend/lib/map-utils.test.mjs).
- **Verification:**
  - `cd frontend && node --test --experimental-strip-types lib/map-utils.test.mjs`: 9/9 passed.
  - `cd frontend && pnpm exec tsc --noEmit`: passed with exit code 0.
  - `GET /, /stations, /analytics, /alerts, /methodology` on `http://localhost:3000`: all returned HTTP 200.
  - `.venv/bin/ruff check .`: passed.
  - `.venv/bin/pytest -q --tb=short`: 119 passed, 1 failed (`test_spark_analytics_e2e_matches_golden` due to user-updated `config/stations.json` missing legacy station `2178`, unrelated to frontend changes).
