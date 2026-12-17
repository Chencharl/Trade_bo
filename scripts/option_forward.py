"""Prospective ETF option observations, never orders, positions or fills."""

import itertools
import json
import math
import zlib
from datetime import date, datetime, timedelta
from functools import lru_cache
from statistics import NormalDist

import option_chain as chain
import option_plans as op

VERSION = "etf-option-forward-1"
START = "2026-12-18"
FUNDS = ("XLE", "XLF", "IWM")
dt = datetime.fromisoformat
cdf = NormalDist().cdf


def value(side, strike, spot, years, iv):
    width = iv * math.sqrt(years)
    z = math.log(spot / strike) / width + width / 2
    call = spot * cdf(z) - strike * cdf(z - width)
    return call if side == "call" else call + strike - spot


def attribute(side, a, b):
    """Split a theoretical move symmetrically. Reconcile to observed midpoints, then spread."""
    if a["occ"] != b["occ"] or dt(b["spotAt"]) <= dt(a["spotAt"]):
        raise ValueError("unmatched observations")
    expiry = a["expiry"]
    end = op.calendar(int(expiry[:4])).session_close(expiry).to_pydatetime()

    def state(q):
        return [
            q["spot"],
            (end - dt(q["spotAt"])).total_seconds() / (365 * 86400),
            q["iv"],
        ]

    start, finish = state(a), state(b)
    parts = [0.0, 0.0, 0.0]
    for path in itertools.permutations(range(3)):
        current = start.copy()
        before = value(side, a["strike"], *current)
        for i in path:
            current[i] = finish[i]
            after = value(side, a["strike"], *current)
            parts[i] += (after - before) * 100 / 6
            before = after
    mid = 50 * ((b["ask"] + b["bid"]) - (a["ask"] + a["bid"]))
    spread = -50 * ((a["ask"] - a["bid"]) + (b["ask"] - b["bid"]))
    return {
        "direction": parts[0],
        "time": parts[1],
        "iv": parts[2],
        "residual": mid - sum(parts),
        "spread": spread,
        "mid": mid,
        "quoteChange": 100 * (b["bid"] - a["ask"]),
    }


def read_exit(symbol, expiry, refs, bar, *, clock, provider=chain.ticker):
    """One expiry request for every overlapping study. Never substitute a nearby strike."""
    try:
        mark = dt(bar["at"])
        data = provider(symbol).option_chain(expiry)
        read = clock()
        meta = data.underlying
        origin = datetime.fromtimestamp(meta["regularMarketTime"], op.UTC)
        spot = chain.number(meta["regularMarketPrice"])
        if (
            meta.get("symbol") != symbol
            or meta.get("quoteType") != "ETF"
            or meta.get("currency") != "USD"
            or not spot
            or spot <= 0
            or not mark <= origin <= read < mark + timedelta(seconds=150)
            or read - origin >= chain.LIFETIME
            or abs(spot / bar["price"] - 1) > 0.005
        ):
            return {}
        out = {}
        for side in {r["side"] for r in refs}:
            table = data.puts if side == "put" else data.calls
            items = table.to_dict("records")
            for occ in {r["occ"] for r in refs if r["side"] == side}:
                matches = [r for r in items if r.get("contractSymbol") == occ]
                if len(matches) != 1:
                    continue
                q = chain.parse(
                    matches[0],
                    symbol,
                    side,
                    date.fromisoformat(expiry),
                    spot,
                    origin,
                    read,
                    True,
                    near=False,
                )
                if q and "trade" not in q["issues"]:
                    out[occ] = {**q, "readAt": read.isoformat()}
        return out
    except Exception:  # noqa: BLE001 - provider exceptions can contain secrets
        return {}


def init(db):
    db.executescript("""
      CREATE TABLE IF NOT EXISTS option_bar(
        symbol TEXT, at TEXT, bar TEXT NOT NULL, PRIMARY KEY(symbol,at));
      CREATE INDEX IF NOT EXISTS option_by_time ON option_bar(at);
      CREATE TABLE IF NOT EXISTS option_signal(
        symbol TEXT, at TEXT, plan TEXT NOT NULL, ending TEXT, PRIMARY KEY(symbol,at));
      CREATE TABLE IF NOT EXISTS option_snapshot(
        id INTEGER PRIMARY KEY, symbol TEXT, at TEXT, read_at TEXT, reason TEXT, body BLOB,
        UNIQUE(symbol,at,read_at));
      CREATE INDEX IF NOT EXISTS option_by_signal ON option_snapshot(symbol,at,id);
      CREATE TABLE IF NOT EXISTS option_pick(
        id INTEGER PRIMARY KEY, symbol TEXT, at TEXT, occ TEXT, snapshot INTEGER,
        initial TEXT, final TEXT, UNIQUE(symbol,at,occ));
      CREATE INDEX IF NOT EXISTS option_live ON option_signal(ending) WHERE ending IS NULL;
    """)


def encode(data):
    return json.dumps(data, allow_nan=False, separators=(",", ":"))


def record_bar(db, c, s, p, bar, now):
    if (
        not bar
        or s not in FUNDS
        or c["day"] < START
        or c["phase"] != "open"
        or not c["due"]
    ):
        return
    mark = c["due"]
    if not (
        dt(bar["at"]) == mark
        and mark <= dt(bar["received"]) < mark + op.FRESH
        and dt(bar["received"]) <= now
    ):
        return
    db.execute(
        "INSERT OR IGNORE INTO option_bar VALUES(?,?,?)", (s, bar["at"], encode(bar))
    )
    if not p or op.entry(p, bar["price"]) != "review":
        return
    # A reloaded process must not attach a changed bar or a late-built plan to this trigger.
    if p.get("loaded") and dt(p["loaded"]) > mark:
        return
    original = db.execute(
        "SELECT bar FROM option_bar WHERE symbol=? AND at=?", (s, bar["at"])
    ).fetchone()
    if json.loads(original[0])["price"] != bar["price"]:
        return
    info = {
        "version": VERSION,
        "watchVersion": op.VERSION,
        "chainVersion": chain.VERSION,
        "symbol": s,
        "bar": json.loads(original[0]),
        "day": c["day"],
        "side": p["side"],
        "levels": p["levels"][p["side"]],
        "deadline": op.review_deadline(c["horizon"][-1]).isoformat(),
        "reviewDay": c["horizon"][-1],
        "loaded": p.get("loaded"),
        "asOf": c["days"][-1],
        "inputs": {
            k: p[k] for k in ("atr", "ma20", "ma50", "close", "series") if k in p
        },
    }
    db.execute(
        "INSERT OR IGNORE INTO option_signal(symbol,at,plan) VALUES(?,?,?)",
        (s, bar["at"], encode(info)),
    )


def capture(db, c, s, p, bar, report, raw, now):
    if s not in FUNDS or not bar or c["day"] < START or report["mode"] != "trigger":
        return
    record_bar(db, c, s, p, bar, now)
    row = db.execute(
        "SELECT plan FROM option_signal WHERE symbol=? AND at=?", (s, bar["at"])
    ).fetchone()
    if not row:
        return
    plan = json.loads(row[0])
    if (
        plan["bar"]["price"] != bar["price"]
        or plan["side"] != report["side"]
        or report["barAt"] != bar["at"]
        or report["symbol"] != s
        or report["day"] != plan["day"]
    ):
        return
    reason = report["reason"]
    if not chain.usable(report, now, op.timing(now), p["side"], bar):
        reason = "stale"
    if not reason and (not raw or sum(len(x["rows"]) for x in raw) != report["count"]):
        reason = "incomplete"
    payload = {
        "plan": plan,
        "screen": report,
        "chain": raw,
        "status": reason or "selected",
        "source": "Yahoo Finance via yfinance",
    }
    cursor = db.execute(
        "INSERT OR IGNORE INTO option_snapshot(symbol,at,read_at,reason,body) VALUES(?,?,?,?,?)",
        (
            s,
            bar["at"],
            report["readAt"],
            reason,
            zlib.compress(encode(payload).encode()),
        ),
    )
    if not cursor.rowcount or reason or not report["eligible"]:
        return
    first = report["rows"][0]
    db.execute(
        "INSERT OR IGNORE INTO option_pick(symbol,at,occ,snapshot,initial) VALUES(?,?,?,?,?)",
        (
            s,
            bar["at"],
            first["occ"],
            cursor.lastrowid,
            encode({**first, "readAt": report["readAt"]}),
        ),
    )


def archive(db, i):
    row = db.execute("SELECT body FROM option_snapshot WHERE id=?", (i,)).fetchone()
    return zlib.decompress(row[0]) if row else None


@lru_cache(maxsize=256)
def session_bounds(day):
    cal = op.calendar(int(day[:4]))
    return cal.session_open(day).to_pydatetime(), cal.session_close(day).to_pydatetime()


def expected(start, end):
    """Regular five-minute checkpoints strictly after start through end, excluding closing bells."""
    cal = op.calendar(start.year)
    n = 0
    for d in cal.sessions_in_range(start.date().isoformat(), end.date().isoformat()):
        opening, closing = session_bounds(d.date().isoformat())
        n += max(0, (min(end, closing - op.FIVE) - max(start, opening)) // op.FIVE)
    return n


def finish(db, c, now, prices):
    exits = []
    live = db.execute("SELECT plan FROM option_signal WHERE ending IS NULL").fetchall()
    for (body,) in live:
        plan = json.loads(body)
        s = plan["symbol"]
        mark = c["due"]
        bar = prices.get(s)
        if not (
            bar
            and mark
            and dt(bar["at"]) == mark
            and mark > dt(plan["bar"]["at"])
            and mark <= dt(bar["received"]) <= now
            and dt(bar["received"]) < mark + op.FRESH
        ):
            bar = None
        # Even a rejected chain has a testable direction. All ranked expiries start at
        # 30+ DTE, beyond the 14-day guard throughout the five-session study.
        code = (
            "time"
            if now >= dt(plan["deadline"])
            else (
                op.exit_level(plan["side"], plan["levels"], bar["price"])
                if bar
                else None
            )
        )

        if not code:
            continue
        deadline = dt(plan["deadline"])
        # A Mac waking up late cannot substitute a later price for the scheduled exit.
        if now >= deadline:
            mark = deadline
            code = "time"
            if not bar or dt(bar["at"]) != mark:
                if now < deadline + op.FRESH:
                    continue
                bar = None
        n = expected(dt(plan["bar"]["at"]), mark)
        seen = db.execute(
            "SELECT count(*) FROM option_bar WHERE symbol=? AND at>? AND at<=?",
            (s, plan["bar"]["at"], mark.isoformat()),
        ).fetchone()[0]
        end = {
            "at": mark.isoformat(),
            "seenAt": now.isoformat(),
            "bar": bar,
            "reason": code,
            "gaps": max(0, n - seen),
            "expected": n,
        }
        db.execute(
            "UPDATE option_signal SET ending=? WHERE symbol=? AND at=? AND ending IS NULL",
            (encode(end), s, plan["bar"]["at"]),
        )
        for (initial,) in db.execute(
            "SELECT initial FROM option_pick WHERE symbol=? AND at=?",
            (s, plan["bar"]["at"]),
        ):
            exits.append((plan, json.loads(initial), end))
    return exits


def pending(db, now):
    jobs = {}
    rows = db.execute(
        """SELECT p.id,p.symbol,p.occ,p.initial,s.ending,s.plan FROM option_pick p
        JOIN option_signal s USING(symbol,at) WHERE s.ending IS NOT NULL AND p.final IS NULL
        AND json_extract(s.ending,'$.at')>?""",
        ((now - timedelta(seconds=150)).isoformat(),),
    )
    for i, s, occ, initial, ending, body in rows:
        end = json.loads(ending)
        if not end["bar"] or dt(end["at"]) > now:
            continue
        key = (s, json.loads(initial)["expiry"], end["at"])
        jobs.setdefault(key, []).append(
            {"id": i, "occ": occ, "side": json.loads(body)["side"], "bar": end["bar"]}
        )
    return jobs


def save_exit(db, refs, quotes, now):
    for ref in refs:
        q = quotes.get(ref["occ"])
        if not q or q["occ"] != ref["occ"]:
            continue
        at = dt(ref["bar"]["at"])
        if (
            not at
            <= dt(q["spotAt"])
            <= dt(q["readAt"])
            <= now
            < at + timedelta(seconds=150)
        ):
            continue
        db.execute(
            "UPDATE option_pick SET final=? WHERE id=? AND final IS NULL",
            (encode(q), ref["id"]),
        )


@lru_cache(maxsize=4096)
def _parts(side, initial, final):
    # These endpoint receipts are immutable. Polling the local page need not reprice them.
    return attribute(side, json.loads(initial), json.loads(final))


def board(db, now):
    signals = []
    rows = db.execute("""SELECT s.plan,p.id,p.initial,s.ending,p.final,p.snapshot,
            (SELECT id FROM option_snapshot x WHERE x.symbol=s.symbol AND x.at=s.at ORDER BY x.id DESC LIMIT 1)
        FROM option_signal s LEFT JOIN option_pick p USING(symbol,at) ORDER BY s.at DESC,s.symbol,p.id""")
    for body, i, initial, ending, final, snap, last in rows:
        plan = json.loads(body)
        plan.pop("inputs", None)
        a = json.loads(initial) if initial else None
        b = json.loads(final) if final else None
        end = json.loads(ending) if ending else None
        reason = None
        if not i:
            reason = (
                db.execute(
                    "SELECT reason FROM option_snapshot WHERE id=?", (last,)
                ).fetchone()[0]
                if last
                else ("pending" if now < dt(plan["bar"]["at"]) + op.FIVE else "missing")
            )
        movement = None
        if end and end["bar"]:
            movement = (end["bar"]["price"] / plan["bar"]["price"] - 1) * 100
        signals.append(
            {
                **plan,
                "id": i,
                "snapshot": snap or last,
                "reason": reason,
                "initial": a,
                "ending": end,
                "final": b,
                "change": movement,
                "parts": _parts(plan["side"], initial, final) if b else None,
            }
        )
    c = op.timing(now)
    day = c["days"][-1] if c["phase"] == "upcoming" else c["day"]
    coverage = None
    if day >= START:
        opening, closing = session_bounds(day)
        n = (min(now, closing - op.FIVE) - opening) // op.FIVE
        seen = dict(
            db.execute(
                "SELECT symbol,count(*) FROM option_bar WHERE at>? AND at<? GROUP BY symbol",
                (opening.isoformat(), closing.isoformat()),
            )
        )
        coverage = {"day": day, "due": max(0, n), "seen": seen}
    return {
        "version": VERSION,
        "start": START,
        "symbols": FUNDS,
        "signals": signals,
        "coverage": coverage,
    }
