"""Ray-cast point-in-polygon geofence hub validator for field dispatch verification."""
from __future__ import annotations

import json
import re
from pathlib import Path

ZONES_PATH = Path(__file__).parent / "data" / "hub_zones.json"


def point_in_polygon(lat: float, lon: float, polygon: list[list[float]]) -> bool:
    """Deterministic ray-cast point-in-polygon check (`polygon = [[lat, lon], ...]`)."""
    inside = False
    n = len(polygon)
    j = n - 1
    for i in range(n):
        xi, yi = polygon[i]
        xj, yj = polygon[j]
        if ((yi > lon) != (yj > lon)) and (lat < (xj - xi) * (lon - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def resolve_hub(lat: float, lon: float, zones: list[dict] | None = None) -> str | None:
    zones = zones if zones is not None else json.loads(ZONES_PATH.read_text(encoding="utf-8"))
    for z in zones:
        if point_in_polygon(lat, lon, z["polygon"]):
            return z["hub"]
    return None


def is_wrong_hub_dispatch(assigned_hub: str, lat: float, lon: float, zones: list[dict] | None = None) -> tuple[bool, str | None]:
    actual = resolve_hub(lat, lon, zones)
    if actual is None:
        return False, None
    norm = lambda s: re.sub(r"\s+", " ", s.strip().lower())
    return norm(actual) != norm(assigned_hub), actual
