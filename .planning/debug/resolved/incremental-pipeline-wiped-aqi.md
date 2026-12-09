---
status: resolved
trigger: "Why is everything not calculated? Not a single station online. Why?"
created: 2026-12-09
updated: 2026-12-09T20:45:00+05:30
---

# Debug Session: Incremental Pipeline Overwrote AQI Outputs & Offline Stations Appeared First

## Symptoms

- **Expected:** Live Bengaluru AQI values (`cpcb_index`, rankings, trends) appear across active reporting stations, and online (`Fresh`) stations appear prominently.
- **Actual:** After running `./scripts/run_live.sh` a second time, `cpcb_index.json` and all analytics endpoints became `[]`, making every station show `"Not computed"` and `"No active stations"` on Overview; `/stations` showed 6 historical `Offline` stations at the top of the list.

## Root Cause

1. **Empty incremental delta wiped accumulated clean & published data:**
   - The earlier run (`20:32`, `3e8336cd26404948af94dc85dae47368`) ingested 548 OpenAQ readings and committed `data/.watermarks.json`.
   - The subsequent run (`20:39`, `9cc265e5062f4667a90d4058a1717429`) found 0 measurements newer than the committed watermarks and wrote a header-only CSV (`156` bytes, 0 data rows).
   - [`pipeline_runner.py`](file:///home/omprakash/Documents/SkyWatch/src/skywatch/pipeline/pipeline_runner.py) passed ONLY that single newest `air_quality_csv` to Stage 2 (`clean_air_quality.pig`), which pre-cleared `data/clean/air_quality`, output 0 rows, and caused Spark Stage 3 to overwrite `output/published/api/v1/*.json` with empty `[]`.
   - Even when an incremental run returns a few new rows, passing only the delta CSV drops the previous 23 hours below the CPCB `>=16` valid hours threshold.
2. **Station ordering & OpenAQ legacy IDs:**
   - `discover --max-age-hours 0` returns 28 stations including 17 historical/decommissioned 2018–2025 OpenAQ IDs (`412`, `594`, `797`, `2589`, `2592`, `5547`, etc.) alongside 9 `Fresh` and 2 `Stale` 2026 stations.
   - [`skywatch.tsx`](file:///home/omprakash/Documents/SkyWatch/frontend/components/skywatch.tsx) displayed stations in raw ID order, placing 6 `Offline` 2018–2022 stations at the top of `/stations`.

## Fix & Verification

- **Fix:**
  - Updated [`src/skywatch/pipeline/pig_runner.py`](file:///home/omprakash/Documents/SkyWatch/src/skywatch/pipeline/pig_runner.py) (`_resolve_input_files`, `_collect_dir_files`) to recursively resolve partitioned directories and globs (`recursive=True`).
  - Updated [`src/skywatch/pipeline/pipeline_runner.py`](file:///home/omprakash/Documents/SkyWatch/src/skywatch/pipeline/pipeline_runner.py) (`_resolve_air_quality_input`, `_csv_has_data_rows`) to feed accumulated normalized `ingest_dt=*/*.csv` partitions to Pig (deduplicated via `DISTINCT` in `clean_air_quality.pig`) so empty or small incremental deltas preserve the rolling 24h window, and fixed `stage1_records_out` reporting.
  - Updated [`frontend/components/skywatch.tsx`](file:///home/omprakash/Documents/SkyWatch/frontend/components/skywatch.tsx) (`Stations`) to sort `Fresh` -> `Stale` -> `Offline` (with computed AQI stations prioritized within each tier).
  - Added regression test `test_resolve_air_quality_input_preserves_prior_partitions_on_empty_incremental` in [`tests/unit/test_pipeline_runner.py`](file:///home/omprakash/Documents/SkyWatch/tests/unit/test_pipeline_runner.py).
- **Verification:**
  - `.venv/bin/ruff check .`: passed.
  - `.venv/bin/pytest tests/unit/test_pipeline_runner.py tests/unit/test_pig_runner.py tests/integration/test_pig_e2e.py tests/integration/test_full_stack_e2e.py -q --tb=short`: 21 passed.
  - `cd frontend && node --test --experimental-strip-types lib/map-utils.test.mjs && pnpm exec tsc --noEmit`: 9/9 passed, `tsc` exited 0.
  - Re-ran Stages 2–4 against accumulated `data/normalized/` partitions (`Pig records_processed: 548`, `cpcb_index: 114` rows across 6 stations with 5 computed AQI values) and verified `http://localhost:3000/api/v1/aqi/cpcb-index` and `/api/v1/stations?status=all` return live values (`9 Fresh`, `2 Stale`, `17 Offline`).
