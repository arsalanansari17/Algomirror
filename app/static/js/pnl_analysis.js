/*
 * P&L Analysis page (fork-only): AlgoMirror's port of OpenAlgo's P&L Analysis.
 *
 * The data comes from /trading/api/pnl-analysis, which already merged every
 * selected account's /pnl/history and /pnl/curve (app/utils/
 * pnl_analysis_combined.py). Everything shown is computed in the browser by
 * OpenAlgo's own model code, vendored as static/js/vendor/pnl-model.js
 * (window.PnlModel), so one account selected gives the numbers OpenAlgo shows
 * for it. This file only draws: filters, summary, curve, strategies, calendar
 * and the Day / Week / Month / Scrip breakdown.
 */
(function () {
    'use strict';

    var PM = window.PnlModel;
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var CURVE_PANE = 340;
    var DRAWDOWN_PANE = 120;

    var S = {
        dataUrl: '',
        raw: null,
        model: null,
        seq: 0,
        filters: { symbol: '', strategies: [], exchanges: [], products: [] },
        options: { strategies: [], exchanges: [], products: [] },
        breakdown: 'day',
        brMode: 'chart',
        curveView: 'chart',
        // Line toggles the trader has made; a line never toggled follows its
        // default, which is Total on and every other line off.
        lineOn: {},
        curveChart: null,
        barChart: null,
        symbolTimer: null,
        presetKey: null
    };

    // ------------------------------------------------------------ helpers
    function $(id) { return document.getElementById(id); }

    function isDark() {
        return document.documentElement.getAttribute('data-theme') === 'dark';
    }

    function money(value) {
        var v = Number(value) || 0;
        var abs = Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        return (v < 0 ? '-' : '') + '₹' + abs;
    }

    function cls(value) { return value >= 0 ? 'text-success' : 'text-error'; }

    function esc(text) {
        return String(text == null ? '' : text)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function pct(value) { return value === null ? '-' : Math.round(value * 100) + '%'; }
    function ratio(value) { return value === null ? '-' : value.toFixed(2); }

    function dateStr(d) {
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    function selectedAccountIds() {
        var boxes = document.querySelectorAll('#accountFilterDropdown .account-filter-checkbox');
        var checked = document.querySelectorAll('#accountFilterDropdown .account-filter-checkbox:checked');
        if (boxes.length === 0 || checked.length === boxes.length) return [];
        return Array.prototype.map.call(checked, function (cb) { return cb.value; });
    }

    function segmentValue() { return $('paSegment').value; }
    function typeValue() { return $('paPnlType').value; }
    function isReady() { return !!segmentValue() && !!typeValue(); }

    function palette() {
        return isDark()
            ? { text: '#c3c2b7', grid: 'rgba(166, 173, 187, 0.12)', axis: 'rgba(166, 173, 187, 0.25)', total: '#ffffff' }
            : { text: '#52514e', grid: 'rgba(0, 0, 0, 0.08)', axis: 'rgba(0, 0, 0, 0.2)', total: '#0b0b0b' };
    }

    // ------------------------------------------------------------ model
    function buildModel() {
        if (!S.raw) return null;
        var segment = S.raw.segment === 'all' ? 'all' : S.raw.segment;
        var model = PM.buildPnlModel({
            closedTrades: S.raw.closed_trades || [],
            openPositions: S.raw.open_positions || [],
            unrealizedAvailable: S.raw.total_unrealized_pnl !== null && S.raw.total_unrealized_pnl !== undefined,
            curve: S.raw.curve || null,
            segment: segment,
            pnlType: typeValue() || 'combined',
            filters: S.filters,
            maxStrategies: PM.MAX_STRATEGY_SERIES
        });
        S.options = model.options;
        return model;
    }

    // ------------------------------------------------------------ fetch
    function paFetch() {
        if (!isReady()) return;
        var start = $('paStartDate').value;
        var end = $('paEndDate').value;
        var errorEl = $('paError');
        if (!start || !end) {
            errorEl.textContent = 'Select both a start and end date';
            errorEl.classList.remove('hidden');
            return;
        }
        errorEl.classList.add('hidden');
        var seq = ++S.seq;
        $('paFetchBtn').disabled = true;
        $('paFetchLabel').textContent = 'Loading...';
        $('paLoading').classList.remove('hidden');

        var params = new URLSearchParams({ start_date: start, end_date: end });
        var segment = segmentValue();
        if (segment !== 'all') params.set('segment', segment);
        var needle = S.filters.symbol.trim().toUpperCase();
        if (needle && segment === 'equity') params.set('symbol_contains', needle);
        selectedAccountIds().forEach(function (id) { params.append('account', id); });

        return fetch(S.dataUrl + '?' + params.toString())
            .then(function (r) { return r.json(); })
            .then(function (result) {
                if (seq !== S.seq) return;
                if (result.status !== 'success') throw new Error(result.message || 'Failed to load P&L');
                S.raw = result.data;
                S.raw.segment = segment;
                S.raw.start = start;
                S.raw.end = end;
                $('paEmpty').classList.add('hidden');
                $('paContent').classList.remove('hidden');
                renderAll();
                reportNotes();
            })
            .catch(function (err) {
                if (seq !== S.seq) return;
                errorEl.textContent = err.message || 'Failed to load P&L';
                errorEl.classList.remove('hidden');
            })
            .then(function () {
                if (seq !== S.seq) return;
                $('paFetchBtn').disabled = !isReady();
                $('paFetchLabel').textContent = 'Fetch';
                $('paLoading').classList.add('hidden');
            });
    }

    function reportNotes() {
        var raw = S.raw;
        var failed = raw.failed_accounts || [];
        var failedEl = $('paFailedAccounts');
        if (failed.length) {
            failedEl.textContent = 'Could not fetch data for: ' + failed.join(', ') +
                " - the totals below don't include " + (failed.length > 1 ? 'these accounts' : 'this account') + '.';
            failedEl.classList.remove('hidden');
        } else {
            failedEl.classList.add('hidden');
        }
        var missing = raw.curve_missing_accounts || [];
        var missingEl = $('paCurveMissing');
        if (missing.length) {
            missingEl.textContent = 'No daily curve from: ' + missing.join(', ') +
                ' (that account needs the P&L Analysis build of OpenAlgo). Its closed trades are in the Scrip view only.';
            missingEl.classList.remove('hidden');
        } else {
            missingEl.classList.add('hidden');
        }
        // One toast, not a standing list.
        var notes = (raw.curve && raw.curve.notes) || null;
        if (notes && typeof showToast === 'function') {
            var brief = function (names) {
                return names.length > 4 ? names.slice(0, 4).join(', ') + ' +' + (names.length - 4) + ' more' : names.join(', ');
            };
            var parts = [];
            var orphan = {};
            (notes.orphan_sells || []).forEach(function (o) { orphan[o.symbol] = true; });
            var orphanNames = Object.keys(orphan);
            if (orphanNames.length) {
                parts.push(orphanNames.length + ' symbols had a sell with no earlier buy in the ledger and were left out (' + brief(orphanNames) + ')');
            }
            if ((notes.missing_close || []).length) {
                parts.push('no daily price for ' + brief(notes.missing_close) + ', held at cost');
            }
            if (notes.prices_end) {
                parts.push('daily prices only reach ' + notes.prices_end + ' on at least one account; the latest day is valued at live quotes and the days between are carried from that close');
            }
            if (notes.calendar) parts.push('trading days: ' + notes.calendar);
            // Open lots come from the ledger; the broker's holdings are only compared.
            var mism = notes.holdings_mismatch || [];
            if (mism.length) {
                parts.push('open quantity differs from the broker\'s holdings for ' + brief(mism.map(function (m) {
                    return m.symbol + (m.account ? ' (' + m.account + ')' : '') + ' ledger ' + m.ledger_qty + ' / broker ' + m.broker_qty;
                })) + '; counted from the ledger (a stock sold today stays in the broker\'s holdings until settlement)');
            }
            if (parts.length) showToast(parts.join('; '), 'warning');
        }
    }

    // ------------------------------------------------------------ render
    function renderAll() {
        S.model = buildModel();
        if (!S.model) return;
        renderTags();
        renderNotice();
        renderCalendar();
        renderSummary();
        renderCurve();
        renderStrategies();
        renderBreakdown();
        $('paShareBtn').disabled = false;
    }

    function renderNotice() {
        var el = $('paNotice');
        if (S.model.curveIgnoresFilters) {
            el.textContent = 'Exchange and product narrow the Scrip view only: for Equity the curve, summary and time views treat NSE and BSE as one position.';
            el.classList.remove('hidden');
        } else {
            el.classList.add('hidden');
        }
    }

    function filterTags() {
        var f = S.filters;
        var tags = [];
        if (f.symbol.trim()) tags.push({ label: 'Symbol: ' + f.symbol.trim(), kind: 'symbol', value: '' });
        f.strategies.forEach(function (v) { tags.push({ label: v === PM.NO_STRATEGY ? 'No strategy' : v, kind: 'strategies', value: v }); });
        f.exchanges.forEach(function (v) { tags.push({ label: v, kind: 'exchanges', value: v }); });
        f.products.forEach(function (v) { tags.push({ label: v, kind: 'products', value: v }); });
        return tags;
    }

    function renderTags() {
        var tags = filterTags();
        var el = $('paAppliedTags');
        if (!tags.length) {
            el.innerHTML = '<span class="text-muted-foreground">No filters applied</span>';
        } else {
            el.innerHTML = '<span class="text-muted-foreground">Applied:</span>' + tags.map(function (t, i) {
                return '<button type="button" class="btn btn-xs btn-outline rounded-full" data-tag="' + i + '">' + esc(t.label) + ' &times;</button>';
            }).join('');
            Array.prototype.forEach.call(el.querySelectorAll('[data-tag]'), function (btn) {
                btn.addEventListener('click', function () {
                    var t = tags[Number(btn.getAttribute('data-tag'))];
                    if (t.kind === 'symbol') { S.filters.symbol = ''; $('paFilterSymbol').value = ''; }
                    else S.filters[t.kind] = S.filters[t.kind].filter(function (v) { return v !== t.value; });
                    onFiltersChanged(t.kind === 'symbol');
                });
            });
        }
        $('paFiltersDot').classList.toggle('hidden', !tags.length);
        renderFilterChips();
    }

    function chipGroup(title, key, options) {
        if (!options.length) return '';
        return '<div><div class="label"><span class="label-text">' + title + '</span></div><div class="flex flex-wrap gap-2">' +
            options.map(function (opt) {
                var on = S.filters[key].indexOf(opt) >= 0;
                return '<button type="button" class="btn btn-xs rounded-full ' + (on ? 'btn-primary' : 'btn-outline') +
                    '" data-chip-key="' + key + '" data-chip-value="' + esc(opt) + '">' + esc(opt) + '</button>';
            }).join('') + '</div></div>';
    }

    function renderFilterChips() {
        $('paFilterStrategies').innerHTML = chipGroup('Strategy', 'strategies', S.options.strategies);
        $('paFilterExchanges').innerHTML = chipGroup('Exchange', 'exchanges', S.options.exchanges);
        $('paFilterProducts').innerHTML = chipGroup('Product', 'products', S.options.products);
        Array.prototype.forEach.call(document.querySelectorAll('#paFiltersModal [data-chip-key]'), function (btn) {
            btn.addEventListener('click', function () {
                var key = btn.getAttribute('data-chip-key');
                var value = btn.getAttribute('data-chip-value');
                var list = S.filters[key];
                S.filters[key] = list.indexOf(value) >= 0 ? list.filter(function (v) { return v !== value; }) : list.concat([value]);
                onFiltersChanged(false);
            });
        });
    }

    function renderCalendar() {
        var rs = S.model.realizedSeries;
        var days = rs.dates.map(function (date, i) {
            return { date: date, value: rs.total[i], tooltip: date + ': ' + money(rs.total[i]) };
        });
        renderCalendarHeatmap('paHeatmap', days, S.raw.start, S.raw.end, window.pnlHeatColor);
    }

    function card(label, valueHtml, sub) {
        return '<div class="border border-border rounded-lg px-4 py-3 bg-card shadow-sm">' +
            '<div class="text-xs text-muted-foreground">' + label + '</div>' + valueHtml +
            (sub ? '<div class="text-xs text-muted-foreground mt-1">' + sub + '</div>' : '') + '</div>';
    }

    // The numbers behind the summary cards, shared with the Share caption so the
    // post can never disagree with what the cards show.
    function summaryNumbers() {
        var m = S.model;
        var s = m.series;
        var cum = PM.cumulative(s.total);
        var type = typeValue();
        var realized = m.split.realized;
        var unrealized = m.split.unrealized;
        return {
            type: type,
            realized: realized,
            unrealized: unrealized,
            summary: PM.stats(s.dates, s.total),
            dd: PM.drawdown(s.dates, cum).max,
            now: PM.currentDrawdown(s.dates, cum),
            net: type === 'realized' ? realized : type === 'unrealized' ? (unrealized || 0) : realized + (unrealized || 0)
        };
    }

    function renderSummary() {
        var n = summaryNumbers();
        var summary = n.summary;
        var dd = n.dd;
        var now = n.now;
        var type = n.type;
        var realized = n.realized;
        var unrealized = n.unrealized;
        var net = n.net;
        var netLabel = type === 'realized' ? 'Net realized P&amp;L' : type === 'unrealized' ? 'Unrealized P&amp;L' : 'Net P&amp;L (realized + unrealized)';

        // The empty first line keeps the net figure level with the drawdown figures.
        var netCard = card(netLabel, '<div class="text-xs">&nbsp;</div><div class="text-2xl sm:text-3xl font-bold whitespace-nowrap ' + cls(net) + '">' + money(net) + '</div>',
            'Realized <span class="font-medium ' + cls(realized) + '">' + money(realized) + '</span> &nbsp; Unrealized ' +
            (unrealized === null ? '<span>not available</span>' : '<span class="font-medium ' + cls(unrealized) + '">' + money(unrealized) + '</span>'));
        var more = moreStatsOpen();
        // One drawdown card split in two: where the curve is now against its
        // high, and the worst fall so far beside it for scale.
        var ddCard = '<div class="relative border border-border rounded-lg px-4 py-3 bg-card shadow-sm md:col-span-3">' +
            '<div class="text-xs text-muted-foreground">Drawdown</div>' +
            '<button type="button" id="paMoreStatsBtn" class="btn btn-ghost btn-xs btn-square absolute right-2 top-2 text-muted-foreground" onclick="paToggleMoreStats()" ' +
            'title="More stats" aria-label="More stats" aria-expanded="' + more + '"><span id="paMoreStatsChevron">' + (more ? '&#9662;' : '&#9656;') + '</span></button>' +
            '<div class="grid grid-cols-2 divide-x divide-base-300">' +
            '<div class="pr-4"><div class="text-xs text-muted-foreground">Current</div>' +
            '<div class="text-lg sm:text-3xl font-bold whitespace-nowrap ' + (now.atHigh ? 'text-success' : 'text-error') + '">' + money(now.depth) + '</div>' +
            '<div class="text-xs text-muted-foreground mt-1">' + nowDrawdownText(now) + '</div></div>' +
            '<div class="pl-4"><div class="text-xs text-muted-foreground">Max</div>' +
            '<div class="text-lg sm:text-3xl font-bold whitespace-nowrap ' + (dd.depth < 0 ? 'text-error' : 'text-success') + '">' + money(dd.depth) + '</div>' +
            '<div class="text-xs text-muted-foreground mt-1">' + maxDrawdownText(dd) + '</div></div>' +
            '</div></div>';

        var best = summary.bestDay, worst = summary.worstDay;
        var small = [
            card('Win days', '<div class="text-2xl font-bold">' + pct(summary.winRate) + '</div>',
                summary.winDays + ' up, ' + summary.lossDays + ' down, of ' + summary.activeDays + ' days'),
            card('Profit factor', '<div class="text-2xl font-bold">' + ratio(summary.profitFactor) + '</div>', 'Winning days over losing days'),
            card('Average win / loss day',
                '<div class="text-lg font-bold"><span class="text-success">' + (summary.avgWinDay === null ? '-' : money(summary.avgWinDay)) +
                '</span> / <span class="text-error">' + (summary.avgLossDay === null ? '-' : money(summary.avgLossDay)) + '</span></div>',
                'Longest streak ' + summary.longestWinStreak + ' up / ' + summary.longestLossStreak + ' down'),
            card('Best / worst day',
                '<div class="text-lg font-bold"><span class="text-success">' + (best ? money(best.value) : '-') +
                '</span> / <span class="text-error">' + (worst ? money(worst.value) : '-') + '</span></div>',
                (best ? best.date : '') + ' / ' + (worst ? worst.date : ''))
        ];
        $('paSummary').innerHTML =
            '<div class="grid gap-4 md:grid-cols-5">' + netCard.replace('<div class="', '<div class="md:col-span-2 ') + ddCard + '</div>' +
            '<div id="paMoreStats" class="grid gap-4 md:grid-cols-2 lg:grid-cols-4' + (more ? '' : ' hidden') + '">' + small.join('') + '</div>';
    }

    function shortDate(iso) {
        return iso ? shareDate(iso, false) : 'start';
    }

    function nowDrawdownText(now) {
        if (now.atHigh) return 'At a new high';
        return now.daysSincePeak + ' day' + (now.daysSincePeak === 1 ? '' : 's') + ' below the ' +
            shortDate(now.peakDate) + ' peak of ' + money(now.peakValue);
    }

    function maxDrawdownText(dd) {
        if (!dd.troughDate) return 'The curve never fell below a previous high';
        return shortDate(dd.peakDate) + ' to ' + shortDate(dd.troughDate) + ', ' +
            (dd.recoveryDate ? 'recovered ' + shortDate(dd.recoveryDate) + ' (' + dd.days + ' days)' : 'not recovered (' + dd.days + ' days so far)');
    }

    // The secondary statistics are folded away unless the trader opened them;
    // the choice is remembered in this browser.
    var MORE_STATS_KEY = 'pnlAnalysis.moreStats';

    function moreStatsOpen() {
        try { return window.localStorage.getItem(MORE_STATS_KEY) === 'open'; } catch (e) { return false; }
    }

    function paToggleMoreStats() {
        var open = $('paMoreStats').classList.toggle('hidden') === false;
        $('paMoreStatsChevron').innerHTML = open ? '&#9662;' : '&#9656;';
        $('paMoreStatsBtn').setAttribute('aria-expanded', String(open));
        try { window.localStorage.setItem(MORE_STATS_KEY, open ? 'open' : 'closed'); } catch (e) { /* private mode */ }
    }

    // ------------------------------------------------------------ curve
    function lineHidden(name) {
        if (Object.prototype.hasOwnProperty.call(S.lineOn, name)) return !S.lineOn[name];
        return name !== 'Total';
    }

    function curveLines() {
        var m = S.model;
        var p = palette();
        var dark = isDark();
        var cum = PM.cumulative(m.series.total);
        var lines = [{ name: 'Total', color: p.total, width: 3, values: cum }];
        m.strategyNames.forEach(function (name) {
            var daily = m.series.byStrategy.get(name);
            if (daily) lines.push({ name: name, color: PM.strategyColor(name, m.coloured, dark), width: 2, values: PM.cumulative(daily) });
        });
        if (m.splitLines) {
            lines.push({ name: 'Realized', color: PM.REALIZED_COLOR, width: 2, values: m.splitLines.realized });
            lines.push({ name: 'Unrealized', color: PM.UNREALIZED_COLOR, width: 2, values: m.splitLines.unrealized });
        }
        return lines;
    }

    // Axis numbers in a unit that keeps them short: thousands below ten
    // lakh, lakhs below ten crore, crores above. The unit goes in the axis
    // title, so a tick reads "120", not "1,20,000.00".
    var AXIS_WIDTH = 44;
    var AXIS_GUTTER = 22;
    var VERTICAL_TITLE = 'position:absolute;left:0;width:18px;display:flex;align-items:center;justify-content:center;' +
        'writing-mode:vertical-rl;transform:rotate(180deg);white-space:nowrap;z-index:2;';

    function axisUnit(arrays) {
        var maxAbs = 0;
        arrays.forEach(function (a) {
            for (var i = 0; i < a.length; i++) {
                var v = Math.abs(Number(a[i]) || 0);
                if (v > maxAbs) maxAbs = v;
            }
        });
        if (maxAbs >= 1e8) return { div: 1e7, label: '\u20b9 crore' };
        if (maxAbs >= 1e6) return { div: 1e5, label: '\u20b9 lakh' };
        if (maxAbs >= 1e3) return { div: 1e3, label: '\u20b9 thousand' };
        return { div: 1, label: '\u20b9' };
    }

    function axisFormatter(unit) {
        return function (price) {
            var x = price / unit.div;
            var digits = Math.abs(x) >= 10 || unit.div === 1 ? 0 : 1;
            return x.toLocaleString('en-IN', { maximumFractionDigits: digits });
        };
    }

    // Chart options with the price axis on the left in the given unit. Series
    // must be added with priceScaleId 'left' (see onLeft).
    function axisChartOptions(width, height, unit, margins) {
        var p = palette();
        return {
            width: width,
            height: height,
            layout: {
                background: { type: 'solid', color: 'transparent' },
                textColor: p.text,
                attributionLogo: false,
                panes: { enableResize: true, separatorColor: p.axis, separatorHoverColor: p.axis }
            },
            grid: { vertLines: { visible: false }, horzLines: { color: p.grid } },
            leftPriceScale: { visible: true, borderColor: p.axis, minimumWidth: AXIS_WIDTH, scaleMargins: margins || { top: 0.08, bottom: 0.08 } },
            rightPriceScale: { visible: false },
            timeScale: { borderColor: p.axis },
            crosshair: { vertLine: { labelVisible: false } },
            localization: { priceFormatter: axisFormatter(unit) }
        };
    }

    function onLeft(seriesList) {
        seriesList.forEach(function (s) { s.applyOptions({ priceScaleId: 'left' }); });
    }

    function curveUnit() {
        var cum = PM.cumulative(S.model.series.total);
        var dd = PM.drawdown(S.model.series.dates, cum);
        return axisUnit(curveLines().filter(function (l) { return !lineHidden(l.name); })
            .map(function (l) { return l.values; }).concat([cum, dd.series]));
    }

    // The lower pane: current drawdown (grey) and the deepest drawdown so far (dashed).
    function addDrawdownPane(chart, dates, dd) {
        var dark = isDark();
        var ddColor = dark ? 'rgba(201, 200, 190, 0.85)' : 'rgba(82, 81, 78, 0.85)';
        var ddSeries = chart.addSeries(LightweightCharts.BaselineSeries, {
            baseValue: { type: 'price', price: 0 },
            topLineColor: ddColor, topFillColor1: 'rgba(0, 0, 0, 0)', topFillColor2: 'rgba(0, 0, 0, 0)',
            bottomLineColor: ddColor,
            bottomFillColor1: dark ? 'rgba(201, 200, 190, 0.04)' : 'rgba(82, 81, 78, 0.04)',
            bottomFillColor2: dark ? 'rgba(201, 200, 190, 0.3)' : 'rgba(82, 81, 78, 0.3)',
            lineWidth: 2, priceLineVisible: false, lastValueVisible: false
        }, 1);
        ddSeries.setData(dates.map(function (date, i) { return { time: date, value: dd.series[i] }; }));
        var mdd = PM.runningMaxDrawdown(dd.series);
        var mddSeries = chart.addSeries(LightweightCharts.LineSeries, {
            color: dark ? 'rgba(230, 103, 103, 0.9)' : 'rgba(227, 73, 72, 0.9)',
            lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false
        }, 1);
        mddSeries.setData(dates.map(function (date, i) { return { time: date, value: mdd[i] }; }));
        var panes = chart.panes();
        if (panes[0]) panes[0].setHeight(CURVE_PANE);
        if (panes[1]) panes[1].setHeight(DRAWDOWN_PANE);
        return { ddSeries: ddSeries, mddSeries: mddSeries };
    }

    function renderCurve() {
        var m = S.model;
        var type = typeValue();
        $('paCurveTitle').textContent = type === 'realized' ? 'Realized P&L (cumulative)'
            : type === 'unrealized' ? 'Unrealized P&L' : 'Cumulative P&L (realized + unrealized)';

        var series = m.series;
        var cum = PM.cumulative(series.total);
        var dd = PM.drawdown(series.dates, cum);

        // Table view.
        $('paCurveTableBody').innerHTML = series.dates.map(function (date, i) {
            return '<tr><td>' + date + '</td><td class="text-right font-medium ' + cls(series.total[i]) + '">' + money(series.total[i]) +
                '</td><td class="text-right font-medium ' + cls(cum[i]) + '">' + money(cum[i]) +
                '</td><td class="text-right text-muted-foreground">' + money(dd.series[i]) + '</td></tr>';
        }).join('');

        if (S.curveChart) { S.curveChart.remove(); S.curveChart = null; }
        var host = $('paCurveChart');
        host.innerHTML = '';
        var legend = $('paCurveLegend');
        legend.innerHTML = '';
        $('paCurveTooltip').classList.add('hidden');
        if (!series.dates.length) {
            host.innerHTML = '<div class="flex items-center justify-center h-full text-base-content/50">Nothing to plot for these filters</div>';
            return;
        }

        var lines = curveLines();
        legend.innerHTML = lines.map(function (line, i) {
            var off = lineHidden(line.name);
            return '<button type="button" class="btn btn-xs rounded-full bg-base-100/80 border-base-300 ' + (off ? 'opacity-40' : '') +
                '" data-line="' + i + '"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:' + line.color + '"></span>' +
                esc(line.name) + '</button>';
        }).join('');
        Array.prototype.forEach.call(legend.querySelectorAll('[data-line]'), function (btn) {
            btn.addEventListener('click', function () {
                var name = lines[Number(btn.getAttribute('data-line'))].name;
                S.lineOn[name] = lineHidden(name);
                renderCurve();
            });
        });

        var unit = curveUnit();
        $('paCurveAxisTitle').textContent = 'Cumulative P&L (' + unit.label + ')';
        $('paDdAxisTitle').textContent = 'Drawdown (' + unit.label + ')';
        var chart = LightweightCharts.createChart(host, axisChartOptions(host.clientWidth, host.clientHeight, unit));
        var drawn = [];
        lines.forEach(function (line) {
            if (lineHidden(line.name)) return;
            var s = chart.addSeries(LightweightCharts.LineSeries, {
                color: line.color, lineWidth: line.width, priceLineVisible: false, lastValueVisible: false
            }, 0);
            s.setData(series.dates.map(function (date, i) { return { time: date, value: line.values[i] }; }));
            drawn.push({ series: s, name: line.name, color: line.color });
        });

        var dds = addDrawdownPane(chart, series.dates, dd);
        onLeft(drawn.map(function (d) { return d.series; }).concat([dds.ddSeries, dds.mddSeries]));
        var ddSeries = dds.ddSeries;
        var mddSeries = dds.mddSeries;
        chart.timeScale().fitContent();

        var tip = $('paCurveTooltip');
        chart.subscribeCrosshairMove(function (param) {
            if (!param.point || !param.time || param.point.x < 0 || param.point.y < 0) {
                tip.classList.add('hidden');
                return;
            }
            var rows = drawn.map(function (d) {
                var point = param.seriesData.get(d.series);
                if (!point || typeof point.value !== 'number') return '';
                return '<div class="flex items-center justify-between gap-4"><span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:' +
                    d.color + '"></span> ' + esc(d.name) + '</span><span class="font-mono">' + money(point.value) + '</span></div>';
            }).join('');
            var dv = param.seriesData.get(ddSeries);
            var mv = param.seriesData.get(mddSeries);
            if (dv && typeof dv.value === 'number') {
                rows += '<div class="mt-1 flex justify-between gap-4 border-t border-base-300 pt-1 text-base-content/60"><span>Current drawdown</span><span class="font-mono">' + money(dv.value) + '</span></div>';
            }
            if (mv && typeof mv.value === 'number') {
                rows += '<div class="flex justify-between gap-4 text-base-content/60"><span>Max drawdown so far</span><span class="font-mono">' + money(mv.value) + '</span></div>';
            }
            tip.innerHTML = '<div class="mb-1 font-medium">' + String(param.time) + '</div>' + rows;
            tip.classList.remove('hidden');
            var boxWidth = host.clientWidth;
            tip.style.left = Math.min(AXIS_GUTTER + param.point.x + 16, boxWidth - 220) + 'px';
            tip.style.top = Math.max(param.point.y - 20, 0) + 'px';
        });
        S.curveChart = chart;
        window.addEventListener('resize', onResize);
    }

    function onResize() {
        var host = $('paCurveChart');
        if (S.curveChart && host) S.curveChart.applyOptions({ width: host.clientWidth });
        var bar = $('paBarChart');
        if (S.barChart && bar) S.barChart.applyOptions({ width: bar.clientWidth });
    }

    function paSetCurveView(view) {
        S.curveView = view;
        $('paCurveChartWrap').classList.toggle('hidden', view !== 'chart');
        $('paCurveTableWrap').classList.toggle('hidden', view !== 'table');
        $('paCurveShotBtn').disabled = view !== 'chart';
        $('paCurveChartBtn').className = (view === 'chart' ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm');
        $('paCurveTableBtn').className = (view === 'table' ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm');
        if (view === 'chart' && S.model) renderCurve();
    }

    function downloadCanvas(canvas, filename) {
        canvas.toBlob(function (blob) {
            if (!blob) return;
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, 'image/png');
    }

    // The download is the Share image (cards, the lines that are on, strategy
    // names hidden), so a saved file is always safe to post.
    function paDownloadCurvePng() {
        if (!S.model) return;
        shareImageBlob().then(function (blob) {
            if (!blob) {
                if (typeof showToast === 'function') showToast('Could not prepare the chart image', 'error');
                return;
            }
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = 'PnL_Analysis_' + new Date().toISOString().slice(0, 10) + '.png';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        });
    }

    // ------------------------------------------------------------ strategies
    function renderStrategies() {
        var m = S.model;
        var rows = PM.strategySummaries(m.series);
        $('paStrategiesCard').classList.toggle('hidden', rows.length === 0);
        var dates = m.series.dates;
        var dark = isDark();
        $('paStrategiesBodyRows').innerHTML = rows.map(function (row) {
            var daily = m.series.byStrategy.get(row.strategy) || [];
            var parts = m.perStrategy.get(row.strategy) || { realized: 0, unrealized: null };
            var now = PM.currentDrawdown(dates, PM.cumulative(daily)).depth;
            var color = PM.strategyColor(row.strategy, m.coloured, dark);
            return '<tr><td><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:' + color + '"></span> ' + esc(row.strategy) + '</td>' +
                '<td class="text-right font-medium ' + cls(row.netPnl) + '">' + money(row.netPnl) + '</td>' +
                '<td class="text-right ' + cls(parts.realized) + '">' + money(parts.realized) + '</td>' +
                '<td class="text-right ' + (parts.unrealized === null ? 'text-muted-foreground' : cls(parts.unrealized)) + '">' +
                    (parts.unrealized === null ? '-' : money(parts.unrealized)) + '</td>' +
                '<td class="text-right">' + money(row.maxDrawdown) + '</td>' +
                '<td class="text-right ' + (now < 0 ? 'text-error' : 'text-success') + '">' + money(now) + '</td>' +
                '<td class="text-right">' + pct(row.winRate) + '</td>' +
                '<td class="text-right">' + ratio(row.profitFactor) + '</td>' +
                '<td class="text-right">' + row.activeDays + '</td></tr>';
        }).join('');
    }

    // ------------------------------------------------------------ breakdown
    function scripRows() {
        var rows = {};
        var order = [];
        function blank(symbol, exchange, product) {
            return { key: symbol + '|' + exchange, symbol: symbol, exchange: exchange, product: product, closedQuantity: 0,
                buyValue: 0, sellValue: 0, realized: 0, openQuantity: 0, averagePrice: null, ltp: null, unrealized: null, notional: 0 };
        }
        S.model.lots.forEach(function (t) {
            var key = t.symbol + '|' + t.exchange;
            var row = rows[key];
            if (!row) { row = rows[key] = blank(t.symbol, t.exchange, t.product); order.push(key); }
            var isLong = t.entry_action === 'BUY';
            row.closedQuantity += t.quantity;
            row.buyValue += t.quantity * (isLong ? t.entry_price : t.exit_price);
            row.sellValue += t.quantity * (isLong ? t.exit_price : t.entry_price);
            row.realized += t.realized_pnl;
        });
        S.model.open.forEach(function (p) {
            var key = p.symbol + '|' + p.exchange;
            var row = rows[key];
            if (!row) { row = rows[key] = blank(p.symbol, p.exchange, p.product); order.push(key); }
            if (!row.product) row.product = p.product;
            row.openQuantity += p.action === 'BUY' ? p.quantity : -p.quantity;
            row.notional += p.quantity * p.average_price;
            row.averagePrice = row.notional / Math.abs(row.openQuantity || 1);
            row.ltp = p.ltp;
            if (p.unrealized_pnl !== null && p.unrealized_pnl !== undefined) row.unrealized = (row.unrealized || 0) + p.unrealized_pnl;
        });
        return order.map(function (k) { return rows[k]; }).sort(function (a, b) { return a.symbol.localeCompare(b.symbol); });
    }

    function paSetBreakdown(view) {
        S.breakdown = view;
        ['Day', 'Week', 'Month', 'Scrip'].forEach(function (name) {
            $('paTab' + name).classList.toggle('tab-active', name.toLowerCase() === view);
        });
        if (S.model) renderBreakdown();
    }

    function paSetBreakdownMode(mode) {
        S.brMode = mode;
        $('paBrChartBtn').className = mode === 'chart' ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm';
        $('paBrTableBtn').className = mode === 'table' ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm';
        var exportLabel = mode === 'chart' ? 'Download image' : 'Download CSV';
        $('paBrExportBtn').title = exportLabel;
        $('paBrExportBtn').setAttribute('aria-label', exportLabel);
        if (S.model) renderBreakdown();
    }

    function bucketTable(buckets, view) {
        var head = '<tr><th>' + (view === 'day' ? 'Date' : 'Week of') + '</th>' + (view === 'week' ? '<th class="text-right">Days</th>' : '') +
            '<th class="text-right">P&amp;L</th><th class="text-right">Cumulative</th></tr>';
        var body = buckets.slice().reverse().map(function (b) {
            return '<tr><td>' + b.start + '</td>' + (view === 'week' ? '<td class="text-right">' + b.days + '</td>' : '') +
                '<td class="text-right font-medium ' + cls(b.value) + '">' + money(b.value) + '</td>' +
                '<td class="text-right ' + cls(b.cumulative) + '">' + money(b.cumulative) + '</td></tr>';
        }).join('');
        return '<div class="max-h-[560px] overflow-auto"><table class="table table-sm"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>';
    }

    function monthTable() {
        var rows = PM.monthly(S.model.series.dates, S.model.series.total);
        var maxAbs = 0;
        rows.forEach(function (r) { r.months.forEach(function (v) { if (v !== null) maxAbs = Math.max(maxAbs, Math.abs(v)); }); });
        function tint(value) {
            if (value === 0 || maxAbs === 0) return 'transparent';
            var alpha = 0.1 + Math.min(Math.abs(value) / maxAbs, 1) * 0.5;
            return value > 0 ? 'rgba(34, 197, 94, ' + alpha + ')' : 'rgba(239, 68, 68, ' + alpha + ')';
        }
        var head = '<tr><th>Year</th>' + MONTHS.map(function (m) { return '<th class="text-right">' + m + '</th>'; }).join('') + '<th class="text-right">Year</th></tr>';
        var body = rows.map(function (r) {
            return '<tr><td class="font-medium">' + r.year + '</td>' + r.months.map(function (v) {
                return v === null ? '<td class="text-right text-muted-foreground">-</td>'
                    : '<td class="text-right ' + cls(v) + '" style="background-color:' + tint(v) + '">' + money(v) + '</td>';
            }).join('') + '<td class="text-right font-medium ' + cls(r.total) + '">' + money(r.total) + '</td></tr>';
        }).join('');
        return '<div class="overflow-x-auto"><table class="table table-sm"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>';
    }

    function scripTable(rows) {
        var head = '<tr><th>Symbol</th><th>Exchange</th><th>Product</th><th class="text-right">Qty</th><th class="text-right">Buy Value</th>' +
            '<th class="text-right">Sell Value</th><th class="text-right">Realized P&amp;L</th><th class="text-right">Open Qty</th>' +
            '<th class="text-right">Avg Price</th><th class="text-right">LTP</th><th class="text-right">Unrealized P&amp;L</th></tr>';
        var body = rows.map(function (r) {
            return '<tr><td>' + esc(r.symbol) + '</td><td>' + esc(r.exchange) + '</td><td>' + esc(r.product || '-') + '</td>' +
                '<td class="text-right">' + (r.closedQuantity || '-') + '</td>' +
                '<td class="text-right">' + (r.closedQuantity ? money(r.buyValue) : '-') + '</td>' +
                '<td class="text-right">' + (r.closedQuantity ? money(r.sellValue) : '-') + '</td>' +
                '<td class="text-right font-medium ' + (r.closedQuantity ? cls(r.realized) : 'text-muted-foreground') + '">' + (r.closedQuantity ? money(r.realized) : '-') + '</td>' +
                '<td class="text-right">' + (r.openQuantity || '-') + '</td>' +
                '<td class="text-right">' + (r.averagePrice === null ? '-' : money(r.averagePrice)) + '</td>' +
                '<td class="text-right">' + (r.ltp === null ? '-' : money(r.ltp)) + '</td>' +
                '<td class="text-right font-medium ' + (r.unrealized === null ? 'text-muted-foreground' : cls(r.unrealized)) + '">' + (r.unrealized === null ? '-' : money(r.unrealized)) + '</td></tr>';
        }).join('');
        return '<div class="max-h-[560px] overflow-auto"><table class="table table-sm table-cards"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>';
    }

    function scripBars(rows) {
        var type = typeValue();
        var showR = type !== 'unrealized';
        var showU = type !== 'realized';
        var items = rows.map(function (r) {
            return { symbol: r.symbol, total: (showR ? r.realized : 0) + (showU ? (r.unrealized || 0) : 0) };
        }).filter(function (r) { return r.total !== 0; }).sort(function (a, b) { return b.total - a.total; });
        if (items.length > 30) items = items.slice(0, 15).concat(items.slice(-15));
        if (!items.length) return '<p class="py-8 text-center text-muted-foreground">Nothing to plot</p>';
        var maxAbs = Math.max.apply(null, items.map(function (r) { return Math.abs(r.total); }).concat([1]));
        var up = isDark() ? '#22c55e' : '#16a34a';
        var down = isDark() ? '#ef4444' : '#dc2626';
        return '<div class="space-y-1">' + items.map(function (r) {
            var width = (Math.abs(r.total) / maxAbs * 50) + '%';
            var positive = r.total >= 0;
            return '<div class="flex items-center gap-3 text-sm"><span class="w-28 shrink-0 truncate">' + esc(r.symbol) + '</span>' +
                '<div class="relative h-5 flex-1"><div class="absolute inset-y-0 left-1/2 w-px bg-base-300"></div>' +
                '<div class="absolute inset-y-0 rounded-sm" style="width:' + width + ';background:' + (positive ? up : down) + ';' +
                (positive ? 'left:50%' : 'right:50%') + '"></div></div>' +
                '<span class="w-28 shrink-0 text-right font-mono text-xs ' + cls(r.total) + '">' + money(r.total) + '</span></div>';
        }).join('') + '</div>';
    }

    function renderBreakdown() {
        var m = S.model;
        var view = S.breakdown;
        var hint = { day: 'P&L for each trading day, for the selected P&L type.', week: 'P&L for each week, Monday to Sunday.',
            month: 'P&L for each calendar month.', scrip: 'Every closed lot and open position merged by symbol. Biggest winners first.' };
        $('paBreakdownHint').textContent = hint[view];
        var body = $('paBreakdownBody');
        if (S.barChart) { S.barChart.remove(); S.barChart = null; }

        var title = view === 'scrip' ? 'Scrip-wise P&L' : (view === 'day' ? 'Daily' : view === 'week' ? 'Weekly' : 'Monthly') + ' P&L';
        var caption = '<p class="mb-2 text-sm font-medium">' + title + ', ' + S.raw.start + ' to ' + S.raw.end + '</p>';

        if (view === 'scrip') {
            var rows = scripRows();
            if (!rows.length) { body.innerHTML = '<p class="py-8 text-center text-muted-foreground">No matching trades in this date range</p>'; return; }
            if (S.brMode === 'chart') {
                body.innerHTML = '<div id="paBrCapture"><div class="relative">' + watermarkHtml() + '<div class="relative" style="z-index:1">' + caption + scripBars(rows) + '</div></div></div>';
            } else {
                body.innerHTML = scripTable(rows);
            }
            return;
        }

        var buckets = PM.bucketize(m.series.dates, m.series.total, view);
        if (!buckets.length) { body.innerHTML = '<p class="py-8 text-center text-muted-foreground">Nothing in this date range</p>'; return; }

        if (S.brMode === 'table') {
            body.innerHTML = view === 'month' ? monthTable() : bucketTable(buckets, view);
            return;
        }
        body.innerHTML = '<div id="paBrCapture">' + caption + '<div class="relative" style="height:340px">' + watermarkHtml() +
            '<div id="paBarAxisTitle" class="text-xs text-muted-foreground" style="' + VERTICAL_TITLE + 'top:0;height:312px;"></div>' +
            '<div id="paBarChart" class="absolute inset-y-0 right-0" style="z-index:1;left:' + AXIS_GUTTER + 'px"></div>' +
            '<div id="paBarTip" class="hidden absolute pointer-events-none rounded-md border border-base-300 bg-base-100 px-3 py-2 text-xs shadow-md" style="z-index:6"></div></div></div>';
        drawBars(buckets);
    }

    // A small handle in the bottom-right corner replaces the centred
    // "SkyShieldEdge / Powered by OpenAlgo" watermark (20 Dec): credit when the
    // image is reposted, without sitting over the chart.
    // PLOT_WATERMARK (config), rendered into #paCurveWatermark by the template.
    var BRAND_HANDLE = ((document.getElementById('paCurveWatermark') || {}).textContent || '').trim();
    function watermarkHtml() {
        if (!BRAND_HANDLE) return '';
        return '<div class="absolute pointer-events-none select-none text-xs text-base-content/40" style="z-index:2;right:64px;bottom:30px">' + BRAND_HANDLE + '</div>';
    }

    function drawBars(buckets) {
        var host = $('paBarChart');
        var p = palette();
        var dark = isDark();
        var unit = axisUnit([buckets.map(function (b) { return b.value; })]);
        var name = S.breakdown === 'week' ? 'Week' : S.breakdown === 'month' ? 'Month' : 'Day';
        $('paBarAxisTitle').textContent = name + ' P&L (' + unit.label + ')';
        var chart = LightweightCharts.createChart(host, axisChartOptions(host.clientWidth, host.clientHeight, unit, { top: 0.1, bottom: 0.1 }));
        var bars = chart.addSeries(LightweightCharts.HistogramSeries, { priceLineVisible: false, lastValueVisible: false, base: 0 });
        onLeft([bars]);
        var up = PM.positive(dark);
        var down = PM.negative(dark);
        bars.setData(buckets.map(function (b) { return { time: b.start, value: b.value, color: b.value >= 0 ? up : down }; }));
        chart.timeScale().fitContent();
        var byStart = {};
        buckets.forEach(function (b) { byStart[b.start] = b; });
        var tip = $('paBarTip');
        chart.subscribeCrosshairMove(function (param) {
            var b = param.time ? byStart[String(param.time)] : null;
            if (!param.point || !b || param.point.x < 0 || param.point.y < 0) { tip.classList.add('hidden'); return; }
            tip.innerHTML = '<div class="mb-1 font-medium">' + esc(b.label) + ' (' + b.days + ' day' + (b.days === 1 ? '' : 's') + ')</div><div class="font-mono">' + money(b.value) + '</div>';
            tip.classList.remove('hidden');
            tip.style.left = Math.min(AXIS_GUTTER + param.point.x + 16, host.clientWidth - 200) + 'px';
            tip.style.top = Math.max(param.point.y - 20, 0) + 'px';
        });
        S.barChart = chart;
        window.addEventListener('resize', onResize);
    }

    function csvEscape(value) {
        var s = String(value == null ? '' : value);
        if (/^[=+\-@]/.test(s)) s = "'" + s;
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }

    function paExportBreakdown() {
        if (!S.model) return;
        var view = S.breakdown;
        var name = 'pnl_' + view + '_' + S.raw.start + '_' + S.raw.end;
        if (S.brMode === 'chart') {
            var el = $('paBrCapture');
            if (!el || typeof html2canvas !== 'function') return;
            html2canvas(el, { backgroundColor: isDark() ? '#1f2937' : '#ffffff', scale: 2, logging: false, useCORS: true })
                .then(function (canvas) { downloadCanvas(canvas, name + '.png'); });
            return;
        }
        var headers, rows;
        if (view === 'scrip') {
            headers = ['Symbol', 'Exchange', 'Product', 'Closed Qty', 'Buy Value', 'Sell Value', 'Realized P&L', 'Open Qty', 'Avg Price', 'LTP', 'Unrealized P&L'];
            rows = scripRows().map(function (r) {
                return [r.symbol, r.exchange, r.product || '', r.closedQuantity, r.buyValue.toFixed(2), r.sellValue.toFixed(2), r.realized.toFixed(2),
                    r.openQuantity, r.averagePrice === null ? '' : r.averagePrice.toFixed(2), r.ltp === null ? '' : r.ltp.toFixed(2),
                    r.unrealized === null ? '' : r.unrealized.toFixed(2)];
            });
        } else {
            headers = [view === 'day' ? 'Date' : view === 'week' ? 'Week of' : 'Month', 'Days', 'P&L', 'Cumulative'];
            rows = PM.bucketize(S.model.series.dates, S.model.series.total, view).map(function (b) {
                return [b.start, b.days, b.value.toFixed(2), b.cumulative.toFixed(2)];
            });
        }
        if (!rows.length) return;
        var csv = [headers].concat(rows).map(function (row) { return row.map(csvEscape).join(','); }).join('\n');
        var url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        var a = document.createElement('a');
        a.href = url;
        a.download = name + '.csv';
        a.click();
        URL.revokeObjectURL(url);
    }

    // ------------------------------------------------------------ controls
    function paToggle(bodyId, chevronId) {
        var body = $(bodyId);
        var hidden = body.classList.toggle('hidden');
        $(chevronId).innerHTML = hidden ? '&#9656;' : '&#9662;';
    }

    function updateFetchState() {
        $('paFetchBtn').disabled = !isReady();
    }

    function paOnControlChange() {
        updateFetchState();
        // Unrealized and Combined mean something only for Equity; keep Fetch honest.
        if (S.raw && isReady()) paFetch();
    }

    function paOnPnlTypeChange() {
        updateFetchState();
        if (S.raw) renderAll();
    }

    function onFiltersChanged(symbolChanged) {
        if (!S.raw) { renderTags(); return; }
        if (symbolChanged && segmentValue() === 'equity') {
            renderTags();
            paFetch();
        } else {
            renderAll();
        }
    }

    function paOnSymbolInput() {
        S.filters.symbol = $('paFilterSymbol').value;
        clearTimeout(S.symbolTimer);
        S.symbolTimer = setTimeout(function () { onFiltersChanged(true); }, 400);
    }

    function paClearFilters() {
        S.filters = { symbol: '', strategies: [], exchanges: [], products: [] };
        $('paFilterSymbol').value = '';
        onFiltersChanged(true);
    }

    function onAccountFilterChange() {
        if (S.raw && isReady()) paFetch();
    }

    function paSubmitImport() {
        var accountId = $('paImportAccount').value;
        var fileInput = $('paImportFile');
        var errorEl = $('paImportError');
        var submitBtn = $('paImportSubmitBtn');
        errorEl.classList.add('hidden');
        if (!fileInput.files.length) {
            errorEl.textContent = 'Please select a CSV file';
            errorEl.classList.remove('hidden');
            return;
        }
        var formData = new FormData();
        formData.append('account_id', accountId);
        formData.append('file', fileInput.files[0]);
        submitBtn.disabled = true;
        fetch(S.importUrl, { method: 'POST', body: formData })
            .then(function (r) { return r.json(); })
            .then(function (result) {
                if (result.status !== 'success') throw new Error(result.message || 'Failed to import CSV');
                $('paImportModal').close();
                fileInput.value = '';
                if (typeof showToast === 'function') showToast('CSV imported', 'success');
                if (S.raw && isReady()) paFetch();
            })
            .catch(function (err) {
                errorEl.textContent = err.message || 'Failed to import CSV';
                errorEl.classList.remove('hidden');
            })
            .then(function () { submitBtn.disabled = false; });
    }

    // ------------------------------------------------------------ share
    // Daily post caption built from the same numbers as the summary cards.
    // Opens X's compose window with the text and copies the curve image to the
    // clipboard (intent links can't carry an image, so the user pastes it).
    var SHARE_LIMIT = 280;
    var SHARE_CHART_WIDTH = 1100;
    var SHARE_BARS_HEIGHT = 200;
    // Room left of each share chart for its rotated axis title.
    var SHARE_TITLE_GUTTER = 22;
    var SEGMENT_TITLES = {
        all: 'Combined', equity: 'Equity', fno: 'Futures & Options',
        currency: 'Currency', commodity: 'Commodity', mutual_fund: 'Mutual Funds'
    };
    var SHARE_TAGS = {
        equity: '#AlgoTrading #NSE',
        fno: '#AlgoTrading #OptionSelling #Nifty'
    };

    // "+₹18,004" / "-₹26,274": explicit sign, whole rupees, Indian grouping.
    function capMoney(value) {
        var v = Math.round(Number(value) || 0);
        return (v < 0 ? '-' : '+') + '₹' + Math.abs(v).toLocaleString('en-IN');
    }

    // 'YYYY-MM-DD' -> '5 May' or '5 May 2026'
    function shareDate(iso, withYear) {
        var p = String(iso).split('-');
        var text = Number(p[2]) + ' ' + MONTHS[Number(p[1]) - 1];
        return withYear ? text + ' ' + p[0] : text;
    }

    function shareExtraOn(id) {
        var el = document.querySelector('[data-share-extra="' + id + '"]');
        return !!(el && el.checked);
    }

    function shareTitle() {
        var s = S.model.series;
        var seg = segmentValue();
        return (SEGMENT_TITLES[seg] || seg) + ' Algo | ' + shareDate(s.dates[s.dates.length - 1], true);
    }

    function buildShareCaption() {
        if (!S.model || !S.model.series.dates.length) return '';
        var s = S.model.series;
        var n = summaryNumbers();
        var last = s.dates.length - 1;
        var netName = n.type === 'realized' ? 'Realized P&L' : n.type === 'unrealized' ? 'Unrealized P&L' : 'Net P&L';
        var sameYear = S.raw.start.slice(0, 4) === s.dates[last].slice(0, 4);
        // Only Equity has a daily mark-to-market curve; every other segment (and
        // the Realized type) is built from closed trades, so say which it is.
        var dayLabel = 'Day P&L';
        if (!S.model.hasCurve || n.type === 'realized') dayLabel += ' (booked)';
        else if (n.type === 'unrealized') dayLabel += ' (unrealised)';
        var lines = [
            shareTitle(),
            '',
            dayLabel + ': ' + capMoney(s.total[last]),
            netName + ': ' + capMoney(n.net) + ' | ' + n.summary.activeDays + ' days (since ' + shareDate(S.raw.start, !sameYear) + ')',
            'Current drawdown: ' + (n.now.atHigh ? 'none, at a new high' : capMoney(n.now.depth))
        ];
        var sm = n.summary;
        if (shareExtraOn('maxdd')) lines.push('Max drawdown: ' + capMoney(n.dd.depth));
        if (shareExtraOn('wins')) lines.push('Win days: ' + pct(sm.winRate) + ' (' + sm.winDays + ' up, ' + sm.lossDays + ' down)');
        if (shareExtraOn('pf')) lines.push('Profit factor: ' + ratio(sm.profitFactor));
        if (shareExtraOn('avg')) {
            lines.push('Average win / loss day: ' + (sm.avgWinDay === null ? '-' : capMoney(sm.avgWinDay)) +
                ' / ' + (sm.avgLossDay === null ? '-' : capMoney(sm.avgLossDay)));
        }
        if (shareExtraOn('bw')) {
            lines.push('Best / worst day: ' + (sm.bestDay ? capMoney(sm.bestDay.value) : '-') +
                ' / ' + (sm.worstDay ? capMoney(sm.worstDay.value) : '-'));
        }
        // Booked vs open, on by default: a green day with a red net (or the other
        // way round) reads oddly without it. Only meaningful when the curve carries
        // both halves (Equity, net type), so skip it for booked-only segments.
        if (shareExtraOn('split') && S.model.hasCurve && n.type === 'combined' && n.unrealized !== null) {
            lines.push('', 'Booked ' + capMoney(n.realized) + ', open ' + capMoney(n.unrealized) + '.');
        }
        var tags = SHARE_TAGS[segmentValue()] || '#AlgoTrading';
        lines.push('', tags);
        return lines.join('\n');
    }

    function paShareCount() {
        var len = $('paShareText').value.length;
        var el = $('paShareCount');
        el.textContent = len + ' / ' + SHARE_LIMIT;
        el.classList.toggle('text-error', len > SHARE_LIMIT);
    }

    function paShareRefresh() {
        $('paShareText').value = buildShareCaption();
        paShareCount();
    }

    function nextPaint() {
        return new Promise(function (resolve) {
            var done = false;
            function finish() { if (!done) { done = true; resolve(); } }
            requestAnimationFrame(function () { requestAnimationFrame(finish); });
            setTimeout(finish, 400);
        });
    }

    // The lines that are on in the legend, plus the drawdown pane, drawn in an
    // off-screen chart of a fixed width so the image ignores the Chart/Table view
    // and the window size.
    function shareChartShot(lines, unit) {
        var series = S.model.series;
        var cum = PM.cumulative(series.total);
        var dd = PM.drawdown(series.dates, cum);
        var host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:-10000px;top:0;width:' + SHARE_CHART_WIDTH + 'px;height:500px;';
        document.body.appendChild(host);
        var chart = LightweightCharts.createChart(host, axisChartOptions(SHARE_CHART_WIDTH, 500, unit));
        var all = [];
        lines.forEach(function (line) {
            var s = chart.addSeries(LightweightCharts.LineSeries, {
                color: line.color, lineWidth: line.width, priceLineVisible: false, lastValueVisible: false
            }, 0);
            s.setData(series.dates.map(function (date, i) { return { time: date, value: line.values[i] }; }));
            all.push(s);
        });
        var dds = addDrawdownPane(chart, series.dates, dd);
        onLeft(all.concat([dds.ddSeries, dds.mddSeries]));
        chart.timeScale().fitContent();
        return nextPaint().then(function () {
            try {
                return chart.takeScreenshot();
            } finally {
                chart.remove();
                document.body.removeChild(host);
            }
        });
    }

    // The lines for the Share image: what is on in the legend (Total if
    // everything is off), with strategy names replaced by "Strategy 1, 2..."
    // so a posted image never names a strategy.
    function shareLines() {
        var strategyNo = {};
        var n = 0;
        S.model.strategyNames.forEach(function (name) {
            if (name !== PM.UNTAGGED) strategyNo[name] = ++n;
        });
        var all = curveLines();
        var on = all.filter(function (l) { return !lineHidden(l.name); });
        if (!on.length) on = [all[0]];
        return on.map(function (l) {
            var label = l.name === PM.UNTAGGED ? 'Untagged'
                : strategyNo[l.name] ? 'Strategy ' + strategyNo[l.name] : l.name;
            return { name: label, color: l.color, width: l.width, values: l.values };
        });
    }

    function roundedRect(ctx, x, y, w, h, r) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }

    // The curve card as it looks on the page, without its buttons, hint line
    // or tooltip: heading, a pill per line, the chart with its drawdown pane and
    // watermark, and the footnote. Sizes are CSS pixels times k, where k maps
    // the screenshot's own pixels back to the 1100px chart it was taken from.
    function shareCardCanvas(shot, lines, unit) {
        var k = shot.width / SHARE_CHART_WIDTH;
        var chartH = shot.height / k;
        var dark = isDark();
        var c = dark
            ? { page: '#0b0b0b', card: '#171717', border: '#2e2e2e', text: '#fafafa', muted: '#a3a3a3', wm: 'rgba(166, 173, 187, 0.2)' }
            : { page: '#f4f4f5', card: '#ffffff', border: '#e4e4e7', text: '#0b0b0b', muted: '#71717a', wm: 'rgba(0, 0, 0, 0.12)' };
        var margin = 20, pad = 20;
        var cardW = SHARE_TITLE_GUTTER + SHARE_CHART_WIDTH + 2 * pad;
        var pills = lines.length > 1;
        var chartTop = margin + pad + (pills ? 58 : 28);
        var cardH = chartTop + chartH + pad - margin;
        var out = document.createElement('canvas');
        out.width = Math.round((cardW + 2 * margin) * k);
        out.height = Math.round((cardH + 2 * margin) * k);
        var ctx = out.getContext('2d');
        ctx.scale(k, k);
        ctx.fillStyle = c.page;
        ctx.fillRect(0, 0, out.width / k, out.height / k);
        roundedRect(ctx, margin, margin, cardW, cardH, 10);
        ctx.fillStyle = c.card;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = c.border;
        ctx.stroke();

        var left = margin + pad;
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = c.text;
        ctx.font = '600 16px sans-serif';
        ctx.fillText($('paCurveTitle').textContent, left, margin + pad + 14);

        ctx.font = '12px sans-serif';
        var pillX = left;
        var pillY = margin + pad + 26;
        (pills ? lines : []).forEach(function (line) {
            var pillW = ctx.measureText(line.name).width + 34;
            roundedRect(ctx, pillX, pillY, pillW, 24, 12);
            ctx.strokeStyle = c.border;
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(pillX + 12, pillY + 12, 4, 0, Math.PI * 2);
            ctx.fillStyle = line.color;
            ctx.fill();
            ctx.fillStyle = c.text;
            ctx.fillText(line.name, pillX + 22, pillY + 16);
            pillX += pillW + 6;
        });

        var plotLeft = left + SHARE_TITLE_GUTTER;
        ctx.drawImage(shot, 0, 0, shot.width, shot.height, plotLeft, chartTop, SHARE_CHART_WIDTH, chartH);
        // The handle, small, bottom-right of the P&L pane (above the drawdown pane).
        ctx.textAlign = 'right';
        ctx.fillStyle = c.muted;
        ctx.font = '13px Arial, sans-serif';
        if (BRAND_HANDLE) ctx.fillText(BRAND_HANDLE, plotLeft + SHARE_CHART_WIDTH - 70, chartTop + CURVE_PANE - 12);
        ctx.textAlign = 'left';
        axisTitle(ctx, 'Cumulative P&L (' + unit.label + ')', left + 10, chartTop + CURVE_PANE / 2, c.muted);
        axisTitle(ctx, 'Drawdown (' + unit.label + ')', left + 10, chartTop + CURVE_PANE + DRAWDOWN_PANE / 2, c.muted);
        return out;
    }

    // A rotated axis title, centred on y, in the gutter at x.
    function axisTitle(ctx, text, x, y, color) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.fillStyle = color;
        ctx.font = '12px sans-serif';
        ctx.fillText(text, 0, 0);
        ctx.restore();
    }

    // The Breakdown period for the Share image: the one shown on the page, or
    // Day when the page shows scrips (a list, not a time series).
    function shareBarPeriod() {
        return S.breakdown === 'week' || S.breakdown === 'month' ? S.breakdown : 'day';
    }

    // The Breakdown bars, off-screen at the curve's width and axis width, so
    // each bar sits under its day on the curve.
    function shareBarsShot(buckets, unit) {
        var p = palette();
        var dark = isDark();
        var host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:-10000px;top:0;width:' + SHARE_CHART_WIDTH + 'px;height:' + SHARE_BARS_HEIGHT + 'px;';
        document.body.appendChild(host);
        var chart = LightweightCharts.createChart(host, axisChartOptions(SHARE_CHART_WIDTH, SHARE_BARS_HEIGHT, unit, { top: 0.1, bottom: 0.1 }));
        var bars = chart.addSeries(LightweightCharts.HistogramSeries, { priceLineVisible: false, lastValueVisible: false, base: 0 });
        var up = PM.positive(dark);
        var down = PM.negative(dark);
        bars.setData(buckets.map(function (b) { return { time: b.start, value: b.value, color: b.value >= 0 ? up : down }; }));
        onLeft([bars]);
        chart.timeScale().fitContent();
        return nextPaint().then(function () {
            try {
                return chart.takeScreenshot();
            } finally {
                chart.remove();
                document.body.removeChild(host);
            }
        });
    }

    // The Breakdown card under the curve card: heading and the bars. Same page
    // margins and card width as the curve card, at the same scale k.
    function shareBarsCanvas(shot, curveShot, title, unit) {
        var k = curveShot.width / SHARE_CHART_WIDTH;
        var barsH = shot.height / k;
        var c = shareColors();
        var margin = 20, pad = 20;
        var cardW = SHARE_TITLE_GUTTER + SHARE_CHART_WIDTH + 2 * pad;
        var chartTop = pad;
        var cardH = chartTop + barsH + pad;
        var out = document.createElement('canvas');
        out.width = Math.round((cardW + 2 * margin) * k);
        out.height = Math.round((cardH + margin) * k);
        var ctx = out.getContext('2d');
        ctx.scale(k, k);
        ctx.fillStyle = c.page;
        ctx.fillRect(0, 0, out.width / k, out.height / k);
        roundedRect(ctx, margin, 0, cardW, cardH, 10);
        ctx.fillStyle = c.card;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = c.border;
        ctx.stroke();
        ctx.textBaseline = 'alphabetic';
        ctx.drawImage(shot, 0, 0, shot.width, shot.height, margin + pad + SHARE_TITLE_GUTTER, chartTop, SHARE_CHART_WIDTH, barsH);
        axisTitle(ctx, title + ' (' + unit.label + ')',
            margin + pad + 10, chartTop + (barsH - 26) / 2, c.muted);
        return out;
    }

    // Stack canvases of the same width, top to bottom.
    function stackCanvases(parts) {
        var out = document.createElement('canvas');
        out.width = parts[0].width;
        out.height = parts.reduce(function (h, p) { return h + p.height; }, 0);
        var ctx = out.getContext('2d');
        var y = 0;
        parts.forEach(function (p) { ctx.drawImage(p, 0, y); y += p.height; });
        return out;
    }

    function shareColors() {
        return isDark()
            ? { page: '#0b0b0b', card: '#171717', border: '#2e2e2e', text: '#fafafa', muted: '#a3a3a3', up: '#4ade80', down: '#f87171' }
            : { page: '#f4f4f5', card: '#ffffff', border: '#e4e4e7', text: '#0b0b0b', muted: '#71717a', up: '#16a34a', down: '#dc2626' };
    }

    // Draw "label value" runs left to right on one baseline; each run is
    // [text, color, font].
    function drawRuns(ctx, x, y, runs) {
        runs.forEach(function (r) {
            ctx.font = r[2];
            ctx.fillStyle = r[1];
            ctx.fillText(r[0], x, y);
            x += ctx.measureText(r[0]).width;
        });
    }

    // Header line and the two headline cards (net P&L, drawdown) above the
    // curve card, at the curve card's scale k. The secondary stats stay out,
    // so the image has the same shape every day.
    function shareImageCanvas(curve, shot) {
        var k = shot.width / SHARE_CHART_WIDTH;
        var c = shareColors();
        var margin = 20, gap = 16, cardH = 124, headH = 34;
        var width = curve.width / k;
        var netW = (width - 2 * margin - gap) * 2 / 5;
        var ddW = (width - 2 * margin - gap) - netW;
        var topH = margin + headH + cardH;
        var out = document.createElement('canvas');
        out.width = curve.width;
        out.height = Math.round(topH * k) + curve.height;
        var ctx = out.getContext('2d');
        ctx.scale(k, k);
        ctx.fillStyle = c.page;
        ctx.fillRect(0, 0, width, topH + 1);
        ctx.textBaseline = 'alphabetic';

        var s = S.model.series;
        var seg = segmentValue();
        var last = s.dates[s.dates.length - 1];
        var sameYear = S.raw.start.slice(0, 4) === last.slice(0, 4);
        ctx.fillStyle = c.text;
        ctx.font = '600 18px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText((SEGMENT_TITLES[seg] || seg) + ' Algo \u00b7 ' + shareDate(S.raw.start, !sameYear) + ' to ' + shareDate(last, true),
            width / 2, margin + 14);
        ctx.textAlign = 'left';

        var n = summaryNumbers();
        var tone = function (v) { return v >= 0 ? c.up : c.down; };
        var top = margin + headH;
        [[margin, netW], [margin + netW + gap, ddW]].forEach(function (box) {
            roundedRect(ctx, box[0], top, box[1], cardH, 10);
            ctx.fillStyle = c.card;
            ctx.fill();
            ctx.lineWidth = 1;
            ctx.strokeStyle = c.border;
            ctx.stroke();
        });

        // Net P&L card.
        var x = margin + 18;
        ctx.fillStyle = c.muted;
        ctx.font = '12px sans-serif';
        ctx.fillText(n.type === 'realized' ? 'Net realized P&L' : n.type === 'unrealized' ? 'Unrealized P&L' : 'Net P&L (realized + unrealized)', x, top + 24);
        ctx.fillStyle = tone(n.net);
        ctx.font = 'bold 32px sans-serif';
        ctx.fillText(money(n.net), x, top + 80);
        var split = [['Realized ', c.muted, '13px sans-serif'], [money(n.realized), tone(n.realized), '600 13px sans-serif']];
        split.push(['     Unrealized ', c.muted, '13px sans-serif']);
        split.push(n.unrealized === null ? ['not available', c.muted, '13px sans-serif'] : [money(n.unrealized), tone(n.unrealized), '600 13px sans-serif']);
        drawRuns(ctx, x, top + 104, split);

        // Drawdown card: current and max side by side, split by a rule.
        x = margin + netW + gap + 18;
        var colW = (ddW - 36) / 2;
        ctx.fillStyle = c.muted;
        ctx.font = '12px sans-serif';
        ctx.fillText('Drawdown', x, top + 24);
        ctx.strokeStyle = c.border;
        ctx.beginPath();
        ctx.moveTo(x + colW, top + 36);
        ctx.lineTo(x + colW, top + cardH - 14);
        ctx.stroke();
        [[x, 'Current', money(n.now.depth), n.now.atHigh ? c.up : c.down, nowDrawdownText(n.now)],
         [x + colW + 16, 'Max', money(n.dd.depth), n.dd.depth < 0 ? c.down : c.up, maxDrawdownText(n.dd)]].forEach(function (col) {
            ctx.fillStyle = c.muted;
            ctx.font = '12px sans-serif';
            ctx.fillText(col[1], col[0], top + 44);
            ctx.fillStyle = col[3];
            ctx.font = 'bold 32px sans-serif';
            ctx.fillText(col[2], col[0], top + 80);
            ctx.fillStyle = c.muted;
            ctx.font = '12px sans-serif';
            ctx.fillText(col[4], col[0], top + 104);
        });

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(curve, 0, Math.round(topH * k));
        return out;
    }

    function shareImageBlob() {
        if (!S.model || !S.model.series.dates.length) return Promise.resolve(null);
        var lines = shareLines();
        var period = shareBarPeriod();
        var buckets = PM.bucketize(S.model.series.dates, S.model.series.total, period);
        var title = (period === 'day' ? 'Day' : period === 'week' ? 'Week' : 'Month') + ' P&L';
        var unit = curveUnit();
        var barUnit = axisUnit([buckets.map(function (b) { return b.value; })]);
        return shareChartShot(lines, unit).then(function (shot) {
            return shareBarsShot(buckets, barUnit).then(function (barsShot) {
                var body = stackCanvases([shareCardCanvas(shot, lines, unit), shareBarsCanvas(barsShot, shot, title, barUnit)]);
                var canvas = shareImageCanvas(body, shot);
                return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/png'); });
            });
        }).catch(function (err) {
            console.error('Share image failed:', err);
            return null;
        });
    }

    // navigator.clipboard.write() has to be called inside the click's
    // user-activation window, so the pending blob goes in as a Promise.
    function prepareShareImage() {
        var hint = $('paShareImageHint');
        var noChart = 'Could not prepare the chart image - use the download button and attach it manually.';
        var blobPromise = shareImageBlob();
        if (!(navigator.clipboard && window.ClipboardItem)) {
            blobPromise.then(function (blob) {
                hint.textContent = blob
                    ? 'Clipboard image copy is not supported in this browser - use the download button and attach it manually.'
                    : noChart;
            });
            return;
        }
        var failed = false;
        var tracked = blobPromise.then(function (blob) {
            if (!blob) failed = true;
            return blob;
        });
        navigator.clipboard.write([new ClipboardItem({ 'image/png': tracked })])
            .then(function () {
                hint.textContent = 'Image copied to your clipboard - paste it (Ctrl+V) into the compose window that opens.';
            })
            .catch(function (err) {
                console.error('Clipboard write failed:', err);
                hint.textContent = failed ? noChart : 'Could not copy the image automatically - use the download button and attach it manually.';
            });
    }

    function paOpenShare() {
        if (!S.model) return;
        var caption = buildShareCaption();
        if (!caption) {
            if (typeof showToast === 'function') showToast('No P&L days in this selection, nothing to share', 'warning');
            return;
        }
        $('paShareText').value = caption;
        paShareCount();
        $('paShareImageHint').textContent = 'Preparing chart image...';
        $('paShareModal').showModal();
        prepareShareImage();
    }

    function paShareToX() {
        var text = $('paShareText').value;
        if (!text) return;
        window.open('https://twitter.com/intent/tweet?text=' + encodeURIComponent(text), '_blank', 'noopener');
    }

    function init(cfg) {
        S.dataUrl = cfg.dataUrl;
        S.importUrl = cfg.importUrl;
        var end = new Date();
        var start = new Date();
        start.setDate(start.getDate() - 30);
        $('paStartDate').value = dateStr(start);
        $('paEndDate').value = dateStr(end);
        $('paEndDate').max = dateStr(end);
        renderDateRangePresets('paDatePresets', S.presetKey, function (s, e, key) {
            S.presetKey = key;
            $('paStartDate').value = s;
            $('paEndDate').value = e;
            if (isReady()) paFetch();
        });
        document.addEventListener('keydown', function (event) {
            if (event.altKey && !event.ctrlKey && !event.metaKey && String(event.key).toLowerCase() === 'r') {
                event.preventDefault();
                // The scale only: filters and line toggles stay as they are.
                if (S.curveChart) S.curveChart.timeScale().fitContent();
                if (S.barChart) S.barChart.timeScale().fitContent();
            }
        });
        paSetBreakdownMode('chart');
        updateFetchState();
        // Charts, legend dots and the calendar take their colours when drawn,
        // so a theme switch while the page is open redraws them; otherwise the
        // dark theme's white Total line stays white on the light background.
        new MutationObserver(function () {
            if (!S.model) return;
            renderCalendar();
            renderSummary();
            if (S.curveView === 'chart') renderCurve();
            renderStrategies();
            renderBreakdown();
        }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }

    window.PnlAnalysisPage = { init: init };
    window.paFetch = paFetch;
    window.paOnControlChange = paOnControlChange;
    window.paOnPnlTypeChange = paOnPnlTypeChange;
    window.paToggle = paToggle;
    window.paToggleMoreStats = paToggleMoreStats;
    window.paSetCurveView = paSetCurveView;
    window.paDownloadCurvePng = paDownloadCurvePng;
    window.paSetBreakdown = paSetBreakdown;
    window.paSetBreakdownMode = paSetBreakdownMode;
    window.paExportBreakdown = paExportBreakdown;
    window.paOnSymbolInput = paOnSymbolInput;
    window.paClearFilters = paClearFilters;
    window.paSubmitImport = paSubmitImport;
    window.paOpenShare = paOpenShare;
    window.paShareRefresh = paShareRefresh;
    window.paShareCount = paShareCount;
    window.paShareToX = paShareToX;
    window.onPnlAnalysisAccountFilterChange = onAccountFilterChange;
})();
