/* TableSnap web tool. 100% client-side: nothing you paste is ever sent anywhere. */
(function () {
  "use strict";
  var C = window.TABLESNAP_CONFIG || (typeof TABLESNAP_CONFIG !== "undefined" ? TABLESNAP_CONFIG : {});
  var $ = function (id) { return document.getElementById(id); };

  // ---- affiliate / install links come from config.js (used on every page) ----
  function wireLinks() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-aff='make']"), function (a) { if (C.AFFILIATE_MAKE_URL) a.href = C.AFFILIATE_MAKE_URL; });
    Array.prototype.forEach.call(document.querySelectorAll("[data-aff='n8n']"), function (a) { if (C.AFFILIATE_N8N_URL) a.href = C.AFFILIATE_N8N_URL; });
    Array.prototype.forEach.call(document.querySelectorAll("[data-install]"), function (a) { if (C.CHROME_STORE_URL) a.href = C.CHROME_STORE_URL; });
  }
  wireLinks();

  if (!$("input") || !window.TableSnapExporter || !window.TableSnapXlsx) return; // guide / privacy pages stop here

  var E = window.TableSnapExporter, X = window.TableSnapXlsx;
  var PREVIEW_ROWS = 200;
  var tables = [];     // [{ title, rows, hasHeader }]
  var current = 0;
  var toastTimer;

  var SAMPLE = '<table>\n' +
    '  <caption>Sample: sales by region (Q4)</caption>\n' +
    '  <thead>\n' +
    '    <tr><th rowspan="2">Region</th><th colspan="2">Revenue</th><th rowspan="2">Notes</th></tr>\n' +
    '    <tr><th>Oct</th><th>Nov</th></tr>\n' +
    '  </thead>\n' +
    '  <tbody>\n' +
    '    <tr><td>Wielkopolska</td><td>12 400</td><td>15 120</td><td>Best month: "Black Friday"</td></tr>\n' +
    '    <tr><td>Łódź &amp; okolice</td><td>8 250</td><td>9 010</td><td>Gąsiorowski, Żółkiewski</td></tr>\n' +
    '    <tr><td>Śląsk</td><td>10 980</td><td>11 340</td><td>Line one<br>Line two</td></tr>\n' +
    '    <tr><td>Małopolska</td><td colspan="2">n/a (migration)</td><td>—</td></tr>\n' +
    '  </tbody>\n' +
    '</table>';

  function toast(msg) {
    var t = $("toast"); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 2400);
  }
  function fmt(n) { return Number(n).toLocaleString("en-US"); }

  function showError(msg) {
    $("result").hidden = true;
    var e = $("error"); e.textContent = msg; e.hidden = !msg;
  }

  // ---- parsing ----------------------------------------------------------
  function parseInput(text) {
    var src = String(text || "").trim();
    if (!src) return { tables: [], error: "" };
    if (/<\s*(table|tr|td|th)[\s>]/i.test(src)) {
      if (!/<\s*table[\s>]/i.test(src)) src = "<table>" + src + "</table>";
      var doc = new DOMParser().parseFromString(src, "text/html"); // inert document: scripts never run, images never load
      var found = E.findTables(doc);
      var list = found.map(function (t, i) {
        return { title: E.tableTitle(t.el, i), rows: t.grid.rows, hasHeader: t.grid.hasHeader };
      });
      if (!list.length) return { tables: [], error: "I found a <table>, but it has no usable data (needs at least 2 rows or 2 columns with content)." };
      return { tables: list };
    }
    // Plain text: tab- or comma/semicolon-separated (e.g. copied from a spreadsheet or a CSV file)
    var delim = null;
    if (src.indexOf("\t") !== -1) delim = "\t";
    else if (/\n/.test(src) && src.indexOf(";") !== -1 && src.split(";").length > src.split(",").length) delim = ";";
    else if (/\n/.test(src) && src.indexOf(",") !== -1) delim = ",";
    if (!delim) return { tables: [], error: "No table found. Paste a <table>…</table>, or copy a table from a web page and paste it here." };
    var rows = E.parseDelimited(src, delim).map(function (r) { return r.map(E.cleanText); });
    var width = rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
    rows = rows.map(function (r) { while (r.length < width) r.push(""); return r; });
    return { tables: [{ title: "Pasted data", rows: rows, hasHeader: rows.length > 1 }] };
  }

  // ---- rendering ----------------------------------------------------------
  function renderPreview(t) {
    var wrap = $("preview");
    wrap.replaceChildren();
    var table = document.createElement("table");
    var shown = Math.min(t.rows.length, PREVIEW_ROWS);
    var cols = t.rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
    var frag = document.createDocumentFragment();
    for (var i = 0; i < shown; i++) {
      var tr = document.createElement("tr");
      var rn = document.createElement(i === 0 && t.hasHeader ? "th" : "td");
      rn.className = "rn"; rn.textContent = String(i + 1);
      tr.appendChild(rn);
      for (var c = 0; c < cols; c++) {
        var cell = document.createElement(i === 0 && t.hasHeader ? "th" : "td");
        cell.textContent = t.rows[i][c] || "";
        tr.appendChild(cell);
      }
      frag.appendChild(tr);
    }
    table.appendChild(frag);
    wrap.appendChild(table);
    $("previewNote").textContent = t.rows.length > shown
      ? "Showing the first " + fmt(shown) + " of " + fmt(t.rows.length) + " rows. Your downloads contain all " + fmt(t.rows.length) + " rows."
      : "Showing all " + fmt(t.rows.length) + " rows.";
  }

  function show(i) {
    current = i;
    var t = tables[i];
    var cols = t.rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
    $("count").textContent = fmt(t.rows.length) + (t.rows.length === 1 ? " row" : " rows") + " \u00d7 " + fmt(cols) + (cols === 1 ? " column" : " columns");
    renderPreview(t);
  }

  function update() {
    var res = parseInput($("input").value);
    $("aff").hidden = true;
    if (res.error) { showError(res.error); return; }
    if (!res.tables.length) { showError(""); $("result").hidden = true; return; }
    showError("");
    tables = res.tables;
    var sel = $("tableSelect");
    sel.replaceChildren();
    tables.forEach(function (t, i) {
      var o = document.createElement("option");
      o.value = String(i);
      o.textContent = (i + 1) + ". " + t.title + " (" + fmt(t.rows.length) + " rows)";
      sel.appendChild(o);
    });
    $("pick").hidden = tables.length < 2;
    $("result").hidden = false;
    show(0);
  }

  // ---- exports ----------------------------------------------------------
  function save(data, name, mime) {
    var url = URL.createObjectURL(new Blob([data], { type: mime }));
    var a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
  }
  function base() { return "tablesnap-" + E.slug(tables[current].title, 40); }
  function done() { $("aff").hidden = false; }

  function downloadCsv() {
    var t = tables[current];
    save(E.toCSV(t.rows, { bom: $("bom").checked }), base() + ".csv", "text/csv;charset=utf-8");
    toast("CSV downloaded \u00b7 " + fmt(t.rows.length) + " rows"); done();
  }
  function downloadXlsx() {
    var t = tables[current];
    save(X.makeXlsx([{ name: t.title, rows: t.rows, header: t.hasHeader }]), base() + ".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    toast("Excel file downloaded \u00b7 " + fmt(t.rows.length) + " rows"); done();
  }
  function copyTsv() {
    var t = tables[current], text = E.toTSV(t.rows);
    var ok = function () { toast("Copied " + fmt(t.rows.length) + " rows \u2014 paste into Google Sheets (Ctrl/Cmd+V)"); done(); };
    var fallback = function () {
      var ta = document.createElement("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      var good = false; try { good = document.execCommand("copy"); } catch (e) { good = false; }
      ta.remove(); good ? ok() : toast("Copy failed \u2014 use Download CSV instead");
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, fallback); else fallback();
  }

  // ---- events ----------------------------------------------------------
  var debounce;
  $("input").addEventListener("input", function () { clearTimeout(debounce); debounce = setTimeout(update, 150); });
  $("input").addEventListener("paste", function (e) {
    var cd = e.clipboardData;
    if (!cd) return;
    var html = cd.getData("text/html");
    if (html && /<\s*table[\s>]/i.test(html)) { // keep the real table structure when copying from a web page
      e.preventDefault();
      var m = html.match(/<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i);
      $("input").value = (m ? m[1] : html).trim();
      update();
    }
  });
  $("sample").addEventListener("click", function () { $("input").value = SAMPLE; update(); $("result").scrollIntoView({ block: "nearest", behavior: "smooth" }); });
  $("clear").addEventListener("click", function () { $("input").value = ""; update(); $("input").focus(); });
  $("tableSelect").addEventListener("change", function (e) { show(parseInt(e.target.value, 10) || 0); });
  $("dlCsv").addEventListener("click", downloadCsv);
  $("dlXlsx").addEventListener("click", downloadXlsx);
  $("copyTsv").addEventListener("click", copyTsv);
  $("file").addEventListener("change", function (e) {
    var f = e.target.files && e.target.files[0];
    if (!f) return;
    var rd = new FileReader();
    rd.onload = function () { $("input").value = String(rd.result || ""); update(); };
    rd.readAsText(f);
    e.target.value = "";
  });
})();
