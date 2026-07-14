const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn } = require("child_process");
const express = require("express");
const XLSX = require("xlsx");
const { extractFieldsViaClaude } = require("./lib/claudeClient");
const { extractLocally, hasCoreFields } = require("./lib/localExtractor");

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

const COLUMNS = ["fileName", "vendor", "invoiceDate", "amount", "tax", "paymentMethod", "dueDate", "summary", "remark"];

function addCommas(n) {
  return Math.abs(Math.trunc(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function normalizeAmount(val) {
  if (!val) return "";
  var s = String(val).trim();

  // 全角数字・全角コンマ・全角マイナス系を半角に統一
  s = s
    .replace(/[０-９]/g, function(c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/[，、]/g, ",")
    .replace(/[－−‐]/g, "-");

  // パターン1: 記号・注記を除去した後に純粋な整数が残るか
  var c1 = s
    .replace(/^[¥￥\\]\s*/, "")      // 先頭の円記号
    .replace(/\.\d+/, "")            // 小数部分（.00 等）
    .replace(/\s*円[\s\S]*$/, "")    // 「円」以降
    .replace(/\s*[（(][\s\S]*$/, "") // 括弧以降の注記
    .replace(/[-,\s]/g, "")          // カンマ・空白・末尾マイナス（会計形式）
    .trim();
  if (/^\d+$/.test(c1) && c1 !== "0") return addCommas(Number(c1));

  // パターン2: テキスト混在時 — 文字列中の最大通貨数値を抽出
  //   (4桁以上の連続数字 または カンマ区切り数値)
  var best = 0, hit = false;
  var re = /[¥￥\\]?\s*((?:\d{1,3})(?:,\d{3})+|\d{4,})(?:\.\d+)?[-－]?/g;
  var m;
  while ((m = re.exec(s)) !== null) {
    var n = parseInt(m[1].replace(/,/g, ""), 10);
    if (!isNaN(n) && n > best) { best = n; hit = true; }
  }
  if (hit && best > 0) return addCommas(best);

  return val; // 変換不能な場合はそのまま返す
}
const COLUMN_LABELS = {
  fileName: "ファイル名",
  vendor: "取引先",
  invoiceDate: "請求日",
  amount: "請求額",
  tax: "消費税額",
  paymentMethod: "振込・引落",
  dueDate: "支払希望日",
  summary: "摘要",
  remark: "備考",
};

app.post("/api/pick-folder", function (req, res) {
  // PowerShellの標準出力はシステムのレガシーコードページ(Shift-JIS等)に
  // なることが多く、日本語パスが文字化けする。エンコーディングに左右
  // されないよう、選択結果は一時ファイルにUTF-8(BOM無し)で書き出させ、
  // Node側でそのファイルを読む方式にする。
  var tmpFile = path.join(os.tmpdir(), "invoice-tool-pick-" + Date.now() + "-" + Math.random().toString(36).slice(2) + ".txt");
  var tmpFileForPs = tmpFile.replace(/'/g, "''");

  var csCode = [
    "using System;",
    "using System.Runtime.InteropServices;",
    "public class ModernFolderPicker {",
    "    const uint FOS_PICKFOLDERS = 0x20;",
    "    const uint FOS_FORCEFILESYSTEM = 0x40;",
    "    [ComImport, ClassInterface(ClassInterfaceType.None),",
    "     Guid(\"DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7\")]",
    "    class FileOpenDialogRCW {}",
    "    [ComImport, Guid(\"42f85136-db7e-439c-85f1-e4075d135fc8\"),",
    "     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]",
    "    interface IFileDialog {",
    "        [PreserveSig] uint Show([In] IntPtr hwnd);",
    "        void SetFileTypes([In] uint n, [In] IntPtr p);",
    "        void SetFileTypeIndex([In] uint i);",
    "        void GetFileTypeIndex(out uint i);",
    "        void Advise([In] IntPtr p, out uint c);",
    "        void Unadvise([In] uint c);",
    "        void SetOptions([In] uint f);",
    "        void GetOptions(out uint f);",
    "        void SetDefaultFolder([In] IntPtr p);",
    "        void SetFolder([In] IntPtr p);",
    "        void GetFolder(out IntPtr p);",
    "        void GetCurrentSelection(out IntPtr p);",
    "        void SetFileName([In, MarshalAs(UnmanagedType.LPWStr)] string s);",
    "        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string s);",
    "        void SetTitle([In, MarshalAs(UnmanagedType.LPWStr)] string s);",
    "        void SetOkButtonLabel([In, MarshalAs(UnmanagedType.LPWStr)] string s);",
    "        void SetFileNameLabel([In, MarshalAs(UnmanagedType.LPWStr)] string s);",
    "        void GetResult(out IntPtr p);",
    "        void AddPlace([In] IntPtr p, int f);",
    "        void SetDefaultExtension([In, MarshalAs(UnmanagedType.LPWStr)] string s);",
    "        void Close(int hr);",
    "        void SetClientGuid([In] ref Guid g);",
    "        void ClearClientData();",
    "        void SetFilter([In] IntPtr p);",
    "    }",
    "    [ComImport, Guid(\"43826D1E-E718-42EE-BC55-A1E261C37BFE\"),",
    "     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]",
    "    interface IShellItem {",
    "        void BindToHandler([In] IntPtr b, [In] ref Guid g, [In] ref Guid r, out IntPtr p);",
    "        void GetParent(out IShellItem p);",
    "        void GetDisplayName([In] uint n, [MarshalAs(UnmanagedType.LPWStr)] out string s);",
    "        void GetAttributes([In] uint m, out uint a);",
    "        void Compare([In] IShellItem p, [In] uint h, out int o);",
    "    }",
    "    public static string PickFolder(string title) {",
    "        var dlg = (IFileDialog)new FileOpenDialogRCW();",
    "        uint opts; dlg.GetOptions(out opts);",
    "        dlg.SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);",
    "        if (title != null) dlg.SetTitle(title);",
    "        if (dlg.Show(IntPtr.Zero) != 0) return null;",
    "        IntPtr psi; dlg.GetResult(out psi);",
    "        var item = (IShellItem)Marshal.GetTypedObjectForIUnknown(psi, typeof(IShellItem));",
    "        string path; item.GetDisplayName(0x80058000, out path);",
    "        Marshal.ReleaseComObject(item);",
    "        return path;",
    "    }",
    "}",
  ].join("\n");
  var psScript = [
    "Add-Type -Language CSharp -TypeDefinition @'",
    csCode,
    "'@",
    "$path = [ModernFolderPicker]::PickFolder('請求書PDFが入っているフォルダを選択してください')",
    "if ($path) {",
    "    $enc = New-Object System.Text.UTF8Encoding($false)",
    "    [System.IO.File]::WriteAllText('" + tmpFileForPs + "', $path, $enc)",
    "}",
  ].join("\n");

  var ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", psScript], {
    windowsHide: false,
  });

  var stderr = "";
  ps.stderr.on("data", function (d) {
    stderr += d.toString("utf8");
  });
  ps.on("error", function (err) {
    res.status(500).json({ error: "フォルダ選択ダイアログを起動できませんでした: " + err.message });
  });
  ps.on("close", function () {
    var selected = null;
    if (fs.existsSync(tmpFile)) {
      try {
        var raw = fs.readFileSync(tmpFile, "utf8");
        if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
        selected = raw.trim() || null;
      } finally {
        fs.unlinkSync(tmpFile);
      }
    }
    res.json({ folderPath: selected });
  });
});

app.post("/api/list-pdfs", function (req, res) {
  var folderPath = String((req.body && req.body.folderPath) || "").trim();
  if (!folderPath) {
    return res.status(400).json({ error: "フォルダパスを入力してください。" });
  }
  if (!fs.existsSync(folderPath)) {
    return res.status(400).json({ error: "指定されたフォルダが見つかりません: " + folderPath });
  }
  if (!fs.statSync(folderPath).isDirectory()) {
    return res.status(400).json({ error: "指定されたパスはフォルダではありません: " + folderPath });
  }

  var entries;
  try {
    entries = fs.readdirSync(folderPath, { withFileTypes: true });
  } catch (e) {
    return res.status(500).json({ error: "フォルダの読み取りに失敗しました: " + e.message });
  }

  var files = entries
    .filter(function (e) {
      return e.isFile() && /\.pdf$/i.test(e.name);
    })
    .map(function (e) {
      return { name: e.name, path: path.join(folderPath, e.name) };
    });

  var skippedCount = entries.filter(function (e) {
    return e.isFile() && !/\.pdf$/i.test(e.name);
  }).length;

  res.json({ files: files, skippedCount: skippedCount });
});

app.post("/api/extract", async function (req, res) {
  var filePath = String((req.body && req.body.path) || "").trim();
  var fileName = String((req.body && req.body.name) || path.basename(filePath));
  var useAI = req.body ? req.body.useAI !== false : true;
  if (!filePath || !fs.existsSync(filePath)) {
    return res.status(400).json({ error: "ファイルが見つかりません: " + filePath });
  }

  var local = await extractLocally(filePath, fileName);
  local.row.amount = normalizeAmount(local.row.amount);
  local.row.tax    = normalizeAmount(local.row.tax);
  if (hasCoreFields(local.row) || !useAI) {
    return res.json({ row: local.row, source: "local" });
  }

  var result = await extractFieldsViaClaude(filePath);
  if (!result.ok) {
    var row = local.row;
    row.remark = (row.remark ? row.remark + " / " : "") + "AI読み取りエラー: " + result.error;
    return res.json({ row: row, error: result.error, source: "local+error" });
  }

  var f = result.fields || {};
  var rawAmount = String(f.amount || "").trim();
  var rawTax    = String(f.tax    || "").trim();
  var normAmount = normalizeAmount(rawAmount || local.row.amount || "");
  var normTax    = normalizeAmount(rawTax    || local.row.tax    || "");

  // 変換前後が違う（カンマが付いた）かどうかで生値を remark に残す
  var remarks = [];
  if (f.remark || local.row.remark) remarks.push(f.remark || local.row.remark);
  if (rawAmount && normAmount !== rawAmount) remarks.push("請求額生値: " + rawAmount);
  if (rawTax    && normTax    !== rawTax)    remarks.push("税額生値: "   + rawTax);

  var merged = {
    fileName: fileName,
    vendor: f.vendor || local.row.vendor || "",
    invoiceDate: f.invoiceDate || local.row.invoiceDate || "",
    amount: normAmount,
    tax:    normTax,
    paymentMethod: f.paymentMethod || local.row.paymentMethod || "",
    dueDate: f.dueDate || local.row.dueDate || "",
    summary: f.summary || local.row.summary || "",
    remark: remarks.join(" / "),
  };
  res.json({ row: merged, source: "claude", costUsd: result.costUsd });
});

app.post("/api/shutdown", function (req, res) {
  res.json({ ok: true });
  setTimeout(function () { process.exit(0); }, 300);
});

app.post("/api/download", function (req, res) {
  var rows = (req.body && req.body.rows) || [];
  var header = COLUMNS.map(function (c) {
    return COLUMN_LABELS[c];
  });
  var data = [header].concat(
    rows.map(function (row) {
      return COLUMNS.map(function (c) {
        return row[c] || " ";
      });
    })
  );
  var ws = XLSX.utils.aoa_to_sheet(data);
  ws["!cols"] = [{ wch: 30 }, { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 24 }, { wch: 20 }];
  var wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "請求書一覧");
  var buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });

  var now = new Date();
  var pad2 = function (n) {
    return (n < 10 ? "0" : "") + n;
  };
  var stamp =
    now.getFullYear() + pad2(now.getMonth() + 1) + pad2(now.getDate()) + "_" + pad2(now.getHours()) + pad2(now.getMinutes());
  var fileName = "請求書一覧_" + stamp + ".xlsx";

  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(fileName));
  res.send(buf);
});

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

const PORT = process.env.PORT || 3000;
app.listen(PORT, function () {
  console.log("請求書 → Excel変換ツールを起動しました: http://localhost:" + PORT);
});
