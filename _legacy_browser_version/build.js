const fs = require("fs");
const path = require("path");

const root = __dirname;
const template = fs.readFileSync(path.join(root, "template.html"), "utf8");

const pdfjs = fs.readFileSync(path.join(root, "node_modules/pdfjs-dist/legacy/build/pdf.min.js"), "utf8");
const pdfWorker = fs.readFileSync(path.join(root, "node_modules/pdfjs-dist/legacy/build/pdf.worker.min.js"), "utf8");
const jszip = fs.readFileSync(path.join(root, "node_modules/jszip/dist/jszip.min.js"), "utf8");
const xlsx = fs.readFileSync(path.join(root, "node_modules/xlsx/dist/xlsx.full.min.js"), "utf8");

let out = template
  .replace("__PDFJS__", () => pdfjs)
  .replace("__PDFWORKER__", () => pdfWorker)
  .replace("__JSZIP__", () => jszip)
  .replace("__XLSX__", () => xlsx);

const outPath = path.join(root, "dist", "請求書_Excel変換ツール.html");
fs.mkdirSync(path.join(root, "dist"), { recursive: true });
fs.writeFileSync(outPath, out, "utf8");

console.log("Built:", outPath, `(${(out.length / 1024 / 1024).toFixed(2)} MB)`);
