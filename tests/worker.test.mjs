import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../src/worker.ts";
import {
  DEFAULT_WORKSPACE_FILES,
  WEBMCP_TOOLS,
  normalizeWorkspacePath,
  buildMemoryFsTree,
  parseAwkAnalyticsOutput,
  parseGrepOutput,
  validateToolArgs,
  webmcpToolsToOpenAiTools,
  parseAgentJsonAction,
  buildComparatorReport,
} from "../public/lib/workspace-model.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

function createMockEnv() {
  return {
    ASSETS: {
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/index.html") {
          return new Response("<!DOCTYPE html><html><title>Test</title></html>", {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "X-Frame-Options": "DENY",
            },
          });
        }
        if (url.pathname === "/styles.css") {
          return new Response("body {}", {
            status: 200,
            headers: { "Content-Type": "text/css; charset=utf-8" },
          });
        }
        if (url.pathname.endsWith(".js")) {
          return new Response("export {};", {
            status: 200,
            headers: { "Content-Type": "application/javascript; charset=utf-8" },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    },
  };
}

describe("Cloudflare Edge Worker & CSP hygiene", () => {
  it("serves / with required CSP directives, no X-Frame-Options, and no-cache", async () => {
    const res = await worker.fetch(
      new Request("https://unkernel-headless-webmcp-ui.kinlan-test.workers.dev/"),
      createMockEnv()
    );
    assert.equal(res.status, 200);
    const csp = res.headers.get("Content-Security-Policy") || "";
    assert.match(csp, /script-src 'self' 'wasm-unsafe-eval' https:\/\/llmchannel\.dev/);
    assert.match(csp, /worker-src 'self' blob:/);
    assert.match(csp, /frame-src 'self' https:\/\/llmchannel\.dev/);
    assert.match(csp, /connect-src 'self' http:\/\/localhost:11434 http:\/\/127\.0\.0\.1:11434/);
    assert.match(
      csp,
      /frame-ancestors 'self' https:\/\/aifoc\.us https:\/\/\*\.aifoc\.us http:\/\/localhost:\* http:\/\/127\.0\.0\.1:\*/
    );
    assert.equal(csp.includes("'unsafe-inline'"), false, "CSP must never allow unsafe-inline");
    assert.equal(res.headers.get("X-Frame-Options"), null);
    assert.equal(res.headers.get("Cache-Control"), "no-cache");
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  });

  it("returns 200 JSON on GET /api/health and 404 on unknown /api/*", async () => {
    const res = await worker.fetch(
      new Request("https://unkernel-headless-webmcp-ui.kinlan-test.workers.dev/api/health"),
      createMockEnv()
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.unkernelVersion, "0.3.0-261202-b033dc7");

    const miss = await worker.fetch(
      new Request("https://unkernel-headless-webmcp-ui.kinlan-test.workers.dev/api/nope"),
      createMockEnv()
    );
    assert.equal(miss.status, 404);
  });

  it("keeps /vendor/* out of run_worker_first and configures public/_headers immutable cache", () => {
    const wranglerCfg = JSON.parse(
      fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8")
    );
    const workerFirst = wranglerCfg.assets?.run_worker_first || [];
    for (const required of ["/", "/index.html", "/styles.css", "/app.js", "/*.js", "/lib/*", "/api/*"]) {
      assert.ok(workerFirst.includes(required), `run_worker_first must include ${required}`);
    }
    assert.equal(
      workerFirst.some((pattern) => pattern.startsWith("/vendor")),
      false,
      "run_worker_first must exclude /vendor/*"
    );

    const headersFile = fs.readFileSync(path.join(root, "public/_headers"), "utf8");
    assert.match(headersFile, /\/vendor\/unkernel\/\*/);
    assert.match(headersFile, /Cache-Control:\s*public,\s*max-age=31536000,\s*immutable/);
    assert.match(headersFile, /X-Content-Type-Options:\s*nosniff/);

    const gitignore = fs.readFileSync(path.join(root, ".gitignore"), "utf8");
    assert.match(gitignore, /^public\/vendor\/$/m);
  });

  it("passes CSS, HTML, embed, dark mode, DOM safety, and banned-word checks", () => {
    const html = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
    const css = fs.readFileSync(path.join(root, "public/styles.css"), "utf8");
    const appJs = fs.readFileSync(path.join(root, "public/app.js"), "utf8");
    const vmWorkerJs = fs.readFileSync(path.join(root, "public/vm-worker.js"), "utf8");

    assert.equal(/overflow-wrap\s*:\s*anywhere/i.test(css), false);
    assert.equal(/word-break\s*:\s*break-all/i.test(css), false);
    assert.match(css, /white-space:\s*nowrap/);
    assert.match(css, /\.table-wrap\s*\{/);
    assert.match(css, /@container\s+arch-diagram\s*\(min-width:\s*960px\)/);
    assert.match(css, /#1c1a17/i);

    assert.match(appJs, /embed/);
    assert.match(appJs, /ResizeObserver/);
    assert.match(appJs, /aifocus:lab-height/);
    assert.equal(/\binnerHTML\b/.test(appJs), false);
    assert.equal(/\beval\s*\(/.test(appJs), false);
    assert.equal(/\sstyle=/i.test(html), false);
    assert.equal(/\son[a-z]+\s*=/i.test(html), false);

    // Glossary must live inside #live-demo
    const liveDemoMatch = html.match(/<section id="live-demo"[\s\S]*?<\/section>\s*<section id="developer-code"/);
    assert.ok(liveDemoMatch, "Expected #live-demo section before #developer-code");
    assert.match(liveDemoMatch[0], /<details class="glossary-panel">/);

    assert.match(vmWorkerJs, /\/vendor\/unkernel\/0\.3\.0-261202-b033dc7\/web\.mjs/);

    // Banned anthropomorphic vocabulary across authored source files
    const bannedRe = /\b(thinks|believes|knows|understands|wants|learns|remembers)\b/i;
    const filesToScan = [
      "src/worker.ts",
      "public/index.html",
      "public/styles.css",
      "public/app.js",
      "public/vm-worker.js",
      "public/lib/workspace-model.js",
      "scripts/copy-unkernel.mjs",
      "README.md",
    ];
    for (const rel of filesToScan) {
      const text = fs.readFileSync(path.join(root, rel), "utf8");
      const match = text.match(bannedRe);
      assert.equal(match, null, `Banned anthropomorphic word "${match?.[0]}" found in ${rel}`);
    }
  });
});

describe("workspace-model pure logic", () => {
  it("normalizes paths and rejects traversal segments", () => {
    assert.equal(normalizeWorkspacePath("/work/sales-q4.csv"), "sales-q4.csv");
    assert.equal(normalizeWorkspacePath("site/index.html"), "site/index.html");
    assert.throws(() => normalizeWorkspacePath("../etc/passwd"));
    assert.throws(() => normalizeWorkspacePath(""));
  });

  it("builds nested MemoryFs trees from seed files", () => {
    const tree = buildMemoryFsTree({ ...DEFAULT_WORKSPACE_FILES });
    assert.equal(typeof tree["sales-q4.csv"], "string");
    assert.equal(typeof tree["config.json"], "string");
    assert.equal(typeof tree.site?.["index.html"], "string");
  });

  it("parses awk analytics output, grep matches, tool args, and comparator reports", () => {
    const analytics = parseAwkAnalyticsOutput(
      "ROW|EMEA|3|295|66500.00|63250.00|214.41\nROW|NAMER|3|425|95950.00|90852.00|213.77\nTOTAL|6|720|162450.00|154102.00\n",
      "",
      0,
      { file: "sales-q4.csv", sortBy: "revenue" }
    );
    assert.equal(analytics.rows.length, 2);
    assert.equal(analytics.rows[0].region, "NAMER");
    assert.equal(analytics.totals.units, 720);

    const hits = parseGrepOutput("/work/notes.md:4:- NAMER direct\n/work/config.json:7:  \"regions\": []\n");
    assert.equal(hits.length, 2);
    assert.equal(hits[0].file, "notes.md");
    assert.equal(hits[0].line, 4);

    assert.equal(WEBMCP_TOOLS.length, 5);
    assert.equal(webmcpToolsToOpenAiTools().length, 5);
    assert.equal(validateToolArgs("search_project", { query: "vsock" }).ok, true);
    assert.equal(validateToolArgs("search_project", { query: "" }).ok, false);
    assert.equal(validateToolArgs("analyze_csv_with_awk", { file: "../secret" }).ok, false);
    assert.equal(validateToolArgs("checkpoint_and_restore", { action: "checkpoint" }).ok, true);
    assert.equal(validateToolArgs("checkpoint_and_restore", { action: "destroy" }).ok, false);

    const parsedAction = parseAgentJsonAction(
      '```json\n{"action":"tool","tool":"search_project","arguments":{"query":"EMEA"}}\n```'
    );
    assert.equal(parsedAction.kind, "tool");
    assert.equal(parsedAction.tool, "search_project");

    const report = buildComparatorReport({
      structuredJson: analytics,
      structuredExecMs: 12.4,
      rawStdout: "=== REPORT ===\nREGION LINES UNITS GROSS NET\n---\nEMEA 3 295 66500.00 63250.00\n",
      rawExecMs: 13.8,
    });
    assert.equal(report.structured.schemaValid, true);
    assert.equal(report.rawShell.nonDataNoiseLines, 3);
    assert.equal(report.rawShell.rowCount, 1);
  });
});
