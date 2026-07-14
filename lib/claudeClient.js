const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");

const EXTRACT_TIMEOUT_MS = 240000;

const FIELD_SCHEMA_TEXT = `{
  "vendor": "取引先名（支払先。宛先(御中)ではなく、請求元・支払先の会社名/屋号）",
  "invoiceDate": "請求日または発行日。YYYY/MM/DD形式。和暦は西暦に変換",
  "amount": "請求金額(税込合計)。半角数字のみ、コンマ・円マーク無し",
  "tax": "消費税額。半角数字のみ、コンマ・円マーク無し",
  "paymentMethod": "\\"振込\\" \\"引落\\" \\"振込・引落\\" のいずれか。判別できなければ空文字",
  "dueDate": "支払期日・支払希望日。YYYY/MM/DD形式。和暦は西暦に変換",
  "summary": "摘要・件名・内容の要約（40文字以内）",
  "remark": "読み取れなかった項目がある場合の補足、PDFが読み取れない場合の理由など。無ければ空文字"
}`;

function buildPrompt(absolutePdfPath) {
  return [
    "次のPDFファイルを Read ツールで直接開いて内容を読み取ってください。",
    "テキスト抽出コマンド(pdftotext, pypdf等)や画像化(pdftoppm等)、OCRツール(tesseract等)は使わず、",
    "Read ツールでファイルを直接開いて、あなた自身の読解によって内容を把握してください。",
    "",
    "ファイルパス: " + absolutePdfPath,
    "",
    "読み取った内容から、以下のJSON形式で結果を1つだけ出力してください。",
    "出力は必ずJSONオブジェクトのみとし、説明文・前置き・コードブロック記号(```)は一切付けないでください。",
    "",
    FIELD_SCHEMA_TEXT,
  ].join("\n");
}

let cachedExePath = null;

function resolveClaudeExe() {
  if (cachedExePath && fs.existsSync(cachedExePath)) return cachedExePath;

  // Claude デスクトップアプリがMSIX(ストア)形式でインストールされている場合、
  // %APPDATA%\Claude\claude-code 配下はアプリのコンテナ内からしか見えない
  // 仮想化パスであり、通常のプロセス(このNode.jsサーバー含む)からは実体が
  // 見えない。ネイティブCLIインストーラーが置く ~/.local/bin/claude.exe を
  // 優先的に探す。
  const localBinExe = path.join(os.homedir(), ".local", "bin", "claude.exe");
  if (fs.existsSync(localBinExe)) {
    cachedExePath = localBinExe;
    return localBinExe;
  }

  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const baseDir = path.join(appData, "Claude", "claude-code");
  if (fs.existsSync(baseDir)) {
    const versions = fs
      .readdirSync(baseDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) {
      const exe = path.join(baseDir, v, "claude.exe");
      if (fs.existsSync(exe)) {
        cachedExePath = exe;
        return exe;
      }
    }
  }
  throw new Error(
    "claude.exe が見つかりません。ターミナルで「claude」または「~/.local/bin/claude.exe」が使えるか確認してください。"
  );
}

function extractJsonObject(text) {
  if (!text) return null;
  var fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  var candidate = fenced ? fenced[1] : text;
  var start = candidate.indexOf("{");
  var end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return null;
  var jsonStr = candidate.slice(start, end + 1);
  try {
    return JSON.parse(jsonStr);
  } catch (e) {
    return null;
  }
}

var MAX_ATTEMPTS = 2;

function extractFieldsViaClaude(absolutePdfPath) {
  return attemptWithRetry(absolutePdfPath, 1);
}

function looksLikeFailedRead(result) {
  if (!result.ok) return true;
  var f = result.fields || {};
  var coreEmpty = !f.vendor && !f.invoiceDate && !f.amount && !f.tax && !f.dueDate && !f.summary;
  return coreEmpty && !!f.remark;
}

function attemptWithRetry(absolutePdfPath, attemptNumber) {
  return attemptOnce(absolutePdfPath).then(function (result) {
    if (!looksLikeFailedRead(result) || attemptNumber >= MAX_ATTEMPTS) {
      return result;
    }
    return attemptWithRetry(absolutePdfPath, attemptNumber + 1);
  });
}

function hydrateFile(absolutePdfPath) {
  // OneDriveのオンデマンドファイル(クラウドプレースホルダー)の場合、
  // 一度実際に読み込んでおくことで、後続のClaude側のファイルアクセスが
  // 「File does not exist」と誤判定されるのを防ぐ。
  return new Promise(function (resolve) {
    fs.readFile(absolutePdfPath, function (err) {
      resolve(!err);
    });
  });
}

function attemptOnce(absolutePdfPath) {
  return hydrateFile(absolutePdfPath).then(function (hydrated) {
    if (!hydrated) {
      return { ok: false, error: "ファイルを読み込めませんでした（OneDriveの同期状態をご確認ください）: " + absolutePdfPath };
    }
    return runClaudeOnce(absolutePdfPath);
  });
}

function runClaudeOnce(absolutePdfPath) {
  return new Promise(function (resolve) {
    var exe;
    try {
      exe = resolveClaudeExe();
    } catch (e) {
      resolve({ ok: false, error: e.message });
      return;
    }

    var prompt = buildPrompt(absolutePdfPath);
    var folderDir = path.dirname(absolutePdfPath);

    var args = [
      "-p",
      prompt,
      "--allowedTools",
      "Read",
      "--add-dir",
      folderDir,
      "--output-format",
      "json",
    ];

    var child = spawn(exe, args, {
      windowsHide: true,
    });

    var stdout = "";
    var stderr = "";
    var timedOut = false;

    var timer = setTimeout(function () {
      timedOut = true;
      child.kill();
    }, EXTRACT_TIMEOUT_MS);

    child.stdout.on("data", function (d) {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", function (d) {
      stderr += d.toString("utf8");
    });

    child.on("error", function (err) {
      clearTimeout(timer);
      resolve({ ok: false, error: "claude.exe の起動に失敗しました: " + err.message });
    });

    child.on("close", function () {
      clearTimeout(timer);
      if (timedOut) {
        resolve({ ok: false, error: "タイムアウト（" + EXTRACT_TIMEOUT_MS / 1000 + "秒）" });
        return;
      }

      var parsedOuter = null;
      try {
        parsedOuter = JSON.parse(stdout);
      } catch (e) {
        resolve({
          ok: false,
          error: "claude.exe の出力を解析できませんでした: " + stdout.slice(0, 300) + stderr.slice(0, 300),
        });
        return;
      }

      if (parsedOuter.is_error) {
        resolve({ ok: false, error: String(parsedOuter.result || "不明なエラー") });
        return;
      }

      var fields = extractJsonObject(parsedOuter.result);
      if (!fields) {
        resolve({
          ok: false,
          error: "抽出結果をJSONとして解釈できませんでした: " + String(parsedOuter.result || "").slice(0, 300),
        });
        return;
      }

      resolve({ ok: true, fields: fields, costUsd: parsedOuter.total_cost_usd });
    });
  });
}

module.exports = { extractFieldsViaClaude, resolveClaudeExe };
