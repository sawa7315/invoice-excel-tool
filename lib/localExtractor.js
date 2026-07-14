const fs = require("fs");
const path = require("path");

let pdfjsLib = null;
function getPdfjs() {
  if (!pdfjsLib) {
    pdfjsLib = require("pdfjs-dist/legacy/build/pdf.js");
  }
  return pdfjsLib;
}

function resolveCMapUrl() {
  return path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "cmaps") + path.sep;
}

async function extractPdfText(absolutePdfPath) {
  const lib = getPdfjs();
  const data = new Uint8Array(fs.readFileSync(absolutePdfPath));
  const loadingTask = lib.getDocument({
    data: data,
    cMapUrl: resolveCMapUrl(),
    cMapPacked: true,
  });
  const pdf = await loadingTask.promise;
  let text = "";
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const lineMap = {};
    content.items.forEach(function (item) {
      const y = Math.round(item.transform[5]);
      if (!lineMap[y]) lineMap[y] = [];
      lineMap[y].push({ x: item.transform[4], str: item.str });
    });
    const ys = Object.keys(lineMap)
      .map(Number)
      .sort(function (a, b) {
        return b - a;
      });
    ys.forEach(function (y) {
      const items = lineMap[y].sort(function (a, b) {
        return a.x - b.x;
      });
      text += items.map((it) => it.str).join(" ") + "\n";
    });
    text += "\n";
  }
  return text;
}

function emptyRow(fileName) {
  return {
    fileName: fileName || "",
    vendor: "",
    invoiceDate: "",
    amount: "",
    tax: "",
    paymentMethod: "",
    dueDate: "",
    summary: "",
    remark: "",
  };
}

var LABELS = {
  vendor: ["取引先名", "取引先", "支払先名", "支払先", "請求元", "御請求元", "発行元", "仕入先名", "仕入先"],
  invoiceDate: ["請求日", "発行日", "請求書発行日", "御請求日"],
  amount: ["御請求額", "御請求金額", "ご請求金額", "請求金額", "請求額", "合計金額", "税込合計", "総合計", "お支払金額", "ご利用金額", "合計"],
  tax: ["消費税額", "内消費税", "消費税", "税額"],
  dueDate: ["御支払期日", "お支払期日", "支払期日", "支払期限", "振込期限", "支払希望日", "御支払希望日", "お支払日", "御支払期限", "振替日", "お振込期限"],
  summary: ["摘要", "件名", "品目", "商品名", "内容"],
};

var COMPANY_SUFFIX_RE = "(?:株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|公益社団法人|一般財団法人|事務所|商店|工業|商会|事業協同組合)";

function pickVendor(text) {
  var lines = text.split("\n");
  var candidateRe = new RegExp("[^\\s\\n]{1,20}?" + COMPANY_SUFFIX_RE + "|" + COMPANY_SUFFIX_RE + "[^\\s\\n]{1,20}");
  for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(candidateRe);
    if (!m) continue;
    var name = m[0].trim();
    if (!name) continue;

    var excluded = false;
    for (var j = i; j < Math.min(i + 4, lines.length); j++) {
      if (j > i) {
        var other = lines[j].match(candidateRe);
        if (other && other[0].trim() !== name) break;
      }
      if (/御中|様/.test(lines[j])) {
        excluded = true;
        break;
      }
    }
    if (excluded) continue;
    return name;
  }
  return "";
}

function addCommas(n) {
  return Math.abs(Math.trunc(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function spacedLabel(label) {
  return Array.from(label).map(escapeRegExp).join("\\s*");
}

function pickPaymentMethod(text) {
  var hasTransfer = new RegExp(spacedLabel("振込") + "|" + spacedLabel("振り込み") + "|" + spacedLabel("銀行振込")).test(text);
  var hasDebit = new RegExp(spacedLabel("口座振替") + "|" + spacedLabel("引落") + "|" + spacedLabel("口座引落") + "|" + spacedLabel("振替")).test(text);
  if (hasTransfer && hasDebit) return "振込・引落";
  if (hasTransfer) return "振込";
  if (hasDebit) return "引落";
  return "";
}

function pickLabeledText(text, labels) {
  for (var i = 0; i < labels.length; i++) {
    var label = spacedLabel(labels[i]);
    var re = new RegExp(label + "\\s*[:：]?\\s*([^\\n]{1,60})", "");
    var m = text.match(re);
    if (m && m[1]) {
      var val = m[1].trim();
      val = val.replace(/^[\s:：]+/, "");
      if (val) return val;
    }
  }
  return "";
}

var CROSS_LINE_GAP = "[\\s\\S]{0,25}?";
var AMOUNT_NUMBER_SRC = "(-?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]{4,}))(?![0-9%％])";

function pickLabeledAmountSingle(text, label) {
  var re = new RegExp(spacedLabel(label) + CROSS_LINE_GAP + "[¥￥\\\\]?\\s*" + AMOUNT_NUMBER_SRC + "\\s*(?:円)?", "");
  var m = text.match(re);
  if (m && m[1]) {
    var num = m[1].replace(/,/g, "");
    if (/^-?\d+$/.test(num) && num !== "0") return addCommas(Number(num));
  }
  return "";
}

function pickAmountField(text, labels) {
  for (var i = 0; i < labels.length; i++) {
    var table = pickFromColumnTable(text, [labels[i]]);
    if (table) return table;
    var direct = pickLabeledAmountSingle(text, labels[i]);
    if (direct) return direct;
  }
  return "";
}

function pickFromColumnTable(text, labels) {
  var lines = text.split("\n");
  for (var li = 0; li < labels.length; li++) {
    var labelPattern = new RegExp(spacedLabel(labels[li]));
    for (var i = 0; i < lines.length; i++) {
      var headerTokens = lines[i]
        .split(/\s{2,}/)
        .map(function (t) {
          return t.trim();
        })
        .filter(Boolean);
      if (headerTokens.length < 2) continue;
      var colIndex = headerTokens.findIndex(function (t) {
        return labelPattern.test(t);
      });
      if (colIndex === -1) continue;
      for (var j = i + 1; j < Math.min(i + 6, lines.length); j++) {
        var valueTokens = lines[j]
          .split(/\s{2,}/)
          .map(function (t) {
            return t.trim();
          })
          .filter(Boolean);
        if (valueTokens.length !== headerTokens.length) continue;
        var isAllNumeric = valueTokens.every(function (t) {
          return /^[¥￥\\]?-?[0-9][0-9,]*$/.test(t);
        });
        if (!isAllNumeric) continue;
        var raw = valueTokens[colIndex].replace(/[¥￥\\]/g, "").replace(/,/g, "");
        if (/^-?\d+$/.test(raw) && raw !== "0") return addCommas(Number(raw));
      }
    }
  }
  return "";
}

function pickTaxAndAmountByArithmetic(text) {
  var re = /([0-9][0-9,]{2,})\s+([0-9][0-9,]{1,})\s+([0-9][0-9,]{2,})(?!\s*[0-9])/g;
  var m;
  while ((m = re.exec(text)) !== null) {
    var a = parseInt(m[1].replace(/,/g, ""), 10);
    var b = parseInt(m[2].replace(/,/g, ""), 10);
    var c = parseInt(m[3].replace(/,/g, ""), 10);
    if (a > 0 && b > 0 && c > 0 && b < a && Math.abs(a + b - c) <= 1) {
      return { tax: addCommas(b), amount: addCommas(c) };
    }
  }
  return null;
}

var DATE_PATTERN_SRC =
  "(?:令和|平成|昭和)\\s*\\d{1,2}\\s*年\\s*\\d{1,2}\\s*月\\s*\\d{1,2}\\s*日" +
  "|\\d{4}\\s*年\\s*\\d{1,2}\\s*月\\s*\\d{1,2}\\s*日" +
  "|\\d{4}[/\\-]\\d{1,2}[/\\-]\\d{1,2}";
var DATE_PATTERN = new RegExp(DATE_PATTERN_SRC);

function firstDateInText(text) {
  var m = text.match(DATE_PATTERN);
  return m ? m[0] : "";
}

var ERA_START_YEAR = { 令和: 2018, 平成: 1988, 昭和: 1925 };

function normalizeDate(raw) {
  if (!raw) return "";
  raw = raw.trim();

  var eraMatch = raw.match(/(令和|平成|昭和)\s*(\d{1,2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (eraMatch) {
    var era = eraMatch[1];
    var eraYear = parseInt(eraMatch[2], 10);
    var year = ERA_START_YEAR[era] + eraYear;
    var month = parseInt(eraMatch[3], 10);
    var day = parseInt(eraMatch[4], 10);
    return pad4(year) + "/" + pad2(month) + "/" + pad2(day);
  }

  var ymd = raw.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (ymd) return pad4(+ymd[1]) + "/" + pad2(+ymd[2]) + "/" + pad2(+ymd[3]);

  var slash = raw.match(/(\d{4})[/\-](\d{1,2})[/\-](\d{1,2})/);
  if (slash) return pad4(+slash[1]) + "/" + pad2(+slash[2]) + "/" + pad2(+slash[3]);

  return "";
}

function pad2(n) {
  return (n < 10 ? "0" : "") + n;
}
function pad4(n) {
  return String(n).padStart(4, "0");
}

function pickLabeledDate(text, labels) {
  for (var i = 0; i < labels.length; i++) {
    var label = spacedLabel(labels[i]);
    var re = new RegExp(label + CROSS_LINE_GAP + "(" + DATE_PATTERN_SRC + ")", "");
    var m = text.match(re);
    if (m && m[1]) {
      var norm = normalizeDate(m[1]);
      if (norm) return norm;
    }
  }
  return "";
}

function extractFieldsFromText(text, fileName) {
  var row = emptyRow(fileName);
  text = text.replace(/\r\n?/g, "\n");

  row.vendor = pickVendor(text);
  row.invoiceDate = pickLabeledDate(text, LABELS.invoiceDate);
  row.amount = pickAmountField(text, LABELS.amount);
  row.tax = pickAmountField(text, LABELS.tax);

  if (!row.amount || !row.tax) {
    var arithmetic = pickTaxAndAmountByArithmetic(text);
    if (arithmetic) {
      if (!row.amount) row.amount = arithmetic.amount;
      if (!row.tax) row.tax = arithmetic.tax;
    }
  }

  row.dueDate = pickLabeledDate(text, LABELS.dueDate);
  row.paymentMethod = pickPaymentMethod(text);
  row.summary = pickLabeledText(text, LABELS.summary);

  if (!row.invoiceDate) {
    var anyDate = normalizeDate(firstDateInText(text));
    if (anyDate) row.invoiceDate = anyDate;
  }

  return row;
}

async function extractLocally(absolutePdfPath, fileName) {
  var text;
  try {
    text = await extractPdfText(absolutePdfPath);
  } catch (e) {
    return { row: emptyRow(fileName), textLength: 0, error: e.message };
  }
  var plainLength = text.replace(/\s/g, "").length;
  var row = extractFieldsFromText(text, fileName);
  return { row: row, textLength: plainLength };
}

// ローカル解析だけで十分と判断できる主要項目が揃っているか
function hasCoreFields(row) {
  return !!(row.vendor && row.amount && row.invoiceDate && row.dueDate);
}

module.exports = { extractLocally, hasCoreFields, emptyRow };
