const fs = require("fs");
const path = require("path");

const root = __dirname;
const template = fs.readFileSync(path.join(root, "template.html"), "utf8");

const pdfjs = fs.readFileSync(path.join(root, "node_modules/pdfjs-dist/legacy/build/pdf.min.js"), "utf8");
const pdfWorker = fs.readFileSync(path.join(root, "node_modules/pdfjs-dist/legacy/build/pdf.worker.min.js"), "utf8");
const xlsx = fs.readFileSync(path.join(root, "node_modules/xlsx/dist/xlsx.full.min.js"), "utf8");

// 日本語PDFの多くはCID(Identity-H等)フォントを使っており、pdf.js側にCMapを
// 渡さないと文字が復元できない。file:// で開いてもfetchできるよう、
// CMap(.bcmap)ファイル一式をbase64化してHTMLに直接埋め込む。
const cmapsDir = path.join(root, "node_modules/pdfjs-dist/cmaps");
const cmapEntries = {};
for (const name of fs.readdirSync(cmapsDir)) {
  if (!name.endsWith(".bcmap")) continue;
  const key = name.replace(/\.bcmap$/, "");
  try {
    cmapEntries[key] = fs.readFileSync(path.join(cmapsDir, name)).toString("base64");
  } catch (e) {
    console.error("Failed to read cmap:", name, e.message);
    throw e;
  }
}
const cmapsJson = JSON.stringify(cmapEntries);

let out = template
  .replace("__PDFJS__", () => pdfjs)
  .replace("__PDFWORKER__", () => pdfWorker)
  .replace("__XLSX__", () => xlsx)
  .replace("__CMAPS_JSON__", () => cmapsJson);

const outPath = path.join(root, "dist", "請求書_Excel変換ツール.html");
fs.mkdirSync(path.join(root, "dist"), { recursive: true });
fs.writeFileSync(outPath, out, "utf8");

console.log("Built:", outPath, `(${(out.length / 1024 / 1024).toFixed(2)} MB)`);
