// Phones show a table marked .table-cards as one card per row (src/input.css).
// Each cell needs its column's heading as data-label; this writes it from the
// table's last header row, and again whenever rows are re-rendered or sorted.
(function () {
    'use strict';

    function headings(table) {
        var head = table.tHead;
        if (!head || !head.rows.length) return [];
        var names = [];
        Array.prototype.forEach.call(head.rows[head.rows.length - 1].cells, function (th) {
            var name = (th.textContent || '').replace(/\s+/g, ' ').trim();
            for (var i = 0; i < (th.colSpan || 1); i++) names.push(name);
        });
        return names;
    }

    function labelTable(table) {
        var names = headings(table);
        if (!names.length) return;
        Array.prototype.forEach.call(table.tBodies, function (body) {
            Array.prototype.forEach.call(body.rows, function (row) {
                var col = 0;
                Array.prototype.forEach.call(row.cells, function (cell) {
                    var label = cell.colSpan > 1 ? '' : (names[col] || '');
                    if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label);
                    col += cell.colSpan || 1;
                });
            });
        });
    }

    function labelAll() {
        Array.prototype.forEach.call(document.querySelectorAll('table.table-cards'), labelTable);
    }

    var pending = false;
    function schedule() {
        if (pending) return;
        pending = true;
        requestAnimationFrame(function () {
            pending = false;
            labelAll();
        });
    }

    function start() {
        labelAll();
        // Rows added or replaced later (live refresh, sorting, JS-built tables).
        new MutationObserver(function (records) {
            for (var i = 0; i < records.length; i++) {
                var nodes = records[i].addedNodes;
                for (var j = 0; j < nodes.length; j++) {
                    var n = nodes[j];
                    if (n.nodeType === 1 && (n.tagName === 'TR' || n.tagName === 'TBODY' || n.tagName === 'TABLE' || n.querySelector && n.querySelector('table.table-cards, tr'))) {
                        schedule();
                        return;
                    }
                }
            }
        }).observe(document.body, { childList: true, subtree: true });
    }

    // Holdings and Positions (.table-list) show three lines per row on phones;
    // a tap opens the rest of the row and its order buttons, a second tap
    // closes it. Taps on the buttons themselves do not toggle.
    var phone = window.matchMedia('(max-width: 767.98px)');
    document.addEventListener('click', function (e) {
        if (!phone.matches || !e.target.closest) return;
        var row = e.target.closest('table.table-list > tbody > tr');
        if (!row || row.classList.contains('group-header-row')) return;
        if (e.target.closest('button, a, input, select, textarea, label')) return;
        row.classList.toggle('row-open');
    });

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
