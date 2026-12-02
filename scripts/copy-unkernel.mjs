import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const UNKERNEL_VERSION = "0.3.0-261202-b033dc7";
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const srcDir = path.join(root, "node_modules", "unkernel", "dist");
const destDir = path.join(root, "public", "vendor", "unkernel", UNKERNEL_VERSION);

const FILES_TO_COPY = [
  "web.mjs",
  "unkernel.wasm",
  path.join("_chunks", "core.mjs"),
  path.join("_chunks", "rolldown-runtime.mjs"),
];

for (const relPath of FILES_TO_COPY) {
  const srcPath = path.join(srcDir, relPath);
  const destPath = path.join(destDir, relPath);
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Missing unkernel asset: ${srcPath}`);
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.copyFileSync(srcPath, destPath);
}

const wasmStat = fs.statSync(path.join(destDir, "unkernel.wasm"));
console.log(
  `Copied ${FILES_TO_COPY.length} unkernel@${UNKERNEL_VERSION} assets to public/vendor/unkernel/${UNKERNEL_VERSION}/ (unkernel.wasm: ${(wasmStat.size / (1024 * 1024)).toFixed(2)} MiB)`
);
