"""Freeze VTI feature history through the last close before registration."""

from pathlib import Path

from exchange_calendars import get_calendar
from spy_forward_seed import make_seed
from spy_forward_source import market
from spy_study import save

END = "2026-12-02"


def build():
    cal = get_calendar("XNYS", start="2020-01-01", end=END)
    dates = [str(d.date()) for d in cal.sessions]
    rows, sources = [], []
    for days in (dates[:-1], dates[-1:]):
        bars, receipt = market(days[0], days[-1], days, "VTI")
        if any(bars[d][2] is None for d in days):
            raise ValueError("Incomplete VTI close history")
        rows.extend(bars[d] for d in days)
        sources.append(receipt)
    return dict(
        **make_seed(rows),
        symbol="VTI",
        first=dates[0],
        sessions=len(rows),
        sources=sources,
    )


if __name__ == "__main__":
    save(
        Path(__file__).resolve().parents[1] / "research/vti-forward-seed.json", build()
    )
