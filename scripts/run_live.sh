#!/usr/bin/env bash
# ==============================================================================
# SkyWatch: End-to-End Live Data Runner
# Executes live ingestion (OpenAQ v3 + Open-Meteo), Pig ETL, Spark Analytics,
# static API export, and launches the Next.js 15 dashboard.
#
# Usage:
#   ./scripts/run_live.sh [--profile modern|lab] [--no-frontend]
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$SCRIPT_DIR"

PROFILE="modern"
START_FRONTEND=1

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile)
      PROFILE="${2:-modern}"
      shift 2
      ;;
    --no-frontend)
      START_FRONTEND=0
      shift
      ;;
    *)
      echo "Unknown option: $1"
      echo "Usage: $0 [--profile modern|lab] [--no-frontend]"
      exit 1
      ;;
  esac
done

# 1. Load .env if present (for OPENAQ_API_KEY, etc.)
if [[ -f ".env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source ".env"
  set +a
fi

if [[ -z "${OPENAQ_API_KEY:-}" ]]; then
  echo "[WARN] OPENAQ_API_KEY is not set. OpenAQ live requests may fail with 401."
fi

# 2. Activate Python virtual environment
PYTHON="python3"
if [[ -f ".venv/bin/python" ]]; then
  # shellcheck disable=SC1091
  source ".venv/bin/activate"
  PYTHON=".venv/bin/python"
fi

# 3. Load runtime profile (modern or lab)
if [[ -f "scripts/use_profile.sh" ]]; then
  # shellcheck disable=SC1091
  source "scripts/use_profile.sh" "$PROFILE" || true
fi

# 4. Detect whether native Pig/Spark are available; allow simulation fallback if absent
ENGINE_FLAG=""
if ! command -v pig >/dev/null 2>&1 || ! command -v spark-submit >/dev/null 2>&1; then
  echo "[INFO] Native Pig or Spark binary not found on PATH; enabling --simulate fallback for ETL/analytics while fetching LIVE API data."
  ENGINE_FLAG="--simulate"
fi

echo "=============================================================================="
echo " SkyWatch Live Pipeline Runner (profile=$PROFILE)"
echo "=============================================================================="

# 5. Refresh station discovery across greater Bengaluru if API key is present
if [[ -n "${OPENAQ_API_KEY:-}" ]]; then
  echo "[INFO] Discovering all active Bengaluru monitoring stations via OpenAQ v3..."
  $PYTHON -m skywatch.cli discover --max-age-hours 0 --output config/stations.json || true
fi

# 6. Execute live end-to-end pipeline
$PYTHON -m skywatch.cli pipeline --profile "$PROFILE" $ENGINE_FLAG

echo "[OK] Live pipeline completed. Published datasets and API JSONs are in output/published/"

# 7. Start Next.js 15 interactive dashboard
if [[ "$START_FRONTEND" -eq 1 ]]; then
  echo "[INFO] Starting Next.js 15 dashboard at http://localhost:3000 ..."
  exec pnpm --dir frontend dev
fi
