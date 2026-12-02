// @ts-check

/**
 * Pure, strictly typed domain model for the Unkernel Headless WebMCP UI lab.
 * Shared across the Dedicated Worker (public/vm-worker.js), main thread (public/app.js),
 * and Node v25 integration tests.
 */

export const UNKERNEL_VERSION = "0.3.0-261202-b033dc7";
export const UNKERNEL_WEB_MODULE = `/vendor/unkernel/${UNKERNEL_VERSION}/web.mjs`;
export const WORKSPACE_MOUNT = "/work";

const TEXT_ENCODER = new TextEncoder();

/**
 * @param {string} text
 * @returns {number}
 */
export function utf8ByteLength(text) {
  return TEXT_ENCODER.encode(String(text ?? "")).byteLength;
}

/** @type {Readonly<Record<string, string>>} */
export const DEFAULT_WORKSPACE_FILES = Object.freeze({
  "sales-q4.csv": [
    "region,product,channel,units,unit_price,discount_pct",
    "EMEA,Core-VM,Direct,140,220,5",
    "EMEA,Edge-Relay,Partner,95,180,10",
    "EMEA,Audit-Pack,Direct,60,310,0",
    "NAMER,Core-VM,Direct,210,220,4",
    "NAMER,Edge-Relay,Direct,130,180,5",
    "NAMER,Audit-Pack,Partner,85,310,8",
    "APAC,Core-VM,Partner,115,220,6",
    "APAC,Edge-Relay,Direct,90,180,0",
    "APAC,Audit-Pack,Direct,48,310,5",
    "LATAM,Core-VM,Partner,64,220,10",
    "LATAM,Edge-Relay,Partner,52,180,8",
    "LATAM,Audit-Pack,Direct,24,310,0",
  ].join("\n") + "\n",

  "notes.md": [
    "# Q4 Browser VM Launch Notes",
    "",
    "## Highlights",
    "- NAMER direct Core-VM volume led Q4 revenue ahead of EMEA and APAC.",
    "- Loopback preview service serves `/work/site/index.html` on port 8080 over vsock.",
    "- Zero external network sockets are attached (`net` omitted from `createKernel`).",
    "",
    "## Action Items",
    "- Verify BusyBox `awk` net-revenue formula accounts for `discount_pct`.",
    "- Confirm `config.json` target margin (`42%`) against regional averages.",
    "- Capture a VM memory checkpoint before running batch edits on `sales-q4.csv`.",
  ].join("\n") + "\n",

  "config.json":
    JSON.stringify(
      {
        project: "unkernel-headless-webmcp-ui",
        currency: "USD",
        servicePort: 8080,
        mountPoint: "/work",
        targetMarginPct: 42,
        regions: ["EMEA", "NAMER", "APAC", "LATAM"],
        networkPolicy: "loopback-vsock-only",
      },
      null,
      2
    ) + "\n",

  "site/index.html": [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8">',
    "  <title>Guest Loopback Status — /work/site</title>",
    "</head>",
    "<body>",
    "  <main>",
    "    <h1>Q4 Revenue &amp; Runtime Status</h1>",
    "    <p>Served directly from inside Linux 7.x loopback port 8080 over vsock with zero external sockets.</p>",
    "    <ul>",
    "      <li>Workspace mount: /work (9p MemoryFs)</li>",
    "      <li>Primary dataset: /work/sales-q4.csv (12 line items, 4 regions)</li>",
    "      <li>Edit /work/site/index.html in the File Explorer and click Fetch Preview to observe live guest updates.</li>",
    "    </ul>",
    "  </main>",
    "</body>",
    "</html>",
  ].join("\n") + "\n",
});

/**
 * Normalizes a workspace-relative path (no leading slash, no traversal).
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeWorkspacePath(rawPath) {
  const cleaned = String(rawPath ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/work\/?/, "")
    .replace(/^\/+/, "");
  if (!cleaned) {
    throw new Error("Path must not be empty");
  }
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length === 0) {
    throw new Error("Path must not be empty");
  }
  for (const part of parts) {
    if (part === "." || part === ".." || /[\0\r\n]/.test(part)) {
      throw new Error(`Invalid path segment: ${part}`);
    }
  }
  return parts.join("/");
}

/**
 * Converts a flat `{ "a/b.txt": "content" }` map into a nested FsTree object for MemoryFs.
 * @param {Record<string, string>} flatFiles
 * @returns {Record<string, unknown>}
 */
export function buildMemoryFsTree(flatFiles) {
  /** @type {Record<string, unknown>} */
  const root = {};
  for (const [rawPath, content] of Object.entries(flatFiles)) {
    const normalized = normalizeWorkspacePath(rawPath);
    const parts = normalized.split("/");
    /** @type {Record<string, unknown>} */
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const dir = parts[i];
      const existing = cursor[dir];
      if (!existing || typeof existing !== "object") {
        cursor[dir] = {};
      }
      cursor = /** @type {Record<string, unknown>} */ (cursor[dir]);
    }
    cursor[parts[parts.length - 1]] = String(content);
  }
  return root;
}

/**
 * Builds the BusyBox awk script used for CSV regional revenue analytics.
 * Emits pipe-delimited records:
 *   ROW|region|rowCount|units|grossRevenue|netRevenue|avgUnitPrice
 *   TOTAL|rowCount|units|grossRevenue|netRevenue
 *
 * @param {{ region?: string }} [options]
 * @returns {string}
 */
export function buildCsvAwkProgram(options = {}) {
  const regionFilter = typeof options.region === "string" ? options.region.trim() : "";
  const escapedFilter = regionFilter.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return [
    "NR == 1 { next }",
    "NF < 6 { next }",
    `{`,
    `  r = $1; gsub(/^[ \\t\\r]+|[ \\t\\r]+$/, "", r);`,
    escapedFilter ? `  if (tolower(r) != tolower("${escapedFilter}")) next;` : "",
    `  u = $4 + 0; p = $5 + 0; d = $6 + 0;`,
    `  gross = u * p;`,
    `  net = gross * (1 - d / 100);`,
    `  rows[r] += 1;`,
    `  units[r] += u;`,
    `  grossSum[r] += gross;`,
    `  netSum[r] += net;`,
    `  totalRows += 1;`,
    `  totalUnits += u;`,
    `  totalGross += gross;`,
    `  totalNet += net;`,
    `}`,
    `END {`,
    `  for (r in rows) {`,
    `    avg = units[r] > 0 ? netSum[r] / units[r] : 0;`,
    `    printf "ROW|%s|%d|%d|%.2f|%.2f|%.2f\\n", r, rows[r], units[r], grossSum[r], netSum[r], avg;`,
    `  }`,
    `  printf "TOTAL|%d|%d|%.2f|%.2f\\n", totalRows + 0, totalUnits + 0, totalGross + 0, totalNet + 0;`,
    `}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Builds a human-oriented raw shell awk table script for the Structured vs Raw Shell comparator.
 * @param {{ region?: string }} [options]
 * @returns {string}
 */
export function buildRawShellAwkProgram(options = {}) {
  const regionFilter = typeof options.region === "string" ? options.region.trim() : "";
  const escapedFilter = regionFilter.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return [
    `BEGIN {`,
    `  print "=== Q4 SALES REPORT (RAW SHELL STDOUT) ===";`,
    `  printf "%-8s %6s %8s %12s %12s\\n", "REGION", "LINES", "UNITS", "GROSS_USD", "NET_USD";`,
    `  print "--------------------------------------------------";`,
    `}`,
    "NR == 1 { next }",
    "NF < 6 { next }",
    `{`,
    `  r = $1; gsub(/^[ \\t\\r]+|[ \\t\\r]+$/, "", r);`,
    escapedFilter ? `  if (tolower(r) != tolower("${escapedFilter}")) next;` : "",
    `  u = $4 + 0; p = $5 + 0; d = $6 + 0;`,
    `  gross = u * p;`,
    `  net = gross * (1 - d / 100);`,
    `  rows[r] += 1; units[r] += u; grossSum[r] += gross; netSum[r] += net;`,
    `  totalRows += 1; totalUnits += u; totalGross += gross; totalNet += net;`,
    `}`,
    `END {`,
    `  for (r in rows) {`,
    `    printf "%-8s %6d %8d %12.2f %12.2f\\n", r, rows[r], units[r], grossSum[r], netSum[r];`,
    `  }`,
    `  print "--------------------------------------------------";`,
    `  printf "GRAND TOTAL: %d lines | %d units | $%.2f gross | $%.2f net\\n", totalRows + 0, totalUnits + 0, totalGross + 0, totalNet + 0;`,
    `}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * @typedef {{
 *   region: string,
 *   lineItems: number,
 *   units: number,
 *   grossRevenue: number,
 *   netRevenue: number,
 *   avgNetUnitPrice: number,
 *   sharePct: number
 * }} AnalyticsRegionRow
 */

/**
 * @typedef {{
 *   file: string,
 *   filterRegion: string | null,
 *   sortBy: "revenue" | "units" | "region",
 *   rows: AnalyticsRegionRow[],
 *   totals: {
 *     lineItems: number,
 *     units: number,
 *     grossRevenue: number,
 *     netRevenue: number
 *   },
 *   awkExitCode: number,
 *   stderr: string
 * }} CsvAnalyticsResult
 */

/**
 * Parses machine-delimited output from buildCsvAwkProgram into typed JSON.
 * @param {string} stdout
 * @param {string} stderr
 * @param {number} exitCode
 * @param {{ file?: string, region?: string | null, sortBy?: "revenue" | "units" | "region" }} [meta]
 * @returns {CsvAnalyticsResult}
 */
export function parseAwkAnalyticsOutput(stdout, stderr, exitCode, meta = {}) {
  const sortBy =
    meta.sortBy === "units" || meta.sortBy === "region" ? meta.sortBy : "revenue";
  /** @type {AnalyticsRegionRow[]} */
  const rows = [];
  let totalLineItems = 0;
  let totalUnits = 0;
  let totalGross = 0;
  let totalNet = 0;

  const lines = String(stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    const parts = line.split("|");
    if (parts[0] === "ROW" && parts.length >= 7) {
      rows.push({
        region: parts[1],
        lineItems: Number.parseInt(parts[2], 10) || 0,
        units: Number.parseInt(parts[3], 10) || 0,
        grossRevenue: Number.parseFloat(parts[4]) || 0,
        netRevenue: Number.parseFloat(parts[5]) || 0,
        avgNetUnitPrice: Number.parseFloat(parts[6]) || 0,
        sharePct: 0,
      });
    } else if (parts[0] === "TOTAL" && parts.length >= 5) {
      totalLineItems = Number.parseInt(parts[1], 10) || 0;
      totalUnits = Number.parseInt(parts[2], 10) || 0;
      totalGross = Number.parseFloat(parts[3]) || 0;
      totalNet = Number.parseFloat(parts[4]) || 0;
    }
  }

  for (const row of rows) {
    row.sharePct =
      totalNet > 0 ? Math.round((row.netRevenue / totalNet) * 1000) / 10 : 0;
  }

  rows.sort((a, b) => {
    if (sortBy === "units") return b.units - a.units || a.region.localeCompare(b.region);
    if (sortBy === "region") return a.region.localeCompare(b.region);
    return b.netRevenue - a.netRevenue || a.region.localeCompare(b.region);
  });

  return {
    file: meta.file || "sales-q4.csv",
    filterRegion: meta.region ? String(meta.region) : null,
    sortBy,
    rows,
    totals: {
      lineItems: totalLineItems,
      units: totalUnits,
      grossRevenue: Math.round(totalGross * 100) / 100,
      netRevenue: Math.round(totalNet * 100) / 100,
    },
    awkExitCode: exitCode,
    stderr: String(stderr ?? "").trim(),
  };
}

/**
 * @typedef {{
 *   file: string,
 *   line: number,
 *   text: string
 * }} GrepMatch
 */

/**
 * Parses `grep -rn` output rooted at `/work`.
 * @param {string} stdout
 * @returns {GrepMatch[]}
 */
export function parseGrepOutput(stdout) {
  /** @type {GrepMatch[]} */
  const matches = [];
  const lines = String(stdout ?? "").split(/\r?\n/);
  for (const rawLine of lines) {
    if (!rawLine) continue;
    const match = rawLine.match(/^([^:]+):(\d+):(.*)$/);
    if (!match) continue;
    const rawFile = match[1].replace(/^\/work\/?/, "");
    const lineNum = Number.parseInt(match[2], 10);
    if (!Number.isFinite(lineNum)) continue;
    matches.push({
      file: rawFile,
      line: lineNum,
      text: match[3],
    });
  }
  return matches;
}

/**
 * @typedef {{
 *   name: "list_workspace_files" | "analyze_csv_with_awk" | "search_project" | "preview_guest_http" | "checkpoint_and_restore",
 *   title: string,
 *   description: string,
 *   inputSchema: Record<string, unknown>,
 *   sampleArgs: Record<string, unknown>
 * }} WebMcpToolSpec
 */

/** @type {readonly WebMcpToolSpec[]} */
export const WEBMCP_TOOLS = Object.freeze([
  {
    name: "list_workspace_files",
    title: "List Workspace Files",
    description:
      "Lists files currently mounted inside the Linux /work 9p MemoryFs with byte counts and optional prefix filter.",
    inputSchema: {
      type: "object",
      properties: {
        prefix: {
          type: "string",
          description: "Optional relative path prefix filter, e.g. 'site/' or 'sales'.",
        },
      },
      additionalProperties: false,
    },
    sampleArgs: {},
  },
  {
    name: "analyze_csv_with_awk",
    title: "Analyze CSV with BusyBox awk",
    description:
      "Executes BusyBox awk inside the browser Linux 7.x VM over a /work CSV file and returns structured per-region units, gross revenue, net revenue, and revenue share.",
    inputSchema: {
      type: "object",
      properties: {
        file: {
          type: "string",
          description: "Workspace CSV filename relative to /work (default: 'sales-q4.csv').",
        },
        region: {
          type: "string",
          description: "Optional region filter (EMEA, NAMER, APAC, LATAM).",
        },
        sortBy: {
          type: "string",
          enum: ["revenue", "units", "region"],
          description: "Sort order for returned region rows.",
        },
      },
      additionalProperties: false,
    },
    sampleArgs: {
      file: "sales-q4.csv",
      sortBy: "revenue",
    },
  },
  {
    name: "search_project",
    title: "Search Project with BusyBox grep",
    description:
      "Executes BusyBox grep -rn inside Linux /work to locate matching files, line numbers, and excerpts.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Non-empty literal search string for grep -F.",
        },
        caseSensitive: {
          type: "boolean",
          description: "When false (default), runs case-insensitive search (-i).",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    sampleArgs: {
      query: "EMEA",
      caseSensitive: false,
    },
  },
  {
    name: "preview_guest_http",
    title: "Preview Guest Loopback HTTP",
    description:
      "Starts the guest BusyBox loopback HTTP server serving /work/site on 127.0.0.1:8080 inside Linux and fetches the requested path via vm.fetch() over vsock with zero network sockets.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "HTTP path on localhost:8080 (default: '/').",
        },
      },
      additionalProperties: false,
    },
    sampleArgs: {
      path: "/",
    },
  },
  {
    name: "checkpoint_and_restore",
    title: "Checkpoint & Restore Linux VM",
    description:
      "Captures a live Linux kernel memory snapshot plus /work file state ('checkpoint'), writes a test mutation ('mutate'), or restores the saved kernel and workspace state ('restore').",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["checkpoint", "mutate", "restore"],
          description: "Lifecycle operation to execute against the VM.",
        },
        label: {
          type: "string",
          description: "Optional short checkpoint label when action is 'checkpoint'.",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
    sampleArgs: {
      action: "checkpoint",
      label: "baseline-q4",
    },
  },
]);

/**
 * Validates and normalizes arguments for any of the 5 WebMCP tools.
 * @param {string} toolName
 * @param {unknown} rawArgs
 * @returns {{ ok: true, args: Record<string, unknown> } | { ok: false, error: string }}
 */
export function validateToolArgs(toolName, rawArgs) {
  const input =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? /** @type {Record<string, unknown>} */ (rawArgs)
      : {};

  if (toolName === "list_workspace_files") {
    const allowed = new Set(["prefix"]);
    for (const key of Object.keys(input)) {
      if (!allowed.has(key)) return { ok: false, error: `Unknown argument: ${key}` };
    }
    const prefix =
      typeof input.prefix === "string" ? input.prefix.trim().replace(/^\/+/, "") : "";
    return { ok: true, args: prefix ? { prefix } : {} };
  }

  if (toolName === "analyze_csv_with_awk") {
    const allowed = new Set(["file", "region", "sortBy"]);
    for (const key of Object.keys(input)) {
      if (!allowed.has(key)) return { ok: false, error: `Unknown argument: ${key}` };
    }
    let file = "sales-q4.csv";
    if (typeof input.file === "string" && input.file.trim()) {
      try {
        file = normalizeWorkspacePath(input.file);
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Invalid file path",
        };
      }
    }
    const region =
      typeof input.region === "string" && input.region.trim()
        ? input.region.trim().slice(0, 32)
        : "";
    const rawSort = typeof input.sortBy === "string" ? input.sortBy.trim() : "revenue";
    if (!["revenue", "units", "region"].includes(rawSort)) {
      return { ok: false, error: "sortBy must be 'revenue', 'units', or 'region'" };
    }
    return {
      ok: true,
      args: {
        file,
        ...(region ? { region } : {}),
        sortBy: rawSort,
      },
    };
  }

  if (toolName === "search_project") {
    const allowed = new Set(["query", "caseSensitive"]);
    for (const key of Object.keys(input)) {
      if (!allowed.has(key)) return { ok: false, error: `Unknown argument: ${key}` };
    }
    const query = typeof input.query === "string" ? input.query.trim() : "";
    if (!query) {
      return { ok: false, error: "query must be a non-empty string" };
    }
    if (query.length > 120 || /[\0\r\n]/.test(query)) {
      return { ok: false, error: "query must be a single line up to 120 characters" };
    }
    const caseSensitive = input.caseSensitive === true;
    return { ok: true, args: { query, caseSensitive } };
  }

  if (toolName === "preview_guest_http") {
    const allowed = new Set(["path"]);
    for (const key of Object.keys(input)) {
      if (!allowed.has(key)) return { ok: false, error: `Unknown argument: ${key}` };
    }
    let reqPath = typeof input.path === "string" && input.path.trim() ? input.path.trim() : "/";
    if (!reqPath.startsWith("/")) reqPath = `/${reqPath}`;
    if (reqPath.includes("..") || /[\0\r\n\s]/.test(reqPath)) {
      return { ok: false, error: "path must not contain traversal or whitespace" };
    }
    return { ok: true, args: { path: reqPath } };
  }

  if (toolName === "checkpoint_and_restore") {
    const allowed = new Set(["action", "label"]);
    for (const key of Object.keys(input)) {
      if (!allowed.has(key)) return { ok: false, error: `Unknown argument: ${key}` };
    }
    const action = typeof input.action === "string" ? input.action.trim() : "";
    if (!["checkpoint", "mutate", "restore"].includes(action)) {
      return { ok: false, error: "action must be 'checkpoint', 'mutate', or 'restore'" };
    }
    const label =
      typeof input.label === "string" && input.label.trim()
        ? input.label.trim().replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 40)
        : "checkpoint-1";
    return { ok: true, args: { action, label } };
  }

  return { ok: false, error: `Unknown tool: ${toolName}` };
}

/**
 * Converts WEBMCP_TOOLS into OpenAI Chat Completions tool definitions.
 * @returns {Array<{ type: "function", function: { name: string, description: string, parameters: Record<string, unknown> } }>}
 */
export function webmcpToolsToOpenAiTools() {
  return WEBMCP_TOOLS.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
}

/**
 * Extracts a JSON tool-call directive from LLM text (used for Chrome Built-in AI or JSON fallback).
 * Expected shapes:
 *   {"action":"tool","tool":"analyze_csv_with_awk","arguments":{"sortBy":"revenue"}}
 *   {"action":"final","answer":"..."}
 *
 * @param {string} rawText
 * @returns {{ kind: "tool", tool: string, arguments: Record<string, unknown> } | { kind: "final", answer: string }}
 */
export function parseAgentJsonAction(rawText) {
  const text = String(rawText ?? "").trim();
  if (!text) return { kind: "final", answer: "" };

  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence?.[1]?.trim() || text;
  const first = candidate.indexOf("{");
  const last = candidate.lastIndexOf("}");
  if (first !== -1 && last > first) {
    try {
      const parsed = JSON.parse(candidate.slice(first, last + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (parsed.action === "tool" && typeof parsed.tool === "string") {
          const args =
            parsed.arguments && typeof parsed.arguments === "object" && !Array.isArray(parsed.arguments)
              ? parsed.arguments
              : {};
          return { kind: "tool", tool: parsed.tool, arguments: args };
        }
        if (parsed.action === "final" && typeof parsed.answer === "string") {
          return { kind: "final", answer: parsed.answer };
        }
      }
    } catch {
      // Fall through to plain final text
    }
  }
  return { kind: "final", answer: text };
}

/**
 * Compares a real WebMCP typed JSON execution against a real raw shell stdout execution.
 * @param {{
 *   structuredJson: CsvAnalyticsResult,
 *   structuredExecMs: number,
 *   rawStdout: string,
 *   rawExecMs: number
 * }} input
 */
export function buildComparatorReport(input) {
  const structuredSerialized = JSON.stringify(input.structuredJson);
  const structuredBytes = utf8ByteLength(structuredSerialized);
  const rawBytes = utf8ByteLength(input.rawStdout);

  // Test parse stability: structured JSON validates against typed schema keys,
  // whereas naive whitespace column splitting breaks on decorative headers/banners or shifted columns.
  const rawLines = input.rawStdout.split(/\r?\n/).filter(Boolean);
  let rawNonDataLines = 0;
  let rawParsedRows = 0;
  for (const line of rawLines) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length === 5 && /^\d+$/.test(tokens[1]) && /^\d+\.\d{2}$/.test(tokens[4])) {
      rawParsedRows += 1;
    } else {
      rawNonDataLines += 1;
    }
  }

  // Simulate adding a harmless stderr/warning banner or currency symbol to raw shell output vs typed JSON
  const structuredSchemaValid =
    Array.isArray(input.structuredJson.rows) &&
    typeof input.structuredJson.totals?.netRevenue === "number" &&
    input.structuredJson.awkExitCode === 0;

  return {
    structured: {
      wireBytes: structuredBytes,
      execMs: Math.round(input.structuredExecMs * 10) / 10,
      rowCount: input.structuredJson.rows.length,
      parseStability: structuredSchemaValid ? "Deterministic JSON schema" : "Schema error",
      nonDataNoiseLines: 0,
      schemaValid: structuredSchemaValid,
      payloadPreview: JSON.stringify(input.structuredJson, null, 2),
    },
    rawShell: {
      wireBytes: rawBytes,
      execMs: Math.round(input.rawExecMs * 10) / 10,
      rowCount: rawParsedRows,
      parseStability:
        rawNonDataLines > 0
          ? `Fragile (${rawNonDataLines} banner/divider lines require regex stripping)`
          : "Whitespace-dependent",
      nonDataNoiseLines: rawNonDataLines,
      schemaValid: false,
      payloadPreview: input.rawStdout,
    },
    deltaBytes: rawBytes - structuredBytes,
    deltaExecMs: Math.round((input.rawExecMs - input.structuredExecMs) * 10) / 10,
  };
}
