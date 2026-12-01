import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))
from plugins.geofence_hub_validator.geo import is_wrong_hub_dispatch, resolve_hub
from plugins.pre_visit_alerts.engine import UpcomingVisit, select_actionable_alerts


def test_geofence_hub_resolution_and_mismatch():
    assert resolve_hub(37.785, -122.415) == "METRO - Downtown"
    mismatch, actual = is_wrong_hub_dispatch("METRO - Bayshore", 37.785, -122.415)
    assert mismatch is True and actual == "METRO - Downtown"


def test_pre_visit_alert_window_and_dedup():
    visits = [
        UpcomingVisit("ORD-1", "C-1", minutes_until_slot=45, requires_senior_tech=True),
        UpcomingVisit("ORD-2", "C-2", minutes_until_slot=45, requires_senior_tech=True),
        UpcomingVisit("ORD-3", "C-3", minutes_until_slot=180, requires_senior_tech=True),
    ]
    got = select_actionable_alerts(visits, already_alerted_orders={"ORD-2"}, lead_window_minutes=90)
    assert [v.order_id for v in got] == ["ORD-1"]


def test_android_tracker_package_is_clean():
    kt_files = list((REPO / "android-shell" / "app" / "src" / "main" / "java" / "org" / "fieldops" / "tracker").glob("*.kt"))
    assert len(kt_files) >= 5
    for kt in kt_files:
        assert "package org.fieldops.tracker" in kt.read_text(encoding="utf-8")
