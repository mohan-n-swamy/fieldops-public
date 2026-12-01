"""Pre-visit senior-specialist alert engine: flags upcoming visits with prior special-care history and deduplicates dispatch alerts."""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class UpcomingVisit:
    order_id: str
    customer_id: str
    minutes_until_slot: int
    requires_senior_tech: bool


def select_actionable_alerts(
    visits: list[UpcomingVisit],
    already_alerted_orders: set[str],
    lead_window_minutes: int = 90,
) -> list[UpcomingVisit]:
    out = []
    for v in visits:
        if not v.requires_senior_tech:
            continue
        if v.order_id in already_alerted_orders:
            continue
        if 0 <= v.minutes_until_slot <= lead_window_minutes:
            out.append(v)
    return out
