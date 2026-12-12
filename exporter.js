/*
 * TableSnap shared exporter.
 * Pure data logic (grid building, CSV / TSV) + DOM extraction helpers.
 * Works in: the extension content script, the extension popup, the companion
 * web tool and Node (tests). No dependencies, no network, no eval.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) { module.exports = api; }
  root.TableSnapExporter = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var MAX_SPAN = 1000; // sanity cap for absurd colspan/rowspan values

  /** Normalise whitespace in a cell: nbsp -> space, collapse runs, trim lines. */
  function cleanText(s) {
    if (s == null) return "";
    s = String(s).replace(/\u00a0/g, " ").replace(/[\u200b\u200c\u200d\ufeff]/g, "");
    s = s.replace(/\r\n?/g, "\n");
    var lines = s.split("\n").map(function (l) { return l.replace(/[ \t\f\v]+/g, " ").trim(); });
    return lines.filter(function (l) { return l !== ""; }).join("\n");
  }

  function clampSpan(n) {
    n = parseInt(n, 10);
    if (!isFinite(n) || n < 1) return 1;
    return n > MAX_SPAN ? MAX_SPAN : n;
  }

  /**
   * Build a rectangular grid from row descriptors.
   * rows: Array<{ hidden?: boolean, header?: boolean, cells: Array<{text, colSpan?, rowSpan?, hidden?, header?}> }>
   * Spanned cells repeat the value in every slot they cover (best for CSV / Sheets / pivoting).
   * Hidden rows are dropped; columns where every real cell is hidden are dropped.
   * Returns { rows: string[][], hasHeader: boolean, headerRows: number }
   */
  function buildGrid(rows) {
    var grid = [];      // grid[r][c] = { text, hidden } | undefined
    var rowMeta = [];
    var ri, ci, cell, r, c, cs, rs, rr, cc, cur;
    for (ri = 0; ri < rows.length; ri++) {
      var row = rows[ri];
      grid[ri] = grid[ri] || [];
      rowMeta[ri] = { hidden: !!row.hidden, header: !!row.header };
      var col = 0;
      for (ci = 0; ci < row.cells.length; ci++) {
        cell = row.cells[ci];
        while (grid[ri][col]) col++;
        cs = clampSpan(cell.colSpan);
        rs = clampSpan(cell.rowSpan);
        for (rr = 0; rr < rs; rr++) {
          var gr = ri + rr;
          if (gr >= rows.length + MAX_SPAN) break;
          grid[gr] = grid[gr] || [];
          for (cc = 0; cc < cs; cc++) {
            if (!grid[gr][col + cc]) {
              grid[gr][col + cc] = { text: cleanText(cell.text), hidden: !!cell.hidden };
            }
          }
        }
        col += cs;
      }
    }
    var nRows = rows.length; // rowspans that overflow past the last row are cut
    var width = 0;
    for (r = 0; r < nRows; r++) { cur = grid[r] || []; if (cur.length > width) width = cur.length; }

    // Which columns are entirely hidden?
    var keepCol = [];
    for (c = 0; c < width; c++) {
      var seen = false, anyVisible = false;
      for (r = 0; r < nRows; r++) {
        if (rowMeta[r].hidden) continue;
        var s = grid[r] && grid[r][c];
        if (s) { seen = true; if (!s.hidden) { anyVisible = true; break; } }
      }
      keepCol.push(!seen || anyVisible);
    }

    var out = [];
    var headerRows = 0, headerOpen = true;
    for (r = 0; r < nRows; r++) {
      if (rowMeta[r].hidden) continue;
      var line = [];
      for (c = 0; c < width; c++) {
        if (!keepCol[c]) continue;
        var slot = grid[r] && grid[r][c];
        line.push(slot && !slot.hidden ? slot.text : ""); // hidden cell inside a visible column: blanked, never leaked
      }
      out.push(line);
      if (headerOpen && rowMeta[r].header) headerRows++; else headerOpen = false;
    }
    // drop fully-empty trailing rows / columns
    while (out.length && out[out.length - 1].every(isEmpty)) out.pop();
    var w = 0;
    out.forEach(function (l) { for (var k = l.length - 1; k >= 0; k--) { if (l[k] !== "") { if (k + 1 > w) w = k + 1; break; } } });
    out = out.map(function (l) { return l.slice(0, w); });
    return { rows: out, hasHeader: headerRows > 0, headerRows: headerRows };
  }
  function isEmpty(v) { return v === ""; }

  /** RFC 4180 CSV. Quotes fields containing comma, quote, CR/LF. Rows end with CRLF. */
  function toCSV(rows, opts) {
    opts = opts || {};
    var delim = opts.delimiter || ",";
    var re = new RegExp('[' + (delim === "\t" ? "\\t" : delim) + '"\\r\\n]');
    var out = new Array(rows.length);
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], parts = new Array(r.length);
      for (var j = 0; j < r.length; j++) {
        var v = String(r[j] == null ? "" : r[j]);
        parts[j] = re.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      }
      out[i] = parts.join(delim);
    }
    var text = out.join("\r\n") + (out.length ? "\r\n" : "");
    return (opts.bom ? "\uFEFF" : "") + text;
  }

  /** TSV for clipboard (Google Sheets / Excel). Fields with tab/newline/quote are quoted. */
  function toTSV(rows) {
    var out = new Array(rows.length);
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], parts = new Array(r.length);
      for (var j = 0; j < r.length; j++) {
        var v = String(r[j] == null ? "" : r[j]);
        parts[j] = /[\t\r\n"]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      }
      out[i] = parts.join("\t");
    }
    return out.join("\n");
  }

  /** Parse delimited text (TSV/CSV, quotes supported) into rows. Used by the web tool for pasted text. */
  function parseDelimited(text, delim) {
    delim = delim || "\t";
    var rows = [], row = [], field = "", inQ = false, i = 0, ch;
    text = String(text).replace(/^\uFEFF/, "");
    while (i < text.length) {
      ch = text[i];
      if (inQ) {
        if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } inQ = false; i++; continue; }
        field += ch; i++; continue;
      }
      if (ch === '"' && field === "") { inQ = true; i++; continue; }
      if (ch === delim) { row.push(field); field = ""; i++; continue; }
      if (ch === "\r") { i++; continue; }
      if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
      field += ch; i++;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  // ---------------------------------------------------------------- DOM side

  function isHiddenEl(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden) return true;
    var doc = el.ownerDocument, view = doc && doc.defaultView;
    if (view && view.getComputedStyle && doc.contains(el)) {
      var cs = view.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return true;
      return false;
    }
    var st = (el.getAttribute("style") || "").toLowerCase().replace(/\s+/g, "");
    return st.indexOf("display:none") !== -1 || st.indexOf("visibility:hidden") !== -1;
  }

  function cellText(el) {
    var t;
    if (typeof el.innerText === "string" && el.ownerDocument.defaultView && el.isConnected) t = el.innerText;
    else t = nodeText(el);
    return cleanText(t);
  }

  // textContent that respects <br> and skips script/style (used when innerText is unavailable)
  function nodeText(node) {
    var out = "";
    for (var n = node.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) out += n.nodeValue.replace(/[ \t\r\n\f]+/g, " ");
      else if (n.nodeType === 1) {
        var tag = n.tagName.toLowerCase();
        if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template") continue;
        if (tag === "br") { out += "\n"; continue; }
        var block = /^(p|div|li|ul|ol|h[1-6]|tr|table|section|article)$/.test(tag);
        if (block) out += "\n";
        out += nodeText(n);
        if (block) out += "\n";
      }
    }
    return out;
  }

  function attrNum(el, name) { var v = el.getAttribute(name); return v == null ? 1 : v; }

  /** Row descriptors for a native <table>. */
  function nativeRows(table) {
    var trs = table.rows ? Array.prototype.slice.call(table.rows) : Array.prototype.slice.call(table.querySelectorAll("tr"));
    return trs.map(function (tr) {
      var cells = Array.prototype.slice.call(tr.cells || tr.children).filter(function (c) {
        var t = c.tagName.toLowerCase(); return t === "td" || t === "th";
      });
      var parentTag = tr.parentNode && tr.parentNode.tagName ? tr.parentNode.tagName.toLowerCase() : "";
      var allTh = cells.length > 0 && cells.every(function (c) { return c.tagName.toLowerCase() === "th"; });
      return {
        hidden: isHiddenEl(tr) || (tr.parentNode && tr.parentNode !== table && isHiddenEl(tr.parentNode)),
        header: parentTag === "thead" || allTh,
        cells: cells.map(function (c) {
          return { text: cellText(c), colSpan: attrNum(c, "colspan"), rowSpan: attrNum(c, "rowspan"), hidden: isHiddenEl(c) };
        })
      };
    });
  }

  var ARIA_CELL = { cell: 1, gridcell: 1, columnheader: 1, rowheader: 1 };

  /** Row descriptors for an ARIA table / grid. */
  function ariaRows(root) {
    var isOwner = function (el) { return el.closest('[role="table"],[role="grid"],[role="treegrid"],table') === root; };
    var rows = Array.prototype.slice.call(root.querySelectorAll('[role="row"]')).filter(isOwner);
    return rows.map(function (row) {
      var cells = Array.prototype.slice.call(row.querySelectorAll("[role]")).filter(function (c) {
        return ARIA_CELL[(c.getAttribute("role") || "").toLowerCase()] && c.closest('[role="row"]') === row;
      });
      var allHead = cells.length > 0 && cells.every(function (c) { return (c.getAttribute("role") || "").toLowerCase() === "columnheader"; });
      return {
        hidden: isHiddenEl(row),
        header: allHead,
        cells: cells.map(function (c) {
          return { text: cellText(c), colSpan: attrNum(c, "aria-colspan"), rowSpan: attrNum(c, "aria-rowspan"), hidden: isHiddenEl(c) };
        })
      };
    });
  }

  /** Extract { rows, hasHeader, headerRows } from a table element (native or ARIA). */
  function extractTable(el) {
    var native = el.tagName && el.tagName.toLowerCase() === "table";
    return buildGrid(native ? nativeRows(el) : ariaRows(el));
  }

  function isTableVisible(el) {
    var doc = el.ownerDocument, view = doc && doc.defaultView;
    if (!view || !el.isConnected) return true; // detached / parsed docs: assume visible
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) { if (isHiddenEl(n)) return false; }
    var rects = el.getClientRects();
    return !!(rects && rects.length > 0) || (el.offsetWidth > 0 || el.offsetHeight > 0);
  }

  /** Find all exportable tables under root. Returns [{el, grid}] with >=2 rows or >=2 cols and some content. */
  function findTables(root) {
    var seen = [], out = [];
    var all = root.querySelectorAll('table, [role="table"], [role="grid"], [role="treegrid"]');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (seen.indexOf(el) !== -1) continue;
      seen.push(el);
      if (!isTableVisible(el)) continue;
      var grid;
      try { grid = extractTable(el); } catch (e) { continue; }
      var rows = grid.rows.length, cols = rows ? Math.max.apply(null, grid.rows.map(function (r) { return r.length; })) : 0;
      if (!(rows >= 2 || cols >= 2)) continue;
      if (!grid.rows.some(function (r) { return r.some(function (v) { return v !== ""; }); })) continue;
      out.push({ el: el, grid: grid });
    }
    return out;
  }

  /** Human-friendly title for a table: caption, aria-label, nearest previous heading, else "Table N". */
  function tableTitle(el, index) {
    var t = "";
    var cap = el.querySelector && el.querySelector("caption");
    if (cap) t = cleanText(cap.textContent);
    if (!t) t = cleanText(el.getAttribute("aria-label") || "");
    if (!t && el.getAttribute("aria-labelledby")) {
      var ref = el.ownerDocument.getElementById(el.getAttribute("aria-labelledby").split(/\s+/)[0]);
      if (ref) t = cleanText(ref.textContent);
    }
    if (!t) t = cleanText(el.getAttribute("title") || "");
    if (!t) {
      var p = el.previousElementSibling, hops = 0;
      while (p && hops < 3 && !t) {
        if (/^H[1-6]$/.test(p.tagName)) t = cleanText(p.textContent);
        p = p.previousElementSibling; hops++;
      }
    }
    if (t.length > 80) t = t.slice(0, 77) + "...";
    return t || "Table " + (index + 1);
  }

  function slug(s, max) {
    s = String(s || "");
    if (s.normalize) s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    s = s.replace(/\u0142/g, "l").replace(/\u0141/g, "L");
    s = s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return (s || "table").slice(0, max || 60).replace(/-+$/g, "") || "table";
  }

  return {
    cleanText: cleanText, buildGrid: buildGrid, toCSV: toCSV, toTSV: toTSV, parseDelimited: parseDelimited,
    extractTable: extractTable, findTables: findTables, tableTitle: tableTitle, slug: slug
  };
});
