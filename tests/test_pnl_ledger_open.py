#!/usr/bin/env python
"""Equity open lots on P&L Analysis come from the ledger, not the broker's holdings.

7 Dec 2026: a stock exited that day was counted in unrealized as well as realized,
because Kotak still lists a sold holding until settlement and the open rows (and the
curve correction) were built from the broker's holdings. Realized comes from FIFO over
the fills, so the open lots must come from the same FIFO: the fork's /pnl/curve now
returns them as `open_lots`. The broker's holdings are only compared and reported.
"""
import os
import sys
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.utils import pnl_revalue as pr
from app.utils.pnl_analysis_combined import compute_combined_pnl_analysis

IST = timezone(timedelta(hours=5, minutes=30))
MON_EVENING = datetime(2026, 12, 7, 17, 0, tzinfo=IST)
SA = 'StrategyA'


def holding(symbol, qty, avg, ltp, strategy=SA):
    return {'symbol': symbol, 'exchange': 'NSE', 'source': 'holdings', 'action': 'BUY', 'quantity': qty,
            'average_price': avg, 'strategy': strategy, 'ltp': ltp,
            'unrealized_pnl': round((ltp - avg) * qty, 2)}


# STOCKD held (216 @ 400, curve priced it at the stored close 440.40).
# STOCKC sold today: in the ledger as realized, still in Kotak's holdings.
BROKER = [holding('STOCKD', 216, 400.0, 440.4), holding('STOCKC', 297, 260.0, 283.9)]
STOCKD_COUNTED = round((440.4 - 400.0) * 216, 2)


def curve(last_date='2026-12-07', open_lots=True):
    data = {
        'dates': ['2026-12-03', '2026-12-04', last_date],
        'by_strategy': {SA: {'realized': [0, 0, 7000.0], 'unrealized': [9000.0, 9500.0, STOCKD_COUNTED]}},
        'basis': 'actual_cost', 'base_date': None, 'notes': {},
    }
    if open_lots:
        data['open_lots'] = [{'symbol': 'STOCKD', 'exchange': 'NSE', 'strategy': SA, 'quantity': 216.0,
                              'average_cost': 400.0, 'price': 440.4, 'unrealized_pnl': STOCKD_COUNTED}]
    return data


def price_of(symbol, exchange):
    return {'ltp': {'STOCKD': 439.9, 'STOCKC': 283.9}[symbol], 'source': 'quote'}


class FakeAccount:
    id, account_name, host_url = 4, 'account-a', 'http://h4'

    def get_api_key(self):
        return 'k4'


def run(curve_data, factory=lambda keys: price_of, history_total=True):
    def fake_history(self, *a, **k):
        total = sum(r['unrealized_pnl'] for r in BROKER) if history_total else None
        return {'status': 'success', 'data': {'closed_trades': [], 'open_positions': BROKER if history_total else [],
                                              'total_unrealized_pnl': total}}

    def fake_curve(self, *a, **k):
        return {'status': 'success', 'data': curve_data}

    with patch('app.utils.openalgo_client.ExtendedOpenAlgoAPI.pnl_history', fake_history), \
         patch('app.utils.openalgo_client.ExtendedOpenAlgoAPI.pnl_curve', fake_curve):
        return compute_combined_pnl_analysis([FakeAccount()], '2026-05-05', '2026-12-07', 'equity',
                                             price_of_factory=factory, now=MON_EVENING)


def test_a_stock_sold_today_is_not_open_even_while_the_broker_still_lists_it():
    result = run(curve())
    assert [p['symbol'] for p in result['open_positions']] == ['STOCKD']
    assert result['open_positions'][0]['source'] == 'ledger'
    # Only STOCKD, repriced at the Holdings price; STOCKC adds nothing to unrealized.
    stockd = round((439.9 - 400.0) * 216, 2)
    assert result['total_unrealized_pnl'] == stockd
    assert result['curve']['by_strategy'][SA]['unrealized'][-1] == stockd
    assert result['curve']['by_strategy'][SA]['realized'][-1] == 7000.0
    assert result['curve']['notes']['holdings_mismatch'] == [
        {'account': 'account-a', 'symbol': 'STOCKC', 'ledger_qty': 0.0, 'broker_qty': 297.0}]


def test_the_curve_level_is_set_to_the_ledger_lots_at_the_holdings_price():
    rows, deltas, total = pr.ledger_open_rows(curve(), price_of)
    assert rows[0]['ltp'] == 439.9 and rows[0]['price_source'] == 'quote'
    assert deltas == {SA: round((439.9 - 400.0) * 216 - STOCKD_COUNTED, 2)}
    assert total == round((439.9 - 400.0) * 216, 2)


def test_without_a_price_chain_the_curves_own_price_is_shown_and_nothing_moves():
    result = run(curve(), factory=None)
    assert result['open_positions'][0]['ltp'] == 440.4
    assert result['curve']['by_strategy'][SA]['unrealized'][-1] == STOCKD_COUNTED
    assert 'unrealized_revalued' not in result['curve']['notes']


def test_a_curve_that_stops_before_the_latest_session_is_not_repriced():
    result = run(curve(last_date='2026-12-04'))
    assert result['open_positions'][0]['ltp'] == 440.4
    assert result['curve']['by_strategy'][SA]['unrealized'][-1] == STOCKD_COUNTED


def test_a_lot_without_a_price_is_valued_from_cost_when_repriced():
    data = curve()
    data['open_lots'][0].update(price=None, unrealized_pnl=None)
    data['by_strategy'][SA]['unrealized'][-1] = 0.0      # the curve could not count it
    result = run(data)
    assert result['curve']['by_strategy'][SA]['unrealized'][-1] == round((439.9 - 400.0) * 216, 2)


def test_an_untagged_lot_has_no_strategy_on_its_row():
    data = curve()
    data['open_lots'][0]['strategy'] = 'Untagged'
    data['by_strategy'] = {'Untagged': data['by_strategy'][SA]}
    rows, deltas, _ = pr.ledger_open_rows(data, price_of)
    assert rows[0]['strategy'] is None and set(deltas) == {'Untagged'}


def test_an_account_on_an_older_openalgo_keeps_the_broker_holdings_path():
    result = run(curve(open_lots=False))
    assert {p['source'] for p in result['open_positions']} == {'holdings'}
    assert 'holdings_mismatch' not in result['curve']['notes']


def test_a_past_range_shows_ledger_lots_without_a_live_total():
    result = run(curve(), history_total=False)
    assert result['total_unrealized_pnl'] is None
    assert [p['symbol'] for p in result['open_positions']] == ['STOCKD']
    assert result['open_positions'][0]['ltp'] == 440.4
