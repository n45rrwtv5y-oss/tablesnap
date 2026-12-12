/*
 * TableSnap xlsx.js - dependency-free OpenXML (.xlsx) writer + ZIP (Store method) builder.
 * 100% local, no CDN, no eval: safe under Manifest V3 CSP.
 *
 *   TableSnapXlsx.makeXlsx([{ name, rows: string[][], header: boolean }]) -> Uint8Array
 *   TableSnapXlsx.zipStore([{ name, data: string | Uint8Array }])        -> Uint8Array
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) { module.exports = api; }
  root.TableSnapXlsx = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var LIMITS = { maxRows: 1048576, maxCols: 16384, maxCellChars: 32767 };
  var enc = new TextEncoder();

  // ---------------------------------------------------------------- CRC32 + ZIP
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function dosDateTime(d) {
    var year = Math.max(1980, d.getFullYear());
    var time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    var date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    return { time: time & 0xFFFF, date: date & 0xFFFF };
  }

  /** Uncompressed ("Store") PKZIP archive: local headers + central directory + EOCD. */
  function zipStore(files, when) {
    var stamp = dosDateTime(when || new Date());
    var chunks = [], central = [], offset = 0, i;
    for (i = 0; i < files.length; i++) {
      var name = enc.encode(files[i].name);
      var data = typeof files[i].data === "string" ? enc.encode(files[i].data) : files[i].data;
      var crc = crc32(data);
      var lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true);
      lh.setUint16(4, 20, true);          // version needed
      lh.setUint16(6, 0x0800, true);      // flags: UTF-8 names
      lh.setUint16(8, 0, true);           // method 0 = Store
      lh.setUint16(10, stamp.time, true);
      lh.setUint16(12, stamp.date, true);
      lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true);
      lh.setUint32(22, data.length, true);
      lh.setUint16(26, name.length, true);
      lh.setUint16(28, 0, true);
      chunks.push(new Uint8Array(lh.buffer), name, data);

      var ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true);
      ch.setUint16(4, 20, true);          // version made by
      ch.setUint16(6, 20, true);          // version needed
      ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, 0, true);
      ch.setUint16(12, stamp.time, true);
      ch.setUint16(14, stamp.date, true);
      ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true);
      ch.setUint32(24, data.length, true);
      ch.setUint16(28, name.length, true);
      ch.setUint16(30, 0, true);
      ch.setUint16(32, 0, true);
      ch.setUint16(34, 0, true);
      ch.setUint16(36, 0, true);
      ch.setUint32(38, 0, true);
      ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    }
    var cdSize = 0;
    for (i = 0; i < central.length; i++) cdSize += central[i].length;
    var eocd = new DataView(new ArrayBuffer(22));
    eocd.setUint32(0, 0x06054b50, true);
    eocd.setUint16(8, files.length, true);
    eocd.setUint16(10, files.length, true);
    eocd.setUint32(12, cdSize, true);
    eocd.setUint32(16, offset, true);
    var all = chunks.concat(central, [new Uint8Array(eocd.buffer)]);
    var total = 0;
    for (i = 0; i < all.length; i++) total += all[i].length;
    var out = new Uint8Array(total), pos = 0;
    for (i = 0; i < all.length; i++) { out.set(all[i], pos); pos += all[i].length; }
    return out;
  }

  // ---------------------------------------------------------------- XML helpers
  var BAD_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
  function xmlText(s) {
    s = String(s).replace(BAD_XML, function (m) { return m.length > 1 ? m.charAt(0) : ""; });
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function colName(i) { // 0 -> A
    var s = "";
    for (i = i + 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
    return s;
  }

  function safeSheetName(name, used, index) {
    var n = String(name == null ? "" : name).replace(/[\[\]:*?\/\\]/g, " ").replace(/\s+/g, " ").trim();
    n = n.replace(/^'+|'+$/g, "");
    if (!n || n.toLowerCase() === "history") n = "Sheet" + (index + 1);
    n = n.slice(0, 31).trim();
    var base = n, k = 2;
    while (used.indexOf(n.toLowerCase()) !== -1) {
      var suffix = " (" + k++ + ")";
      n = base.slice(0, 31 - suffix.length) + suffix;
    }
    used.push(n.toLowerCase());
    return n;
  }

  function isPlainNumber(v) {
    if (v.length === 0 || v.length > 15) return false;
    if (!/^-?(0|[1-9]\d*)(\.\d+)?$/.test(v)) return false;
    return String(Number(v)) === v;
  }

  function charWidth(s) {
    var w = 0;
    for (var i = 0; i < s.length; i++) w += s.charCodeAt(i) > 0x2E7F ? 2 : 1;
    return w;
  }

  // style ids (see styles.xml): 0 normal, 1 header, 2 wrapped text
  function sheetXml(sheet) {
    var rows = sheet.rows || [];
    var nRows = Math.min(rows.length, LIMITS.maxRows);
    var nCols = 0, r, c;
    for (r = 0; r < nRows; r++) if (rows[r].length > nCols) nCols = rows[r].length;
    nCols = Math.min(nCols, LIMITS.maxCols);
    var widths = new Array(nCols);
    for (c = 0; c < nCols; c++) widths[c] = 0;

    var parts = [];
    var headerRows = sheet.header ? 1 : 0;
    for (r = 0; r < nRows; r++) {
      var row = rows[r], cells = [];
      for (c = 0; c < row.length && c < nCols; c++) {
        var raw = row[c] == null ? "" : String(row[c]);
        if (raw === "") continue;
        if (raw.length > LIMITS.maxCellChars) raw = raw.slice(0, LIMITS.maxCellChars);
        var ref = colName(c) + (r + 1);
        var lines = raw.split("\n"), w = 0;
        for (var li = 0; li < lines.length; li++) { var lw = charWidth(lines[li]); if (lw > w) w = lw; }
        if (w > widths[c]) widths[c] = w;
        if (r < headerRows) {
          cells.push('<c r="' + ref + '" s="1" t="inlineStr"><is><t xml:space="preserve">' + xmlText(raw) + '</t></is></c>');
        } else if (isPlainNumber(raw)) {
          cells.push('<c r="' + ref + '"><v>' + raw + '</v></c>');
        } else {
          cells.push('<c r="' + ref + '"' + (lines.length > 1 ? ' s="2"' : '') + ' t="inlineStr"><is><t xml:space="preserve">' + xmlText(raw) + '</t></is></c>');
        }
      }
      parts.push('<row r="' + (r + 1) + '">' + cells.join("") + '</row>');
    }

    var colsXml = "";
    if (nCols) {
      var cc = [];
      for (c = 0; c < nCols; c++) {
        var wd = Math.min(60, Math.max(8, Math.round((widths[c] * 1.15 + 2) * 100) / 100));
        cc.push('<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + wd + '" customWidth="1"/>');
      }
      colsXml = "<cols>" + cc.join("") + "</cols>";
    }
    var pane = headerRows ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' : "";
    var dim = nRows && nCols ? '<dimension ref="A1:' + colName(nCols - 1) + nRows + '"/>' : '<dimension ref="A1"/>';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      dim + '<sheetViews><sheetView workbookViewId="0">' + pane + '</sheetView></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="15"/>' + colsXml + '<sheetData>' + parts.join("") + '</sheetData></worksheet>';
  }

  var STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
    '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF9"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left/><right/><top/><bottom style="thin"><color rgb="FF9AA7C0"/></bottom><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="3">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

  /** sheets: [{ name, rows, header }] -> Uint8Array (.xlsx) */
  function makeXlsx(sheets) {
    if (!sheets || !sheets.length) sheets = [{ name: "Sheet1", rows: [] }];
    var used = [], names = sheets.map(function (s, i) { return safeSheetName(s.name, used, i); });
    var files = [];
    var ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>';
    sheets.forEach(function (s, i) {
      ct += '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
    });
    ct += '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>';
    files.push({ name: "[Content_Types].xml", data: ct });
    files.push({ name: "_rels/.rels", data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' });
    var wb = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews><sheets>';
    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
    sheets.forEach(function (s, i) {
      wb += '<sheet name="' + xmlText(names[i]) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
      rels += '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
    });
    wb += '</sheets></workbook>';
    rels += '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
    files.push({ name: "xl/workbook.xml", data: wb });
    files.push({ name: "xl/_rels/workbook.xml.rels", data: rels });
    files.push({ name: "xl/styles.xml", data: STYLES_XML });
    sheets.forEach(function (s, i) { files.push({ name: "xl/worksheets/sheet" + (i + 1) + ".xml", data: sheetXml(s) }); });
    return zipStore(files);
  }

  return { makeXlsx: makeXlsx, zipStore: zipStore, crc32: crc32, colName: colName, safeSheetName: safeSheetName, LIMITS: LIMITS };
});
