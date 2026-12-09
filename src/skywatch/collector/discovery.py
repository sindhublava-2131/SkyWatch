"""Station discovery module for OpenAQ monitoring locations in Bengaluru."""
from __future__ import annotations

import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from skywatch.collector.openaq_client import OpenAQClient
from skywatch.pipeline.logging import get_logger

logger = get_logger("discovery")

# Wider Bengaluru metropolitan bounding box: [min_lon, min_lat, max_lon, max_lat]
BENGALURU_BBOX = "77.30,12.65,77.90,13.30"


def _is_newer_sensor(existing: Optional[Dict[str, str]], candidate_id: str) -> bool:
    """Prefer higher numeric OpenAQ sensor IDs when a station lists legacy + active sensors."""
    if not existing:
        return True
    prev_id = str(existing.get("sensor_id", ""))
    if candidate_id.isdigit() and prev_id.isdigit():
        return int(candidate_id) > int(prev_id)
    return candidate_id > prev_id


def discover_stations(
    client: OpenAQClient,
    max_age_hours: int = 0,
    output_file: Optional[str] = "config/stations.json",
) -> List[Dict[str, Any]]:
    """Discover active air quality stations in Bengaluru with PM2.5 or PM10 sensors.

    Paginates across OpenAQ /v3/locations, filters by PM parameter availability and
    optional recency threshold, and atomically writes config/stations.json.
    """
    logger.info(f"Discovering stations in Bengaluru bbox: {BENGALURU_BBOX}")
    discovered: List[Dict[str, Any]] = []
    seen_ids: set = set()
    now_utc = datetime.now(timezone.utc)
    page = 1

    while page <= 10:
        if page == 1:
            payload = client.get_locations(bbox=BENGALURU_BBOX, limit=100)
        else:
            payload = client.get_locations(bbox=BENGALURU_BBOX, limit=100, page=page)

        raw_locations = payload.get("results", [])
        if not raw_locations:
            break

        for loc in raw_locations:
            if loc.get("id") is None:
                continue
            loc_id = str(loc.get("id"))
            if loc_id in seen_ids:
                continue
            seen_ids.add(loc_id)

            name = loc.get("name", "Unknown Station")
            coords = loc.get("coordinates") or {}
            lat = coords.get("latitude")
            lon = coords.get("longitude")

            if lat is None or lon is None:
                continue

            # Extract PM sensors
            pm_sensors: Dict[str, Dict[str, str]] = {}
            for sensor in loc.get("sensors", []):
                if sensor.get("id") is None:
                    continue
                sensor_name = (sensor.get("name") or "").lower()
                param_obj = sensor.get("parameter") or {}
                param_name = (param_obj.get("name") or sensor_name).lower()
                sensor_id = str(sensor.get("id"))

                if "pm25" in param_name or param_name == "pm2.5":
                    if _is_newer_sensor(pm_sensors.get("pm25"), sensor_id):
                        pm_sensors["pm25"] = {"sensor_id": sensor_id, "units": "ug/m3"}
                elif "pm10" in param_name:
                    if _is_newer_sensor(pm_sensors.get("pm10"), sensor_id):
                        pm_sensors["pm10"] = {"sensor_id": sensor_id, "units": "ug/m3"}

            # Require at least one PM parameter
            if not pm_sensors:
                continue

            # Check recency if required and not running in offline mode
            dt_last = loc.get("datetimeLast", {})
            last_utc_str = dt_last.get("utc") if isinstance(dt_last, dict) else None

            if max_age_hours > 0 and not client.offline and last_utc_str:
                try:
                    last_dt = datetime.fromisoformat(last_utc_str.replace("Z", "+00:00"))
                    age_hours = (now_utc - last_dt).total_seconds() / 3600.0
                    if age_hours > max_age_hours:
                        continue
                except (ValueError, TypeError):
                    pass

            discovered.append(
                {
                    "station_id": loc_id,
                    "name": name,
                    "latitude": float(lat),
                    "longitude": float(lon),
                    "last_active_utc": last_utc_str or now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "sensors": pm_sensors,
                }
            )

        if client.offline or len(raw_locations) < 100:
            break
        page += 1

    logger.info(f"Discovered {len(discovered)} active stations with PM sensors")

    if output_file:
        out_path = Path(output_file)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        # Atomic write via temp file with exception cleanup (WR-12)
        tf = tempfile.NamedTemporaryFile("w", dir=str(out_path.parent), delete=False, encoding="utf-8")
        temp_name = tf.name
        try:
            json.dump(discovered, tf, indent=2)
            tf.flush()
            os.fsync(tf.fileno())
            tf.close()
            os.replace(temp_name, str(out_path))
        except Exception:
            if os.path.exists(temp_name):
                os.unlink(temp_name)
            raise
        logger.info(f"Station list committed to {out_path}")

    return discovered
