const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn } = require("child_process");

const PORT = process.env.PORT || 3210;
const PUBLIC_DIR = path.join(__dirname, "public");

// claude -p は Read ツールでファイルを開こうとする際に許可を尋ねるが、
// 対話TTYが無いサーバー経由の呼び出しでは応答できず固まってしまうため、
// 権限確認をスキップする。読み取り対象はこのサーバー自身が書き出した
// 一時PDFファイルのみ（ユーザーが選んだフォルダ内のファイル）。
const CLAUDE_ARGS_BASE = ["-p", "--output-format", "json", "--dangerously-skip-permissions"];
const CLAUDE_TIMEOUT_MS = 180000;

function buildPrompt(pdfPath) {
  return [
    "以下のパスにあるPDF請求書を読み取り、次の項目をJSON形式のみで出力してください。",
    "説明文・コードブロック記号(```)・前置きは一切不要です。JSONオブジェクトのみを出力してください。",
    "読み取れなかった項目は空文字列にしてください。",
    "",
    "ファイルパス: " + pdfPath,
    "",
    "出力するJSONの形式:",
    '{"vendor":"取引先名","invoiceDate":"請求日(YYYY/MM/DD)","amount":"請求金額(数字のみ、カンマ区切り可)","tax":"消費税額(数字のみ)","paymentMethod":"振込 または 引落","dueDate":"支払期日(YYYY/MM/DD)","summary":"摘要・内容の要約(30文字程度)"}',
    "",
    "注意: 「取引先」は請求書を発行した側（振込先の会社）です。",
    "「◯◯御中」「◯◯様」「◯◯殿」と書かれている宛先の会社（請求先＝自社）は取引先ではないので、絶対に取引先として扱わないでください。"
  ].join("\n");
}

function extractJsonPayload(claudeStdout) {
  var envelope;
  try {
    envelope = JSON.parse(claudeStdout);
  } catch (e) {
    throw new Error("claude の出力がJSONではありません: " + claudeStdout.slice(0, 300));
  }
  var resultText = typeof envelope.result === "string" ? envelope.result : claudeStdout;
  var cleaned = resultText.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  var match = cleaned.match(/\{[\s\S]*\}/);
  if (match) cleaned = match[0];
  return JSON.parse(cleaned);
}

function runClaudeExtract(pdfPath, callback) {
  var prompt = buildPrompt(pdfPath);
  // プロンプトは引数ではなく標準入力で渡す。理由:
  // Windowsのclaudeはnpmの.cmdシムのためshell経由でないとspawnがENOENTになるが、
  // shell経由だと引数はエスケープされず連結されるだけなので、改行や引用符を含む
  // 長いプロンプトをコマンドライン引数で渡すとcmd.exe側で壊れてハングする。
  // 標準入力ならこの問題を回避できる。
  var args = CLAUDE_ARGS_BASE;
  // 子プロセスの環境変数から以下を取り除く:
  // - CLAUDE*/AI_AGENT: このサーバーがClaude Codeセッションの中から起動された
  //   場合に引き継がれ、claude側が「入れ子セッション」とみなしてしまうのを防ぐ。
  // - ANTHROPIC_API_KEY/ANTHROPIC_AUTH_TOKEN: 設定されているとログイン済みの
  //   サブスクリプション認証より優先されてしまう。誤って残った無効なキーで
  //   失敗するのを避け、常にサブスクリプションログインを使わせる
  //   （有料APIキーを意図的に使いたい場合はここを調整する）。
  var cleanEnv = {};
  Object.keys(process.env).forEach(function (k) {
    if (/^CLAUDE/i.test(k) || k === "AI_AGENT") return;
    if (k === "ANTHROPIC_API_KEY" || k === "ANTHROPIC_AUTH_TOKEN") return;
    cleanEnv[k] = process.env[k];
  });
  var child = spawn("claude", args, { windowsHide: true, shell: process.platform === "win32", env: cleanEnv });

  var stdout = "";
  var stderr = "";
  var finished = false;

  var timer = setTimeout(function () {
    if (finished) return;
    finished = true;
    child.kill();
    callback(new Error("タイムアウトしました（" + (CLAUDE_TIMEOUT_MS / 1000) + "秒）"));
  }, CLAUDE_TIMEOUT_MS);

  console.log("読み取り開始: " + path.basename(pdfPath));
  child.stdout.on("data", function (d) { stdout += d.toString("utf8"); });
  child.stderr.on("data", function (d) { stderr += d.toString("utf8"); });
  child.stdin.write(prompt, "utf8");
  child.stdin.end();

  child.on("error", function (err) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    callback(new Error("claude コマンドを起動できませんでした: " + err.message));
  });

  child.on("close", function (code) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);

    // claude は is_error:true の結果でも終了コード1でJSON本体を返すことがあるため、
    // 終了コードに関わらずまずstdoutのJSONを解釈し、その中のエラーメッセージを
    // 優先的に表示する（終了コードだけを見て詳細を捨てない）。
    var envelope = null;
    try { envelope = JSON.parse(stdout); } catch (e) { /* ignore */ }

    if (envelope && envelope.is_error) {
      console.log("読み取り失敗: " + path.basename(pdfPath) + " - " + envelope.result);
      callback(new Error("claude エラー: " + (envelope.result || "詳細不明")));
      return;
    }
    if (code !== 0) {
      console.log("読み取り失敗: " + path.basename(pdfPath) + " (code " + code + ")");
      callback(new Error("claude が異常終了しました (code " + code + "): " + (stderr || stdout).slice(0, 300)));
      return;
    }
    try {
      var fields = extractJsonPayload(stdout);
      console.log("読み取り完了: " + path.basename(pdfPath));
      callback(null, fields);
    } catch (e) {
      console.log("読み取り失敗（JSON解析エラー）: " + path.basename(pdfPath));
      callback(e);
    }
  });
}

function sendJson(res, status, obj) {
  var body = Buffer.from(JSON.stringify(obj), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length
  });
  res.end(body);
}

function serveStatic(req, res) {
  var reqPath = req.url === "/" ? "/index.html" : req.url;
  var filePath = path.join(PUBLIC_DIR, decodeURIComponent(reqPath.split("?")[0]));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(filePath, function (err, data) {
    if (err) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    var ext = path.extname(filePath).toLowerCase();
    var type = ext === ".html" ? "text/html; charset=utf-8" : ext === ".js" ? "text/javascript; charset=utf-8" : "application/octet-stream";
    res.writeHead(200, { "Content-Type": type });
    res.end(data);
  });
}

function handleExtract(req, res) {
  var chunks = [];
  req.on("data", function (c) { chunks.push(c); });
  req.on("end", function () {
    var buf = Buffer.concat(chunks);
    var fileNameHeader = req.headers["x-file-name"] || "unknown.pdf";
    var fileName = decodeURIComponent(fileNameHeader);
    var tempPath = path.join(os.tmpdir(), "invoice-extract-" + crypto.randomBytes(8).toString("hex") + ".pdf");

    fs.writeFile(tempPath, buf, function (writeErr) {
      if (writeErr) {
        sendJson(res, 500, { error: "一時ファイルの書き込みに失敗しました: " + writeErr.message });
        return;
      }
      runClaudeExtract(tempPath, function (err, fields) {
        fs.unlink(tempPath, function () {});
        if (err) {
          sendJson(res, 200, { fileName: fileName, error: err.message });
          return;
        }
        sendJson(res, 200, { fileName: fileName, fields: fields });
      });
    });
  });
}

var server = http.createServer(function (req, res) {
  if (req.method === "POST" && req.url === "/extract") {
    handleExtract(req, res);
    return;
  }
  if (req.method === "GET") {
    serveStatic(req, res);
    return;
  }
  res.writeHead(405);
  res.end("Method Not Allowed");
});

server.listen(PORT, function () {
  console.log("請求書AI抽出サーバー起動: http://localhost:" + PORT);
});
