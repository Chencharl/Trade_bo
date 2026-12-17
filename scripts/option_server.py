"""Private, read-only market data and local alert preferences for the option planning page."""

import argparse
import json
import os
import sqlite3
import subprocess
import sys
import threading
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import option_chain as chain
import option_forward as study
import option_plans as op

PORT = 8786
ROOT = Path(__file__).resolve().parents[1]
HOME = Path.home() / "Library/Application Support/TradeBo/option-plans"
TITLES = dict(
    study="前向退出复核",
    chain="期权筛选",
    review="方向条件已触发，请检查合约报价",
    chase="已超出观察区间，不追价",
    stop="标的触及失效位，请复核卖出平仓",
    target="标的触及目标，请复核卖出平仓",
    time="达到持有时间上限，请复核退出",
    expiry="到期时间不足，请复核退出",
    expired="合约到期，请向券商核对状态",
    offline="行情缺失，无法判断价格条件",
)


def desktop(event):
    # Only enumerated names and static text. Never pass user data to a shell.
    message = event["symbol"] + " · " + TITLES[event["code"]]
    if event.get("at"):
        message += (
            datetime.fromisoformat(event["at"])
            .astimezone(op.ET)
            .strftime(" · %m-%d %H:%M ET")
        )
    if event["code"] == "study":
        contract = event["contract"]
        message += (
            f" · {contract['expiry']} ${contract['strike']:.2f} {event['side'].title()} · "
            + TITLES[event["reason"]]
        )
    if event["code"] == "chain":
        if event.get("contract"):
            contract = event["contract"]
            message += f" · {contract['expiry']} ${contract['strike']:.2f} {event['side'].title()} · 参考 ${contract['ask'] * 100:.2f}/张 · 请核对券商报价"
        else:
            message += (
                " · 无合格合约"
                if event["reason"] in ("filtered", "noExpiry")
                else " · 资料不足，跳过"
            )
    try:
        subprocess.run(
            [
                "/usr/bin/osascript",
                "-e",
                'display notification "'
                + message
                + '" with title "TradeBo · 期权观察"',
            ],
            timeout=3,
            capture_output=True,
            check=True,
        )
        return True
    except (OSError, subprocess.SubprocessError):
        return False


class Desk:
    def __init__(self, path):
        self.lock = threading.RLock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS local(k TEXT PRIMARY KEY, v TEXT NOT NULL)"
        )
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS event(id INTEGER PRIMARY KEY, key TEXT UNIQUE, v TEXT NOT NULL)"
        )
        study.init(self.db)
        self.exit_attempt = {}
        self.prices = {}
        self.chains = {}
        self.attempt = 0
        self.dailyAttempt = 0
        self.next_load = None
        self.last_tick = None
        self.failed = False

    def get(self, key, default):
        row = self.db.execute("SELECT v FROM local WHERE k=?", (key,)).fetchone()
        return json.loads(row[0]) if row else default

    def put(self, key, v):
        self.db.execute(
            "INSERT OR REPLACE INTO local VALUES (?,?)",
            (key, json.dumps(v, allow_nan=False)),
        )

    def prefs(self):
        return self.get("preferences", dict(desktop=False, muted=[], watches={}))

    def configure(self, body, now):
        with self.lock, self.db:
            pref = self.prefs()
            if set(body) == {"watch"}:
                w = op.validate_watch(body["watch"], op.timing(now), now)
                if w["symbol"] in pref["watches"]:
                    raise ValueError("watch exists")
                pref["watches"][w["symbol"]] = w
            elif set(body) == {"remove"} and body["remove"] in pref["watches"]:
                del pref["watches"][body["remove"]]
            elif (
                set(body) == {"desktop"}
                and type(body["desktop"]) is bool
                and sys.platform == "darwin"
            ):
                pref["desktop"] = body["desktop"]
            elif (
                set(body) == {"symbol", "muted"}
                and body["symbol"] in op.SYMBOLS
                and type(body["muted"]) is bool
            ):
                muted = set(pref["muted"])
                (muted.add if body["muted"] else muted.discard)(body["symbol"])
                pref["muted"] = sorted(muted)
            else:
                raise ValueError("setting")
            self.put("preferences", pref)

    def emit(self, events, now, c, s, side, code, quote=None, watch=None, report=None):
        if s not in op.SYMBOLS or code not in op.CODES:
            raise ValueError("alert")
        # One alert per reason and session. A saved exit persists until cleared.
        key = "|".join([watch["created"] if watch else c["day"], s, code])
        item = dict(
            symbol=s,
            side=side,
            code=code,
            day=c["day"],
            time=now.isoformat(),
            price=quote["price"] if quote else None,
            at=quote["at"] if quote else None,
        )
        if code == "study":
            first, reason = report
            item.update(
                reason=reason,
                contract={k: first[k] for k in ("expiry", "strike", "occ")},
            )
            key += "|" + first["occ"] + "|" + reason + "|" + quote["at"]
        elif report:
            item.update(
                reason=report["reason"],
                readAt=report["readAt"],
                version=report["version"],
            )
            if report["eligible"]:
                first = report["rows"][0]
                item["contract"] = {
                    k: first[k] for k in ("expiry", "strike", "occ", "ask")
                }
                key += "|" + first["occ"]
            else:
                key += (
                    "|skip"
                    if report["reason"] in ("filtered", "noExpiry")
                    else "|unknown"
                )
        cursor = self.db.execute(
            "INSERT OR IGNORE INTO event(key,v) VALUES(?,?)", (key, json.dumps(item))
        )
        if cursor.rowcount:
            events.append(item)

    def snapshot(self, now, events=None):
        with self.lock:
            c = op.timing(now)
            pref = self.prefs()
            plans = self.get(op.VERSION + ":" + c["day"], {})
            due = c["due"]
            fresh = due and now < due + op.FRESH
            data = []
            for s in op.SYMBOLS:
                p = plans.get(s)
                saved = pref["watches"].get(s)
                q = self.prices.get(s)
                recent = (
                    q
                    if q
                    and due
                    and q["at"] == due.isoformat()
                    and datetime.fromisoformat(q["received"]) <= now
                    else None
                )
                code = (
                    "unavailable" if not p else op.entry(p, recent and recent["price"])
                )
                if (
                    s in study.FUNDS
                    and c["day"] >= study.START
                    and p
                    and due
                    and p.get("loaded")
                    and datetime.fromisoformat(p["loaded"]) > due
                ):
                    code = "pending"
                if c["phase"] == "open" and due and not recent:
                    code = "pending" if fresh else "missing"
                if c["phase"] == "settling":
                    code = "settling"
                condition = saved and op.exit_review(saved, c, now, recent)
                report = None
                if (
                    p
                    and p["side"]
                    and not saved
                    and s not in pref["muted"]
                    and (c["phase"] == "upcoming" or code == "review")
                ):
                    candidate = self.chains.get(s)
                    if chain.usable(candidate, now, c, p["side"], recent):
                        report = candidate
                reason = saved and (
                    condition
                    if condition == "expired"
                    else saved.get("alert") or condition
                )
                if events is not None:
                    study.record_bar(self.db, c, s, p, recent, now)
                    if reason and reason != saved.get("alert"):
                        saved["alert"] = reason
                        self.put("preferences", pref)
                        self.emit(
                            events, now, c, s, saved["side"], reason, recent, saved
                        )
                    elif (
                        not saved
                        and s not in pref["muted"]
                        and code in ("review", "chase")
                    ):
                        self.emit(events, now, c, s, p["side"], code, recent)
                        if report and report["mode"] == "trigger":
                            self.emit(
                                events,
                                now,
                                c,
                                s,
                                p["side"],
                                "chain",
                                recent,
                                report=report,
                            )
                    if (
                        code == "missing"
                        and not reason
                        and (saved or s not in pref["muted"])
                    ):
                        self.emit(events, now, c, s, None, "offline")
                data.append(
                    dict(
                        symbol=s,
                        plan=p,
                        bar=recent,
                        status=code,
                        exit=reason,
                        chain=report,
                    )
                )
            if events is not None:
                for plan, initial, end in study.finish(self.db, c, now, self.prices):
                    symbol = plan["symbol"]
                    if symbol not in pref["muted"]:
                        self.emit(
                            events,
                            now,
                            c,
                            symbol,
                            plan["side"],
                            "study",
                            end["bar"] or {"at": end["at"], "price": None},
                            report=(initial, end["reason"]),
                        )
            inbox = [
                dict(**json.loads(body), id=i)
                for i, body in self.db.execute(
                    "SELECT id,v FROM event ORDER BY id DESC LIMIT 60"
                )
            ]
            return dict(
                version=op.VERSION,
                day=c["day"],
                asOf=c["days"][-1],
                now=now.isoformat(),
                start=c["start"].isoformat(),
                end=c["end"].isoformat(),
                phase=c["phase"],
                horizon=c["horizon"],
                reviewAt=op.review_deadline(c["horizon"][-1]).isoformat(),
                funds=data,
                preferences=pref,
                inbox=inbox,
                mac=sys.platform == "darwin",
                failed=self.failed,
                lastTick=self.last_tick,
                due=due.isoformat() if due else None,
            )

    def refresh(self, now, fetch=op.batch, clock=lambda: datetime.now(op.UTC)):
        c = op.timing(now)
        key = op.VERSION + ":" + c["day"]
        with self.lock:
            plans = self.get(key, {})
            missing = [s for s in op.SYMBOLS if s not in plans]
        if missing and (self.next_load is None or now >= self.next_load):
            received = fetch(missing, True, c, self.dailyAttempt)
            self.next_load = now + timedelta(minutes=2)
            self.dailyAttempt += 1
            for s, series in received.items():
                try:
                    plans[s] = dict(**op.plan(series), loaded=clock().isoformat())
                except ValueError:
                    continue
            with self.lock, self.db:
                self.put(key, plans)
                self.db.execute(
                    "DELETE FROM local WHERE k LIKE ? AND k < ?",
                    (
                        op.VERSION + ":%",
                        op.VERSION
                        + ":"
                        + (now.date() - timedelta(days=14)).isoformat(),
                    ),
                )
        due = c["due"]
        if due:
            with self.lock:
                for s, body in self.db.execute(
                    "SELECT symbol,bar FROM option_bar WHERE at=?", (due.isoformat(),)
                ):
                    self.prices[s] = json.loads(body)
        if due and due <= now < due + op.FRESH:
            pending = [
                s
                for s in op.SYMBOLS
                if self.prices.get(s, {}).get("at") != due.isoformat()
            ]
            if pending:
                quotes = fetch(pending, False, c, self.attempt)
                self.attempt += 1
                with self.lock:
                    self.prices.update(quotes)
        events = []
        with self.lock, self.db:
            at = clock()
            self.failed = False
            self.last_tick = at.isoformat()
            snapshot = self.snapshot(at, events)
        if snapshot["preferences"]["desktop"]:
            for event in events:
                if not desktop(event):
                    print("Desktop notification unavailable", flush=True)

    def exit_step(self, clock=lambda: datetime.now(op.UTC), lookup=study.read_exit):
        with self.lock:
            jobs = study.pending(self.db, clock())
        self.exit_attempt = {k: v for k, v in self.exit_attempt.items() if k in jobs}
        for key, refs in jobs.items():
            symbol, expiry, at = key
            now = clock()
            if now >= datetime.fromisoformat(at) + timedelta(
                seconds=150
            ) or now < self.exit_attempt.get(key, now):
                continue
            self.exit_attempt[key] = now + timedelta(seconds=18)
            quotes = lookup(symbol, expiry, refs, refs[0]["bar"], clock=clock)
            with self.lock, self.db:
                study.save_exit(self.db, refs, quotes, clock())

    def chain_step(self, clock=lambda: datetime.now(op.UTC), scan=chain.scan):
        # A slow options response must never delay the independent five-minute bar reader.
        board = self.snapshot(clock())
        for row in board["funds"]:
            s, p, bar = row["symbol"], row["plan"], row["bar"]
            pref = board["preferences"]
            if not p or not p["side"]:
                continue
            independent = (
                s in study.FUNDS
                and board["day"] >= study.START
                and board["phase"] == "open"
            )
            if not independent and (s in pref["watches"] or s in pref["muted"]):
                continue
            now = clock()
            c = op.timing(now)
            if board["day"] != c["day"] or board["phase"] != c["phase"]:
                break
            active = c["phase"] == "open"
            if active:
                if (
                    row["status"] != "review"
                    or not bar
                    or c["due"] is None
                    or c["due"].isoformat() != bar["at"]
                ):
                    continue
            elif c["phase"] != "upcoming":
                continue
            prev = row["chain"]
            if independent and not prev:
                with self.lock:
                    hidden = self.chains.get(s)
                    if chain.usable(hidden, now, c, p["side"], bar):
                        prev = hidden
            if prev:
                ok = prev["reason"] in (None, "filtered", "noExpiry")
                if ok and not active:
                    continue
                delay = (70 if ok else 40) if active else 600
                if now < datetime.fromisoformat(prev["readAt"]) + timedelta(
                    seconds=delay
                ):
                    continue
            report = scan(s, p["side"], c, bar, clock=clock)
            # Even a valid bar cannot justify a candidate if the ETF has since left its band.
            if (
                active
                and report["eligible"]
                and any(op.entry(p, v["price"]) != "review" for v in report["spots"])
            ):
                report.update(rows=[], eligible=0, reason="moved")
            raw = report.pop("_chain", [])
            with self.lock, self.db:
                at = clock()
                study.capture(self.db, c, s, p, bar, report, raw, at)
                if chain.usable(report, at, op.timing(at), p["side"], bar):
                    self.chains[s] = report

    def exit_loop(self):
        while True:
            try:
                self.exit_step()
            except Exception as exc:
                print("Exit review", type(exc).__name__, flush=True)
            threading.Event().wait(5)

    def chain_loop(self):
        while True:
            try:
                self.chain_step()
            except Exception as exc:
                print("Chain refresh", type(exc).__name__, flush=True)
            threading.Event().wait(5)

    def loop(self):
        while True:
            try:
                self.refresh(datetime.now(op.UTC))
            except Exception as exc:
                self.failed = True
                print("Option refresh", type(exc).__name__, flush=True)
            threading.Event().wait(15)


def handler(desk, dist):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def send(self, status, content, mime="application/json"):
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

        def local(self):
            host = f"127.0.0.1:{self.server.server_port}"
            return (
                self.headers.get("Host") == host
                and self.headers.get("Origin", "http://" + host) == "http://" + host
                and self.headers.get("Sec-Fetch-Site", "none")
                in ("none", "same-origin")
            )

        def do_GET(self):
            path = urlsplit(self.path).path
            # Accept a link to the app, never a cross-origin read of private data.
            if self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}" or (
                path != "/" and not self.local()
            ):
                return self.send(403, b"{}")
            if path.startswith("/api/options/evidence/"):
                key = path.rsplit("/", 1)[-1]
                if not key.isdigit() or len(key) > 12:
                    return self.send(404, b"{}")
                with desk.lock:
                    body = study.archive(desk.db, int(key))
                return self.send(200, body) if body else self.send(404, b"{}")
            if path == "/api/options":
                try:
                    with desk.lock:
                        now = datetime.now(op.UTC)
                        data = desk.snapshot(now)
                        data["forward"] = study.board(desk.db, now)
                    return self.send(200, json.dumps(data, allow_nan=False).encode())
                except Exception:
                    return self.send(503, b"{}")
            target = (
                dist / ("index.html" if path == "/" else path.lstrip("/"))
            ).resolve()
            kinds = {
                ".html": "text/html; charset=utf-8",
                ".css": "text/css",
                ".js": "text/javascript",
                ".woff2": "font/woff2",
                ".svg": "image/svg+xml",
                ".png": "image/png",
                ".ico": "image/x-icon",
                ".json": "application/json",
            }
            if (
                target.is_relative_to(dist)
                and target.is_file()
                and target.suffix in kinds
            ):
                return self.send(200, target.read_bytes(), kinds[target.suffix])
            return self.send(404, b"{}")

        def do_POST(self):
            if (
                not self.local()
                or self.path != "/api/options"
                or not self.headers.get("Origin")
                or self.headers.get("Content-Type") != "application/json"
                or self.headers.get("X-TradeBo") != "plan"
            ):
                return self.send(403, b"{}")
            try:
                n = int(self.headers["Content-Length"])
                if not 0 < n <= 2048:
                    raise ValueError("size")
                body = json.loads(self.rfile.read(n))
                if not isinstance(body, dict):
                    raise ValueError("object")
                desk.configure(body, datetime.now(op.UTC))
            except (TypeError, KeyError, ValueError, OverflowError):
                return self.send(400, b"{}")
            return self.send(200, b'{"ok":true}')

    return Handler


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=PORT)
    args = parser.parse_args()
    os.umask(0o077)
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    import yfinance as yf

    yf.set_tz_cache_location(str(HOME / "yahoo-cache"))
    desk = Desk(HOME / "watch.sqlite")
    with ThreadingHTTPServer(
        ("127.0.0.1", args.port), handler(desk, ROOT / "dist")
    ) as server:
        threading.Thread(target=desk.loop, daemon=True).start()
        threading.Thread(target=desk.chain_loop, daemon=True).start()
        threading.Thread(target=desk.exit_loop, daemon=True).start()
        server.serve_forever()
