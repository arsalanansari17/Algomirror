#!/usr/bin/env python
"""The evening filler: what it plans, when it may run, and how it stops.

Only the broker call, the clock and the sleep are faked; planning, the window
and the store run for real on an in-memory SQLite.
"""
import os
import sys
from datetime import date, datetime

import pytest
from flask import Flask

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import db
from app.models import DailyClose, PriceSymbol
from app.utils import price_filler, price_store

IST = price_filler.IST
FRI = date(2026, 11, 13)
# Friday 15:50 IST, inside the window
NOW = IST.localize(datetime(2026, 11, 13, 15, 50))
START, END = date(2026, 11, 2), date(2026, 11, 6)
BARS = {date(2026, 11, 3): 100.5, date(2026, 11, 4): 101.5}


@pytest.fixture()
def app():
    app = Flask(__name__)
    app.config.update(SQLALCHEMY_DATABASE_URI="sqlite://", SQLALCHEMY_TRACK_MODIFICATIONS=False)
    db.init_app(app)
    with app.app_context():
        db.metadata.create_all(db.engine, tables=[DailyClose.__table__, PriceSymbol.__table__])
        yield app
        db.session.remove()


class Fetcher:
    """Answers per symbol from a dict of (status, payload); records every call."""

    def __init__(self, answers=None, default=("ok", BARS)):
        self.answers = answers or {}
        self.default = default
        self.calls = []

    def __call__(self, symbol, exchange, start, end):
        self.calls.append((symbol, exchange, start, end))
        return self.answers.get(symbol, self.default)


def _run(fetcher, now=NOW, force=False):
    sleeps = []
    summary = price_filler.run(fetcher, now_fn=lambda: now, sleep=sleeps.append, force=force)
    return summary, sleeps


def _wish(symbol, start=START, end=END):
    price_store.record_ask(symbol, "NSE", start, end)


# --- window ----------------------------------------------------------------


def test_window_is_a_weekday_after_the_close_and_before_the_vm_stops():
    assert price_filler.in_window(IST.localize(datetime(2026, 11, 13, 15, 40)))
    assert price_filler.in_window(IST.localize(datetime(2026, 11, 13, 16, 9)))
    assert not price_filler.in_window(IST.localize(datetime(2026, 11, 13, 15, 39)))
    assert not price_filler.in_window(IST.localize(datetime(2026, 11, 13, 16, 10)))
    assert not price_filler.in_window(IST.localize(datetime(2026, 11, 14, 15, 50)))  # Saturday
    assert not price_filler.in_window(IST.localize(datetime(2026, 11, 13, 9, 30)))  # trading
    # the short pass before the open (yesterday's bar made final), never once trading starts
    assert price_filler.in_window(IST.localize(datetime(2026, 11, 13, 9, 0)))
    assert price_filler.in_window(IST.localize(datetime(2026, 11, 13, 9, 11)))
    assert not price_filler.in_window(IST.localize(datetime(2026, 11, 13, 9, 12)))
    assert not price_filler.in_window(IST.localize(datetime(2026, 11, 13, 8, 59)))
    assert not price_filler.in_window(IST.localize(datetime(2026, 11, 14, 9, 5)))  # Saturday


def test_outside_the_window_nothing_is_fetched(app):
    _wish("ABC")
    fetcher = Fetcher()

    summary, _ = _run(fetcher, now=IST.localize(datetime(2026, 11, 13, 11, 0)))

    assert fetcher.calls == []
    assert summary["stopped"] == "outside the window"


def test_force_runs_outside_the_window_for_a_manual_backfill(app):
    _wish("ABC")
    fetcher = Fetcher()

    summary, _ = _run(fetcher, now=IST.localize(datetime(2026, 11, 14, 11, 0)), force=True)

    assert len(fetcher.calls) == 1
    assert summary["ok"] == 1


def test_the_run_stops_when_the_window_closes_mid_way(app):
    for symbol in ("A", "B", "C"):
        _wish(symbol)
    clock = iter(
        [
            NOW,  # entry check
            NOW,  # work date
            NOW,  # before A
            NOW,  # before B
            IST.localize(datetime(2026, 11, 13, 16, 10)),  # before C: closed
        ]
    )
    fetcher = Fetcher()

    summary = price_filler.run(fetcher, now_fn=lambda: next(clock), sleep=lambda s: None)

    assert [c[0] for c in fetcher.calls] == ["A", "B"]
    assert summary["stopped"] == "window closed"
    assert summary["left"] == 1


# --- what gets fetched -----------------------------------------------------


def test_a_wish_is_fetched_and_stored_then_not_fetched_again(app):
    _wish("ABC")
    fetcher = Fetcher()

    summary, sleeps = _run(fetcher)

    assert fetcher.calls == [("ABC", "NSE", START, END)]
    assert summary["ok"] == 1
    assert [b["close"] for b in price_store.get_bars("ABC", "NSE", START, END)] == [100.5, 101.5]
    assert sleeps == [price_filler.PAUSE_SECONDS]
    assert price_store.pending_wishes() == []

    again = Fetcher()
    _run(again)
    assert again.calls == []


def test_a_wish_for_an_earlier_start_fetches_the_whole_wanted_span(app):
    price_store.upsert_closes("ABC", "NSE", BARS, date(2026, 11, 2), date(2026, 11, 6))
    _wish("ABC", start=date(2026, 10, 1), end=date(2026, 11, 6))
    fetcher = Fetcher()

    _run(fetcher)

    assert fetcher.calls == [("ABC", "NSE", date(2026, 10, 1), date(2026, 11, 6))]


def test_a_wish_for_a_later_end_fetches_only_the_tail(app):
    price_store.upsert_closes("ABC", "NSE", BARS, date(2026, 11, 2), date(2026, 11, 6))
    _wish("ABC", start=date(2026, 11, 2), end=date(2026, 11, 20))
    fetcher = Fetcher()

    _run(fetcher)

    # the wish asks past Friday (the run's day): a run never claims a day that has not finished
    assert fetcher.calls == [("ABC", "NSE", date(2026, 11, 2), FRI)]


def test_an_open_position_gets_a_daily_top_up_but_a_closed_one_does_not(app):
    # both fully covered up to Thursday; OPEN is still asked about up to today, CLOSED only to its exit
    for symbol in ("OPEN", "CLOSED"):
        price_store.upsert_closes(symbol, "NSE", BARS, date(2026, 11, 2), date(2026, 11, 12))
    price_store.record_ask("OPEN", "NSE", date(2026, 11, 2), FRI)
    price_store.record_ask("CLOSED", "NSE", date(2026, 11, 2), date(2026, 11, 6))
    fetcher = Fetcher()

    _run(fetcher)

    assert fetcher.calls == [("OPEN", "NSE", date(2026, 11, 7), FRI)]


def test_a_held_symbol_is_topped_up_to_today_even_if_nobody_asked_since(app):
    # 2026-11-17/19: covered and last asked up to Tuesday, nobody opened a page on
    # Wednesday or Thursday; the Thursday run must still fetch through Thursday.
    tue, thu = date(2026, 11, 17), date(2026, 11, 19)
    price_store.upsert_closes("HELD", "NSE", BARS, date(2026, 11, 2), tue)
    price_store.record_ask("HELD", "NSE", date(2026, 11, 2), tue)
    fetcher = Fetcher()

    _run(fetcher, now=IST.localize(datetime(2026, 11, 19, 15, 50)))

    assert fetcher.calls == [("HELD", "NSE", date(2026, 11, 12), thu)]


def test_a_symbol_nobody_asks_about_any_more_is_not_topped_up(app):
    price_store.upsert_closes("OLD", "NSE", BARS, date(2026, 11, 2), date(2026, 11, 6))
    price_store.record_ask("OLD", "NSE", date(2026, 11, 2), date(2026, 11, 6))
    fetcher = Fetcher()

    _run(fetcher)

    assert fetcher.calls == []


def test_wishes_come_before_top_ups_and_each_symbol_is_fetched_once(app):
    price_store.upsert_closes("OPEN", "NSE", BARS, date(2026, 11, 2), date(2026, 11, 12))
    price_store.record_ask("OPEN", "NSE", date(2026, 11, 2), FRI)
    _wish("NEW")
    fetcher = Fetcher()

    _run(fetcher)

    assert [c[0] for c in fetcher.calls] == ["NEW", "OPEN"]


# --- how it ends -----------------------------------------------------------


def test_an_unknown_instrument_is_marked_no_data_and_not_retried(app):
    _wish("HEG")
    fetcher = Fetcher({"HEG": ("no_data", "symbol not found")})

    summary, _ = _run(fetcher)

    assert summary["no_data"] == 1
    assert price_store.get_symbol("HEG", "NSE").status == "no_data"
    assert price_store.get_symbol("HEG", "NSE").note == "symbol not found"
    again = Fetcher()
    _run(again)
    assert again.calls == []


def test_an_empty_answer_for_a_never_stored_symbol_is_no_data(app):
    _wish("NEW", start=date(2026, 1, 1), end=END)

    summary, _ = _run(Fetcher(default=("ok", {})))

    assert summary["no_data"] == 1
    assert price_store.get_symbol("NEW", "NSE").status == "no_data"


def test_an_empty_answer_for_a_stored_symbol_changes_nothing_and_is_retried(app):
    price_store.upsert_closes("HELD", "NSE", BARS, START, date(2026, 11, 12))
    price_store.record_ask("HELD", "NSE", START, FRI)

    summary, _ = _run(Fetcher(default=("ok", {})))

    held = price_store.get_symbol("HELD", "NSE")
    assert summary["errors"] == 1 and summary["no_data"] == 0
    assert held.status == "ok" and held.covered_to == date(2026, 11, 12)  # not extended, not retired
    retry = Fetcher()
    _run(retry)
    assert len(retry.calls) == 1  # tried again next time


def test_a_failing_source_stops_the_run_after_a_few_failures(app):
    for index in range(10):
        _wish(f"S{index:02d}")
    fetcher = Fetcher(default=("error", "http 500"))

    summary, _ = _run(fetcher)

    assert len(fetcher.calls) == price_filler.MAX_CONSECUTIVE_FAILURES
    assert summary["stopped"] == "source keeps failing"
    assert summary["errors"] == price_filler.MAX_CONSECUTIVE_FAILURES
    assert summary["left"] == 10 - price_filler.MAX_CONSECUTIVE_FAILURES
    assert len(price_store.pending_wishes()) == 10  # nothing lost; tomorrow tries again


def test_an_isolated_failure_does_not_stop_the_run(app):
    for symbol in ("A", "B", "C"):
        _wish(symbol)
    fetcher = Fetcher({"B": ("error", "http 500")})

    summary, _ = _run(fetcher)

    assert summary["ok"] == 2 and summary["errors"] == 1 and summary["stopped"] is None
    assert [p.symbol for p in price_store.pending_wishes()] == ["B"]


def test_a_second_run_at_the_same_time_does_nothing(app):
    _wish("ABC")
    assert price_filler._run_lock.acquire(blocking=False)
    try:
        summary, _ = _run(Fetcher())
    finally:
        price_filler._run_lock.release()

    assert summary["stopped"] == "already running"


# --- the fetcher -----------------------------------------------------------


class _Resp:
    def __init__(self, status_code, body):
        self.status_code = status_code
        self._body = body

    def json(self):
        return self._body


class _Account:
    host_url = "https://primary.example/"

    def get_api_key(self):
        return "secret-key"


def _fetch_with(monkeypatch, response=None, error=None):
    posted = []

    def fake_post(url, json=None, timeout=None):
        posted.append({"url": url, "json": json, "timeout": timeout})
        if error:
            raise error
        return response

    monkeypatch.setattr(price_filler.httpx, "post", fake_post)
    return price_filler.make_fetcher(_Account()), posted


def test_the_fetcher_posts_to_the_accounts_history_and_reads_the_bars(monkeypatch):
    bars = [{"timestamp": 1793664000, "close": 100.5}, {"timestamp": 1793750400, "close": 101.5}]
    fetch, posted = _fetch_with(monkeypatch, _Resp(200, {"status": "success", "data": bars}))

    status, closes = fetch("ABC", "NSE", START, END)

    assert (status, closes) == ("ok", {date(2026, 11, 3): 100.5, date(2026, 11, 4): 101.5})
    assert posted[0]["url"] == "https://primary.example/api/v1/history"
    assert posted[0]["json"]["interval"] == "D"
    assert posted[0]["json"]["start_date"] == "2026-11-02"
    assert posted[0]["timeout"] == price_filler.REQUEST_TIMEOUT_SECONDS


def test_the_fetcher_tells_an_unknown_symbol_from_a_broker_failure(monkeypatch):
    fetch, _ = _fetch_with(
        monkeypatch, _Resp(400, {"status": "error", "message": "Symbol 'HEG' not found for exchange 'NSE'."})
    )
    assert fetch("HEG", "NSE", START, END)[0] == "no_data"

    fetch, _ = _fetch_with(monkeypatch, _Resp(500, {"status": "error", "message": "boom"}))
    assert fetch("ABC", "NSE", START, END)[0] == "error"

    fetch, _ = _fetch_with(monkeypatch, error=TimeoutError("slow"))
    assert fetch("ABC", "NSE", START, END) == ("error", "TimeoutError")


def test_the_api_key_is_never_in_what_the_fetcher_returns(monkeypatch):
    fetch, _ = _fetch_with(monkeypatch, error=RuntimeError("secret-key leaked here"))

    assert "secret-key" not in str(fetch("ABC", "NSE", START, END))


def test_last_final_session_is_today_only_after_the_evening_window_opens():
    ls = price_filler.last_final_session
    assert ls(IST.localize(datetime(2026, 11, 24, 9, 3))) == date(2026, 11, 23)     # Tuesday morning
    assert ls(IST.localize(datetime(2026, 11, 24, 0, 40))) == date(2026, 11, 23)    # just after midnight
    assert ls(IST.localize(datetime(2026, 11, 24, 15, 45))) == date(2026, 11, 24)   # evening run
    assert ls(IST.localize(datetime(2026, 11, 23, 9, 3))) == date(2026, 11, 20)     # Monday morning: Friday
    assert ls(IST.localize(datetime(2026, 11, 21, 11, 0))) == date(2026, 11, 20)    # Saturday


def test_a_morning_pass_does_not_claim_today_so_the_evening_run_still_fetches_it(app):
    mon, tue = date(2026, 11, 23), date(2026, 11, 24)
    price_store.upsert_closes("HELD", "NSE", BARS, date(2026, 11, 2), mon)
    price_store.record_ask("HELD", "NSE", date(2026, 11, 2), mon)

    morning = Fetcher()
    _run(morning, now=IST.localize(datetime(2026, 11, 24, 9, 3)))
    # re-fetches the finished sessions (corrects Monday's provisional bar), never today
    assert morning.calls == [("HELD", "NSE", date(2026, 11, 18), mon)]
    assert price_store.get_symbol("HELD", "NSE").covered_to == mon

    evening = Fetcher()
    _run(evening, now=IST.localize(datetime(2026, 11, 24, 15, 45)))
    assert evening.calls == [("HELD", "NSE", date(2026, 11, 18), tue)]
    assert price_store.get_symbol("HELD", "NSE").covered_to == tue


def test_a_manual_run_at_night_does_not_claim_the_coming_day(app):
    # 00:40 on Tuesday 24 Nov (the day the store was filled by hand): no bar for the 24th exists
    mon = date(2026, 11, 23)
    price_store.upsert_closes("HELD", "NSE", BARS, date(2026, 11, 2), date(2026, 11, 20))
    price_store.record_ask("HELD", "NSE", date(2026, 11, 2), mon)
    fetcher = Fetcher()
    _run(fetcher, now=IST.localize(datetime(2026, 11, 24, 0, 40)), force=True)
    assert fetcher.calls == [("HELD", "NSE", date(2026, 11, 15), mon)]
    assert price_store.get_symbol("HELD", "NSE").covered_to == mon


# --- 16:00 settle pass: today's close from the source quote -------------------------

SETTLE_NOW = IST.localize(datetime(2026, 11, 13, 16, 0))


def _held(symbol, today=FRI, bar=None):
    """A held symbol (asked about today, stored through today) with an optional bar for today."""
    price_store.record_ask(symbol, "NSE", date(2026, 11, 2), today)
    price_store.upsert_closes(symbol, "NSE", {today: bar} if bar else {date(2026, 11, 12): 99.0},
                              date(2026, 11, 2), today)
    db.session.commit()


class Quoter:
    def __init__(self, prices):
        self.prices = prices
        self.calls = []

    def __call__(self, keys):
        self.calls.append(list(keys))
        if self.prices is None:
            return None
        return {k: self.prices[k[0]] for k in keys if k[0] in self.prices}


def test_settle_overwrites_the_provisional_bar_and_fills_a_missing_one(app):
    _held("ATHERENERG", bar=2176.2)     # provisional 15:45 bar
    _held("DELHIVERY")                   # history had no bar for today
    summary = price_filler.settle(Quoter({"ATHERENERG": 2200.1, "DELHIVERY": 472.7}), now_fn=lambda: SETTLE_NOW)
    assert summary["written"] == 2 and summary["stopped"] is None
    assert db.session.get(DailyClose, ("ATHERENERG", "NSE", FRI)).close == 2200.1
    assert db.session.get(DailyClose, ("DELHIVERY", "NSE", FRI)).close == 472.7


def test_settle_writes_nothing_on_a_holiday(app):
    # No held symbol got a bar for today from the history pass: not a session.
    _held("DELHIVERY")
    quoter = Quoter({"DELHIVERY": 472.7})
    summary = price_filler.settle(quoter, now_fn=lambda: SETTLE_NOW)
    assert summary["written"] == 0 and "no bar for today" in summary["stopped"]
    assert quoter.calls == []
    assert db.session.get(DailyClose, ("DELHIVERY", "NSE", FRI)) is None


def test_settle_only_runs_after_its_time_on_a_weekday(app):
    _held("ATHERENERG", bar=2176.2)
    early = IST.localize(datetime(2026, 11, 13, 15, 50))
    saturday = IST.localize(datetime(2026, 11, 14, 16, 0))
    for now in (early, saturday):
        summary = price_filler.settle(Quoter({"ATHERENERG": 1.0}), now_fn=lambda now=now: now)
        assert summary["stopped"] == "outside the settle time"
    assert db.session.get(DailyClose, ("ATHERENERG", "NSE", FRI)).close == 2176.2


def test_settle_keeps_bars_when_the_quote_fails_or_misses_a_symbol(app):
    _held("ATHERENERG", bar=2176.2)
    _held("KFINTECH", bar=1007.0)
    summary = price_filler.settle(Quoter(None), now_fn=lambda: SETTLE_NOW)
    assert summary["stopped"] == "quote failed" and summary["written"] == 0
    summary = price_filler.settle(Quoter({"KFINTECH": 1015.0}), now_fn=lambda: SETTLE_NOW)
    assert summary["written"] == 1 and summary["missing"] == 1
    assert db.session.get(DailyClose, ("ATHERENERG", "NSE", FRI)).close == 2176.2
    assert db.session.get(DailyClose, ("KFINTECH", "NSE", FRI)).close == 1015.0
