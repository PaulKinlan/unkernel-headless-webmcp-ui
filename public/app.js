import {
  WEBMCP_TOOLS,
  validateToolArgs,
  webmcpToolsToOpenAiTools,
  parseAgentJsonAction,
  utf8ByteLength,
} from "/lib/workspace-model.js";
import { highlightElement } from "/lib/syntax-highlight.js";

const isEmbedMode = new URLSearchParams(window.location.search).get("embed") === "1";
if (isEmbedMode) {
  document.documentElement.dataset.embed = "1";
}

if (window.parent !== window || isEmbedMode) {
  let lastPostedHeight = 0;
  let heightRaf = 0;
  const postHeight = () => {
    heightRaf = 0;
    const height = Math.ceil(document.documentElement.scrollHeight);
    if (Math.abs(height - lastPostedHeight) >= 4) {
      lastPostedHeight = height;
      window.parent.postMessage({ type: "aifocus:lab-height", height }, "*");
    }
  };
  const scheduleHeightPost = () => {
    if (!heightRaf) {
      heightRaf = window.requestAnimationFrame(postHeight);
    }
  };
  if (typeof ResizeObserver === "function" && document.body) {
    const observer = new ResizeObserver(scheduleHeightPost);
    observer.observe(document.body);
  }
  window.addEventListener("load", scheduleHeightPost);
  scheduleHeightPost();
}

function isNestedIframe() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function setPill(el, text, variant = "neutral") {
  if (!el) return;
  el.textContent = text;
  el.className = `pill pill-${variant}`;
}

function formatUsd(value) {
  const num = Number(value) || 0;
  return `$${num.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

const state = {
  worker: null,
  rpcSeq: 0,
  pendingRpc: new Map(),
  booted: false,
  booting: false,
  files: [],
  activeFile: "sales-q4.csv",
  fsChanges: [],
  selectedTool: WEBMCP_TOOLS[1].name,
  nativeWebMcp: false,
  localTools: new Map(),
  portAuthorityAi: null,
};

const dom = {
  vmStatusPill: document.getElementById("vm-status-pill"),
  webmcpStatusPill: document.getElementById("webmcp-status-pill"),
  vmKernelSummary: document.getElementById("vm-kernel-summary"),
  bootVmBtn: document.getElementById("boot-vm-btn"),
  runWalkthroughBtn: document.getElementById("run-walkthrough-btn"),
  kpiKernel: document.getElementById("kpi-kernel"),
  kpiBootMs: document.getElementById("kpi-boot-ms"),
  kpiNetwork: document.getElementById("kpi-network"),
  kpiMount: document.getElementById("kpi-mount"),
  runtimeFeedback: document.getElementById("runtime-feedback"),
  tryFeedback: document.getElementById("try-feedback"),
  tryStep1Btn: document.getElementById("try-step-1"),
  tryStep2Btn: document.getElementById("try-step-2"),
  tryStep3Btn: document.getElementById("try-step-3"),

  // File Explorer
  fileList: document.getElementById("file-list"),
  resetWorkspaceBtn: document.getElementById("reset-workspace-btn"),
  fileEditorForm: document.getElementById("file-editor-form"),
  editorPathInput: document.getElementById("editor-path-input"),
  editorSizePill: document.getElementById("editor-size-pill"),
  editorContent: document.getElementById("editor-content"),
  fsChangeCount: document.getElementById("fs-change-count"),
  fsChangeList: document.getElementById("fs-change-list"),

  // CSV Analytics
  awkTimingPill: document.getElementById("awk-timing-pill"),
  analyticsForm: document.getElementById("analytics-form"),
  analyticsRegion: document.getElementById("analytics-region"),
  analyticsSort: document.getElementById("analytics-sort"),
  awkTotalNet: document.getElementById("awk-total-net"),
  awkTotalGross: document.getElementById("awk-total-gross"),
  awkTotalUnits: document.getElementById("awk-total-units"),
  awkWireBytes: document.getElementById("awk-wire-bytes"),
  analyticsBars: document.getElementById("analytics-bars"),
  analyticsTbody: document.getElementById("analytics-tbody"),

  // Search
  grepTimingPill: document.getElementById("grep-timing-pill"),
  searchForm: document.getElementById("search-form"),
  searchQuery: document.getElementById("search-query"),
  searchCase: document.getElementById("search-case"),
  searchResults: document.getElementById("search-results"),

  // Loopback HTTP Preview
  httpdStatusPill: document.getElementById("httpd-status-pill"),
  httpdForm: document.getElementById("httpd-form"),
  httpdPath: document.getElementById("httpd-path"),
  httpdMeta: document.getElementById("httpd-meta"),
  httpdBackendLabel: document.getElementById("httpd-backend-label"),
  httpdRenderedPreview: document.getElementById("httpd-rendered-preview"),
  httpdRawSource: document.getElementById("httpd-raw-source"),

  // Comparator
  runComparatorBtn: document.getElementById("run-comparator-btn"),
  comparatorTbody: document.getElementById("comparator-tbody"),
  compareStructuredCode: document.getElementById("compare-structured-code"),
  compareRawCode: document.getElementById("compare-raw-code"),

  // WebMCP + LLM Runner
  webmcpRegPill: document.getElementById("webmcp-reg-pill"),
  webmcpToolList: document.getElementById("webmcp-tool-list"),
  webmcpToolDesc: document.getElementById("webmcp-tool-desc"),
  webmcpInvokeForm: document.getElementById("webmcp-invoke-form"),
  webmcpArgsInput: document.getElementById("webmcp-args-input"),
  webmcpExecMeta: document.getElementById("webmcp-exec-meta"),
  webmcpResultCode: document.getElementById("webmcp-result-code"),
  webmcpCheckpointBtn: document.getElementById("webmcp-checkpoint-btn"),
  webmcpMutateBtn: document.getElementById("webmcp-mutate-btn"),
  webmcpRestoreBtn: document.getElementById("webmcp-restore-btn"),

  llmPaStatus: document.getElementById("llm-pa-status"),
  llmChromeStatus: document.getElementById("llm-chrome-status"),
  llmOllamaStatus: document.getElementById("llm-ollama-status"),
  ollamaModelInput: document.getElementById("ollama-model-input"),
  connectPaBtn: document.getElementById("connect-pa-btn"),
  paIframeNotice: document.getElementById("pa-iframe-notice"),
  agentPromptForm: document.getElementById("agent-prompt-form"),
  agentPromptInput: document.getElementById("agent-prompt-input"),
  runLlmAgentBtn: document.getElementById("run-llm-agent-btn"),
  runScriptedAgentBtn: document.getElementById("run-scripted-agent-btn"),
  agentStatus: document.getElementById("agent-status"),
  agentTraceList: document.getElementById("agent-trace-list"),

  // Optional Console Peek
  consolePeekDetails: document.getElementById("console-peek-details"),
  refreshConsolePeekBtn: document.getElementById("refresh-console-peek-btn"),
  consolePeekOutput: document.getElementById("console-peek-output"),
};

function ensureWorker() {
  if (state.worker) return state.worker;
  const worker = new Worker("/vm-worker.js", { type: "module" });
  worker.addEventListener("message", (event) => {
    const msg = event.data || {};
    if (msg.event === "fs_change" && msg.payload) {
      handleFsChangeEvent(msg.payload);
      return;
    }
    const pending = state.pendingRpc.get(msg.id);
    if (!pending) return;
    state.pendingRpc.delete(msg.id);
    if (msg.ok) {
      pending.resolve(msg.result);
    } else {
      pending.reject(new Error(msg.error || "Worker RPC failed"));
    }
  });
  worker.addEventListener("error", (err) => {
    const message = err.message || "Dedicated Worker script error";
    setPill(dom.vmStatusPill, "Linux VM: Error", "danger");
    if (dom.runtimeFeedback) {
      dom.runtimeFeedback.textContent = message;
    }
    for (const pending of state.pendingRpc.values()) {
      pending.reject(new Error(message));
    }
    state.pendingRpc.clear();
  });
  state.worker = worker;
  return worker;
}

function callWorker(type, params = {}) {
  const worker = ensureWorker();
  state.rpcSeq += 1;
  const id = `rpc_${state.rpcSeq}`;
  return new Promise((resolve, reject) => {
    state.pendingRpc.set(id, { resolve, reject });
    worker.postMessage({ id, type, params });
  });
}

function handleFsChangeEvent(payload) {
  if (Array.isArray(payload.files)) {
    state.files = payload.files;
    renderFileList();
    if (dom.kpiMount) {
      dom.kpiMount.textContent = `/work (${state.files.length} files)`;
    }
  }
  state.fsChanges.unshift(payload);
  if (state.fsChanges.length > 20) {
    state.fsChanges.length = 20;
  }
  renderFsChangeFeed();

  // If the guest mutated the currently open file, refresh editor content without stealing focus
  if (
    payload.source !== "host-ui" &&
    (payload.path === state.activeFile || payload.type === "restore")
  ) {
    loadFileIntoEditor(state.activeFile, false).catch(() => {});
  }
}

function renderFsChangeFeed() {
  setPill(
    dom.fsChangeCount,
    `${state.fsChanges.length} event${state.fsChanges.length === 1 ? "" : "s"}`,
    state.fsChanges.length > 0 ? "ok" : "neutral"
  );
  if (!dom.fsChangeList) return;
  const frag = document.createDocumentFragment();
  if (state.fsChanges.length === 0) {
    const li = document.createElement("li");
    li.textContent = "Waiting for /work edits or guest 9p writes…";
    frag.appendChild(li);
  } else {
    for (const ev of state.fsChanges.slice(0, 8)) {
      const li = document.createElement("li");
      const timeStr = String(ev.timestamp || "").slice(11, 19);
      li.textContent = `[${timeStr}] ${ev.source} · ${ev.type} -> /work/${ev.path}`;
      frag.appendChild(li);
    }
  }
  dom.fsChangeList.replaceChildren(frag);
}

function renderFileList() {
  if (!dom.fileList) return;
  const frag = document.createDocumentFragment();
  for (const file of state.files) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `file-item-btn${file.path === state.activeFile ? " is-active" : ""}`;
    btn.dataset.filePath = file.path;

    const nameSpan = document.createElement("span");
    nameSpan.textContent = file.path;
    const sizeSpan = document.createElement("span");
    sizeSpan.className = "file-size-tag";
    sizeSpan.textContent = `${file.size} B`;

    btn.append(nameSpan, sizeSpan);
    btn.addEventListener("click", () => {
      loadFileIntoEditor(file.path, true).catch((err) => {
        if (dom.runtimeFeedback) dom.runtimeFeedback.textContent = err.message;
      });
    });
    frag.appendChild(btn);
  }
  dom.fileList.replaceChildren(frag);
}

async function loadFileIntoEditor(relPath, markActive = true) {
  const res = await callWorker("read_file", { path: relPath });
  if (markActive) {
    state.activeFile = res.path;
    renderFileList();
  }
  if (dom.editorPathInput) dom.editorPathInput.value = res.path;
  if (dom.editorContent) dom.editorContent.value = res.content;
  setPill(dom.editorSizePill, `${res.size} bytes`, "neutral");
}

function renderAnalytics(result) {
  const { analytics, execMs, wireBytes } = result;
  setPill(dom.awkTimingPill, `awk: ${execMs} ms`, analytics.awkExitCode === 0 ? "ok" : "danger");

  if (dom.awkTotalNet) dom.awkTotalNet.textContent = formatUsd(analytics.totals.netRevenue);
  if (dom.awkTotalGross) dom.awkTotalGross.textContent = formatUsd(analytics.totals.grossRevenue);
  if (dom.awkTotalUnits) dom.awkTotalUnits.textContent = String(analytics.totals.units);
  if (dom.awkWireBytes) dom.awkWireBytes.textContent = `${wireBytes} B`;

  if (dom.analyticsBars) {
    const barFrag = document.createDocumentFragment();
    for (const row of analytics.rows) {
      const wrap = document.createElement("div");
      wrap.className = "bar-row";

      const reg = document.createElement("span");
      reg.className = "bar-region";
      reg.textContent = row.region;

      const prog = document.createElement("progress");
      prog.className = "bar-meter";
      prog.max = 100;
      prog.value = row.sharePct;
      prog.setAttribute("aria-label", `${row.region} revenue share ${row.sharePct}%`);

      const val = document.createElement("span");
      val.className = "bar-value";
      val.textContent = `${row.sharePct.toFixed(1)}% · ${formatUsd(row.netRevenue)}`;

      wrap.append(reg, prog, val);
      barFrag.appendChild(wrap);
    }
    dom.analyticsBars.replaceChildren(barFrag);
  }

  if (dom.analyticsTbody) {
    const tbodyFrag = document.createDocumentFragment();
    if (analytics.rows.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 7;
      td.textContent = "No matching rows returned by BusyBox awk.";
      tr.appendChild(td);
      tbodyFrag.appendChild(tr);
    } else {
      for (const row of analytics.rows) {
        const tr = document.createElement("tr");
        const cells = [
          row.region,
          String(row.lineItems),
          String(row.units),
          formatUsd(row.grossRevenue),
          formatUsd(row.netRevenue),
          formatUsd(row.avgNetUnitPrice),
          `${row.sharePct.toFixed(1)}%`,
        ];
        for (const text of cells) {
          const td = document.createElement("td");
          td.textContent = text;
          tr.appendChild(td);
        }
        tbodyFrag.appendChild(tr);
      }
    }
    dom.analyticsTbody.replaceChildren(tbodyFrag);
  }
}

function renderSearchResults(result) {
  setPill(
    dom.grepTimingPill,
    `${result.matchCount} hits · ${result.execMs} ms`,
    result.matchCount > 0 ? "ok" : "warn"
  );
  if (!dom.searchResults) return;
  const frag = document.createDocumentFragment();
  if (result.matches.length === 0) {
    const p = document.createElement("p");
    p.className = "panel-sub";
    p.textContent = `No matches for "${result.query}" under /work (grep exit ${result.exitCode}).`;
    frag.appendChild(p);
  } else {
    for (const hit of result.matches) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "search-hit-btn";
      const loc = document.createElement("span");
      loc.className = "search-hit-loc";
      loc.textContent = `${hit.file}:${hit.line}`;
      const txt = document.createElement("span");
      txt.className = "search-hit-text";
      txt.textContent = hit.text.trim();
      btn.append(loc, txt);
      btn.addEventListener("click", () => {
        loadFileIntoEditor(hit.file, true).catch(() => {});
      });
      frag.appendChild(btn);
    }
  }
  dom.searchResults.replaceChildren(frag);
}

/**
 * Safely renders parsed HTML from the guest loopback server into semantic DOM nodes
 * using explicit createElement/textContent nodes with zero raw HTML string injection.
 */
function renderSafeGuestHtmlPreview(container, rawHtml) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");
  const root = doc.body || doc.documentElement;
  const frag = document.createDocumentFragment();

  const walk = (node, target) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.textContent || "";
        if (text.trim()) {
          target.appendChild(document.createTextNode(text));
        }
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.tagName.toLowerCase();
      if (["script", "style", "iframe", "object", "embed", "link"].includes(tag)) {
        continue;
      }
      if (tag === "h1" || tag === "h2" || tag === "h3") {
        const h = document.createElement("h3");
        h.textContent = child.textContent || "";
        target.appendChild(h);
      } else if (tag === "p") {
        const p = document.createElement("p");
        walk(child, p);
        target.appendChild(p);
      } else if (tag === "ul" || tag === "ol") {
        const list = document.createElement(tag);
        walk(child, list);
        target.appendChild(list);
      } else if (tag === "li") {
        const li = document.createElement("li");
        walk(child, li);
        target.appendChild(li);
      } else if (tag === "code" || tag === "strong" || tag === "em") {
        const inline = document.createElement(tag);
        inline.textContent = child.textContent || "";
        target.appendChild(inline);
      } else {
        walk(child, target);
      }
    }
  };

  walk(root, frag);
  if (!frag.hasChildNodes()) {
    const pre = document.createElement("pre");
    pre.textContent = rawHtml;
    frag.appendChild(pre);
  }
  container.replaceChildren(frag);
}

function renderHttpPreview(result) {
  setPill(
    dom.httpdStatusPill,
    `HTTP ${result.status} · ${result.fetchMs} ms`,
    result.status >= 200 && result.status < 300 ? "ok" : "warn"
  );
  if (dom.httpdBackendLabel) {
    dom.httpdBackendLabel.textContent = result.serverBackend;
  }
  if (dom.httpdMeta) {
    const frag = document.createDocumentFragment();
    const badges = [
      `URL: ${result.url}`,
      `Bytes: ${result.bytes} B`,
      `Kernel: ${result.headers["x-guest-kernel"] || "Linux 7.x"}`,
      `External Sockets: ${result.externalSockets}`,
    ];
    for (const label of badges) {
      const span = document.createElement("span");
      span.className = "pill pill-neutral";
      span.textContent = label;
      frag.appendChild(span);
    }
    dom.httpdMeta.replaceChildren(frag);
  }

  if (dom.httpdRenderedPreview) {
    const contentType = result.headers["content-type"] || "";
    if (contentType.includes("html")) {
      renderSafeGuestHtmlPreview(dom.httpdRenderedPreview, result.body);
    } else {
      const pre = document.createElement("pre");
      pre.textContent = result.body;
      dom.httpdRenderedPreview.replaceChildren(pre);
    }
  }
  if (dom.httpdRawSource) {
    highlightElement(dom.httpdRawSource, result.body, "html");
  }
}

function renderComparator(report) {
  if (dom.comparatorTbody) {
    const rows = [
      [
        "Wire Payload Size",
        `${report.structured.wireBytes} bytes`,
        `${report.rawShell.wireBytes} bytes`,
        report.deltaBytes >= 0
          ? `Raw shell is +${report.deltaBytes} B larger`
          : `Structured JSON carries +${Math.abs(report.deltaBytes)} B typed schema metadata`,
      ],
      [
        "Real vm.exec() Time",
        `${report.structured.execMs} ms`,
        `${report.rawShell.execMs} ms`,
        `${report.deltaExecMs >= 0 ? "+" : ""}${report.deltaExecMs} ms delta`,
      ],
      [
        "Parse Stability",
        report.structured.parseStability,
        report.rawShell.parseStability,
        "Typed JSON eliminates column-width & banner regex parsing",
      ],
      [
        "Non-Data Noise Lines",
        String(report.structured.nonDataNoiseLines),
        String(report.rawShell.nonDataNoiseLines),
        "Header dividers & summary banners break naive line splitters",
      ],
      [
        "Parsed Region Rows",
        String(report.structured.rowCount),
        String(report.rawShell.rowCount),
        report.structured.schemaValid ? "Schema validated" : "Schema invalid",
      ],
    ];

    const frag = document.createDocumentFragment();
    for (const cells of rows) {
      const tr = document.createElement("tr");
      for (const text of cells) {
        const td = document.createElement("td");
        td.textContent = text;
        tr.appendChild(td);
      }
      frag.appendChild(tr);
    }
    dom.comparatorTbody.replaceChildren(frag);
  }

  if (dom.compareStructuredCode) {
    highlightElement(dom.compareStructuredCode, report.structured.payloadPreview, "json");
  }
  if (dom.compareRawCode) {
    highlightElement(dom.compareRawCode, report.rawShell.payloadPreview, "text");
  }
}

async function invokeWebMcpTool(toolName, rawArgs = {}) {
  const checked = validateToolArgs(toolName, rawArgs);
  if (!checked.ok) {
    return {
      ok: false,
      tool: toolName,
      error: checked.error,
      execMs: 0,
      wireBytes: utf8ByteLength(JSON.stringify({ ok: false, error: checked.error })),
    };
  }

  if (!state.booted) {
    await bootVm();
  }

  const args = checked.args;
  const t0 = performance.now();
  let data;

  if (toolName === "list_workspace_files") {
    data = await callWorker("list_files", args);
  } else if (toolName === "analyze_csv_with_awk") {
    const res = await callWorker("analyze_csv", args);
    renderAnalytics(res);
    data = res.analytics;
  } else if (toolName === "search_project") {
    const res = await callWorker("search_project", args);
    renderSearchResults(res);
    data = {
      query: res.query,
      caseSensitive: res.caseSensitive,
      matchCount: res.matchCount,
      matches: res.matches,
      execMs: res.execMs,
    };
  } else if (toolName === "preview_guest_http") {
    const res = await callWorker("preview_http", args);
    renderHttpPreview(res);
    data = {
      url: res.url,
      status: res.status,
      bytes: res.bytes,
      fetchMs: res.fetchMs,
      serverBackend: res.serverBackend,
      externalSockets: res.externalSockets,
      bodyExcerpt: res.body.slice(0, 320),
    };
  } else if (toolName === "checkpoint_and_restore") {
    const res = await callWorker("checkpoint_action", args);
    if (Array.isArray(res.files)) {
      state.files = res.files;
      renderFileList();
    }
    data = res;
  } else {
    throw new Error(`Unsupported WebMCP tool: ${toolName}`);
  }

  const elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
  const envelope = {
    ok: true,
    tool: toolName,
    arguments: args,
    elapsedMs,
    result: data,
  };
  return {
    ...envelope,
    wireBytes: utf8ByteLength(JSON.stringify(envelope)),
  };
}

function registerWebMcpTools() {
  let nativeRegistered = 0;
  const mc = navigator.modelContext;
  const hasNative = Boolean(mc && typeof mc.registerTool === "function");

  for (const spec of WEBMCP_TOOLS) {
    state.localTools.set(spec.name, spec);
    if (hasNative) {
      try {
        mc.registerTool({
          name: spec.name,
          description: spec.description,
          inputSchema: spec.inputSchema,
          execute: async (input) => {
            const out = await invokeWebMcpTool(spec.name, input);
            return out;
          },
        });
        nativeRegistered += 1;
      } catch {
        // Native WebMCP implementation rejected duplicate or experimental schema; local fallback remains active
      }
    }
  }

  state.nativeWebMcp = nativeRegistered > 0;
  if (state.nativeWebMcp) {
    setPill(dom.webmcpStatusPill, `WebMCP: Native (${nativeRegistered} tools)`, "ok");
    setPill(dom.webmcpRegPill, `navigator.modelContext (${nativeRegistered})`, "ok");
  } else {
    setPill(dom.webmcpStatusPill, "WebMCP: Local Registry (5 tools)", "neutral");
    setPill(dom.webmcpRegPill, "Local WebMCP Fallback (5 tools)", "neutral");
  }
}

function renderWebMcpToolButtons() {
  if (!dom.webmcpToolList) return;
  const frag = document.createDocumentFragment();
  for (const spec of WEBMCP_TOOLS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.role = "tab";
    btn.className = `tool-pill-btn${spec.name === state.selectedTool ? " is-selected" : ""}`;
    btn.setAttribute("aria-selected", String(spec.name === state.selectedTool));
    btn.textContent = spec.name;
    btn.addEventListener("click", () => selectWebMcpTool(spec.name));
    frag.appendChild(btn);
  }
  dom.webmcpToolList.replaceChildren(frag);
}

function selectWebMcpTool(toolName) {
  const spec = state.localTools.get(toolName) || WEBMCP_TOOLS[0];
  state.selectedTool = spec.name;
  renderWebMcpToolButtons();
  if (dom.webmcpToolDesc) {
    dom.webmcpToolDesc.textContent = spec.description;
  }
  if (dom.webmcpArgsInput) {
    dom.webmcpArgsInput.value = JSON.stringify(spec.sampleArgs, null, 2);
  }
}

async function bootVm() {
  if (state.booting) return;
  state.booting = true;
  setPill(dom.vmStatusPill, "Linux VM: Booting…", "warn");
  if (dom.bootVmBtn) dom.bootVmBtn.disabled = true;
  if (dom.runtimeFeedback) {
    dom.runtimeFeedback.textContent =
      "Fetching unkernel.wasm (12.2 MiB) and booting Linux 7.x in Dedicated Worker…";
  }

  try {
    const info = await callWorker("boot");
    state.booted = true;
    state.files = info.files;
    setPill(dom.vmStatusPill, "Linux 7.x: Running", "ok");
    if (dom.kpiKernel) {
      dom.kpiKernel.textContent = info.uname.split(" ").slice(0, 3).join(" ");
    }
    if (dom.kpiBootMs) dom.kpiBootMs.textContent = `${info.bootMs} ms`;
    if (dom.kpiNetwork) dom.kpiNetwork.textContent = "Disabled (0 external sockets)";
    if (dom.kpiMount) dom.kpiMount.textContent = `${info.mountPoint} (${info.files.length} files)`;
    if (dom.vmKernelSummary) {
      dom.vmKernelSummary.textContent = `Running ${info.uname} · ${info.memoryMiB} MiB RAM · JIT enabled · external net omitted`;
    }
    if (dom.runtimeFeedback) {
      dom.runtimeFeedback.textContent = `Linux VM booted in ${info.bootMs} ms. Populating custom Web UI cards via real BusyBox utilities…`;
    }

    renderFileList();
    renderFsChangeFeed();
    await loadFileIntoEditor(state.activeFile, true);

    const [awkRes, grepRes] = await Promise.all([
      callWorker("analyze_csv", { file: "sales-q4.csv", sortBy: "revenue" }),
      callWorker("search_project", { query: "EMEA", caseSensitive: false }),
    ]);
    renderAnalytics(awkRes);
    renderSearchResults(grepRes);

    if (dom.runtimeFeedback) {
      dom.runtimeFeedback.textContent = `Ready. Real BusyBox awk (${awkRes.execMs} ms) and grep (${grepRes.execMs} ms) executed locally inside Linux 7.x.`;
    }
  } catch (err) {
    state.booted = false;
    const msg = err instanceof Error ? err.message : String(err);
    setPill(dom.vmStatusPill, "Linux VM: Boot Failed", "danger");
    if (dom.runtimeFeedback) {
      dom.runtimeFeedback.textContent = msg;
    }
  } finally {
    state.booting = false;
    if (dom.bootVmBtn) dom.bootVmBtn.disabled = false;
  }
}

// --- Optional Live LLM Agent Runner ---

function getSelectedBackendId() {
  const checked = document.querySelector('input[name="llm-backend"]:checked');
  return checked ? checked.value : "port-authority";
}

function checkChromeBuiltInAi() {
  const lm = globalThis.LanguageModel;
  if (lm && typeof lm.create === "function") {
    setPill(dom.llmChromeStatus, "Available", "ok");
  } else {
    setPill(dom.llmChromeStatus, "Unavailable", "neutral");
  }
  if (isNestedIframe() && dom.paIframeNotice) {
    dom.paIframeNotice.hidden = false;
  }
}

async function connectPortAuthority() {
  if (isNestedIframe()) {
    if (dom.paIframeNotice) dom.paIframeNotice.hidden = false;
    setPill(dom.llmPaStatus, "Open full screen", "warn");
    if (dom.agentStatus) {
      dom.agentStatus.textContent =
        "Port Authority refuses nested iframes for origin security. Open this lab full screen, or select Chrome Built-in AI / Local Ollama.";
    }
    return;
  }

  try {
    setPill(dom.llmPaStatus, "Connecting…", "warn");
    const routerUrl = "https://llmchannel.dev/router.js";
    const mod = await import(routerUrl);
    if (!state.portAuthorityAi) {
      state.portAuthorityAi = await mod.connect();
    }
    await state.portAuthorityAi.choose();
    if (!state.portAuthorityAi.ready) {
      setPill(dom.llmPaStatus, "Cancelled", "warn");
      return;
    }
    const label = state.portAuthorityAi.model?.name || state.portAuthorityAi.model?.id || "Connected";
    setPill(dom.llmPaStatus, label, "ok");
    const radio = document.querySelector('input[name="llm-backend"][value="port-authority"]');
    if (radio) radio.checked = true;
    if (dom.agentStatus) {
      dom.agentStatus.textContent = `Connected to Port Authority (${label}).`;
    }
  } catch (err) {
    setPill(dom.llmPaStatus, "Error", "danger");
    if (dom.agentStatus) {
      dom.agentStatus.textContent = `Port Authority error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}

function parseOpenAiResponse(data) {
  const msg = data?.choices?.[0]?.message ?? {};
  const content = typeof msg.content === "string" ? msg.content : "";
  const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const toolCalls = rawCalls
    .filter((tc) => tc && tc.function && typeof tc.function.name === "string")
    .map((tc, idx) => ({
      id: typeof tc.id === "string" ? tc.id : `call_${idx + 1}`,
      name: tc.function.name,
      argumentsRaw:
        typeof tc.function.arguments === "string"
          ? tc.function.arguments
          : JSON.stringify(tc.function.arguments ?? {}),
    }));
  return { content, toolCalls };
}

function buildSelectedLlmBackend() {
  const id = getSelectedBackendId();
  if (id === "port-authority") {
    const ai = state.portAuthorityAi;
    if (!ai || !ai.ready) {
      throw new Error('Port Authority is not connected yet. Click "Connect Port Authority" first.');
    }
    return {
      label: `Port Authority (${ai.model?.name || ai.model?.id || "connected"})`,
      supportsNativeTools: true,
      async complete({ messages, tools }) {
        const req = { messages, temperature: 0, max_tokens: 700 };
        if (tools && tools.length > 0) {
          req.tools = tools;
          req.tool_choice = "auto";
        }
        const res = await ai.chat.completions.create(req);
        return parseOpenAiResponse(res);
      },
    };
  }

  if (id === "chrome-ai") {
    const lm = globalThis.LanguageModel;
    if (!lm || typeof lm.create !== "function") {
      throw new Error("Chrome Built-in LanguageModel is not available in this browser.");
    }
    return {
      label: "Chrome Built-in LanguageModel",
      supportsNativeTools: false,
      async complete({ messages }) {
        const system = messages.find((m) => m.role === "system")?.content || "";
        const transcript = messages
          .filter((m) => m.role !== "system")
          .map((m) => `${m.role.toUpperCase()}: ${m.content || ""}`)
          .join("\n\n");
        const session = await lm.create(
          system ? { initialPrompts: [{ role: "system", content: system }] } : {}
        );
        try {
          const text = await session.prompt(transcript);
          return { content: String(text ?? ""), toolCalls: [] };
        } finally {
          if (typeof session.destroy === "function") session.destroy();
        }
      },
    };
  }

  const model = (dom.ollamaModelInput?.value || "qwen2.5:7b").trim();
  if (!model) throw new Error("Enter an Ollama model name.");
  return {
    label: `Ollama (${model})`,
    supportsNativeTools: true,
    async complete({ messages, tools }) {
      const payload = { model, messages, temperature: 0, stream: false };
      if (tools && tools.length > 0) {
        payload.tools = tools;
        payload.tool_choice = "auto";
      }
      const res = await fetch("http://localhost:11434/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${text.slice(0, 200)}`);
      return parseOpenAiResponse(JSON.parse(text));
    },
  };
}

function appendTraceEntry(title, detail) {
  if (!dom.agentTraceList) return;
  const li = document.createElement("li");
  const head = document.createElement("div");
  head.className = "trace-head";
  head.textContent = title;
  const body = document.createElement("div");
  body.className = "trace-body";
  body.textContent = detail;
  li.append(head, body);
  dom.agentTraceList.appendChild(li);
}

async function runScriptedWalkthrough() {
  if (!state.booted) await bootVm();
  if (dom.agentTraceList) dom.agentTraceList.replaceChildren();
  if (dom.agentStatus) {
    dom.agentStatus.textContent = "Running deterministic 4-tool WebMCP walkthrough against Linux 7.x…";
  }

  const steps = [
    { tool: "list_workspace_files", args: {} },
    { tool: "analyze_csv_with_awk", args: { file: "sales-q4.csv", sortBy: "revenue" } },
    { tool: "search_project", args: { query: "vsock", caseSensitive: false } },
    { tool: "preview_guest_http", args: { path: "/" } },
  ];

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const res = await invokeWebMcpTool(step.tool, step.args);
    appendTraceEntry(
      `Step ${i + 1}: ${step.tool} (${res.elapsedMs} ms · ${res.wireBytes} B)`,
      JSON.stringify(res.result, null, 2).slice(0, 380)
    );
    if (i === steps.length - 1 && dom.webmcpResultCode) {
      highlightElement(dom.webmcpResultCode, JSON.stringify(res, null, 2), "json");
    }
  }

  if (dom.agentStatus) {
    dom.agentStatus.textContent =
      "Completed 4-tool WebMCP walkthrough against the live browser Linux 7.x VM.";
  }
}

async function runLiveLlmAgent(promptText) {
  if (!state.booted) await bootVm();
  const backend = buildSelectedLlmBackend();
  const openAiTools = webmcpToolsToOpenAiTools();

  if (dom.agentTraceList) dom.agentTraceList.replaceChildren();
  if (dom.agentStatus) {
    dom.agentStatus.textContent = `Running live WebMCP tool loop via ${backend.label}…`;
  }

  const systemPrompt = backend.supportsNativeTools
    ? "You operate a browser-hosted Linux 7.x workspace strictly through the provided WebMCP tools. Call tools to inspect /work files, run BusyBox awk or grep, preview localhost:8080, or checkpoint/restore state. Keep the final answer factual and concise."
    : [
        "You operate a browser-hosted Linux 7.x workspace through these JSON tools:",
        JSON.stringify(WEBMCP_TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))),
        'Respond ONLY with either {"action":"tool","tool":"<name>","arguments":{...}} or {"action":"final","answer":"..."}.',
      ].join("\n");

  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: promptText },
  ];

  for (let turn = 1; turn <= 5; turn += 1) {
    const completion = await backend.complete({
      messages,
      tools: backend.supportsNativeTools ? openAiTools : undefined,
    });

    if (completion.toolCalls.length > 0) {
      messages.push({
        role: "assistant",
        content: completion.content || null,
        tool_calls: completion.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: tc.argumentsRaw },
        })),
      });

      for (const tc of completion.toolCalls) {
        let parsedArgs = {};
        try {
          parsedArgs = JSON.parse(tc.argumentsRaw || "{}");
        } catch {
          parsedArgs = {};
        }
        const toolResult = await invokeWebMcpTool(tc.name, parsedArgs);
        appendTraceEntry(
          `Turn ${turn} -> ${tc.name} (${toolResult.elapsedMs} ms · ${toolResult.wireBytes} B)`,
          JSON.stringify(toolResult.result ?? toolResult.error, null, 2).slice(0, 380)
        );
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(toolResult),
        });
      }
      continue;
    }

    if (!backend.supportsNativeTools) {
      const action = parseAgentJsonAction(completion.content);
      if (action.kind === "tool") {
        const toolResult = await invokeWebMcpTool(action.tool, action.arguments);
        appendTraceEntry(
          `Turn ${turn} -> ${action.tool} (${toolResult.elapsedMs} ms · ${toolResult.wireBytes} B)`,
          JSON.stringify(toolResult.result ?? toolResult.error, null, 2).slice(0, 380)
        );
        messages.push({ role: "assistant", content: completion.content });
        messages.push({
          role: "user",
          content: `TOOL_RESULT(${action.tool}): ${JSON.stringify(toolResult)}`,
        });
        continue;
      }
      appendTraceEntry(`Final Answer (${backend.label})`, action.answer);
      if (dom.agentStatus) dom.agentStatus.textContent = `Completed in ${turn} turn(s).`;
      return;
    }

    appendTraceEntry(`Final Answer (${backend.label})`, completion.content || "(empty response)");
    if (dom.agentStatus) dom.agentStatus.textContent = `Completed in ${turn} turn(s).`;
    return;
  }

  if (dom.agentStatus) dom.agentStatus.textContent = "Reached 5-turn agent limit.";
}

function wireEvents() {
  dom.bootVmBtn?.addEventListener("click", () => {
    bootVm();
  });

  dom.runWalkthroughBtn?.addEventListener("click", () => {
    runScriptedWalkthrough().catch((err) => {
      if (dom.agentStatus) dom.agentStatus.textContent = err.message;
    });
  });

  dom.tryStep1Btn?.addEventListener("click", async () => {
    try {
      const out = await invokeWebMcpTool("analyze_csv_with_awk", {
        file: "sales-q4.csv",
        sortBy: "revenue",
      });
      if (dom.tryFeedback) {
        dom.tryFeedback.textContent = `Executed real BusyBox awk in ${out.elapsedMs} ms (${out.wireBytes} B typed JSON).`;
      }
    } catch (err) {
      if (dom.tryFeedback) dom.tryFeedback.textContent = err.message;
    }
  });

  dom.tryStep2Btn?.addEventListener("click", async () => {
    try {
      const out = await invokeWebMcpTool("preview_guest_http", { path: "/" });
      if (dom.tryFeedback) {
        dom.tryFeedback.textContent = `Fetched ${out.result.url} (HTTP ${out.result.status}, ${out.result.bytes} B) over vsock with 0 external sockets.`;
      }
    } catch (err) {
      if (dom.tryFeedback) dom.tryFeedback.textContent = err.message;
    }
  });

  dom.tryStep3Btn?.addEventListener("click", async () => {
    try {
      if (dom.tryFeedback) dom.tryFeedback.textContent = "Capturing kernel snapshot…";
      const cp = await invokeWebMcpTool("checkpoint_and_restore", {
        action: "checkpoint",
        label: "q4-baseline",
      });
      const mut = await invokeWebMcpTool("checkpoint_and_restore", { action: "mutate" });
      const res = await invokeWebMcpTool("checkpoint_and_restore", { action: "restore" });
      if (dom.webmcpResultCode) {
        highlightElement(
          dom.webmcpResultCode,
          JSON.stringify({ checkpoint: cp.result, mutate: mut.result, restore: res.result }, null, 2),
          "json"
        );
      }
      if (dom.tryFeedback) {
        dom.tryFeedback.textContent = `Snapshot (${cp.result.snapshotMs} ms) -> guest mutated -> restored in ${res.result.restoreMs} ms (kernel /tmp rollback verified: ${res.result.kernelMemoryRolledBack}).`;
      }
    } catch (err) {
      if (dom.tryFeedback) dom.tryFeedback.textContent = err.message;
    }
  });

  dom.fileEditorForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      if (!state.booted) await bootVm();
      const rel = dom.editorPathInput.value.trim();
      const content = dom.editorContent.value;
      const saved = await callWorker("write_file", { path: rel, content });
      state.activeFile = saved.path;
      setPill(dom.editorSizePill, `${saved.size} bytes`, "ok");
      if (dom.runtimeFeedback) {
        dom.runtimeFeedback.textContent = `Saved /work/${saved.path} (${saved.size} B). Guest wc -c verified: ${saved.guestWcOutput}`;
      }
      if (saved.path.endsWith(".csv")) {
        const awkRes = await callWorker("analyze_csv", {
          file: saved.path,
          region: dom.analyticsRegion?.value || "",
          sortBy: dom.analyticsSort?.value || "revenue",
        });
        renderAnalytics(awkRes);
      } else if (saved.path.startsWith("site/")) {
        const httpRes = await callWorker("preview_http", { path: "/" });
        renderHttpPreview(httpRes);
      }
    } catch (err) {
      if (dom.runtimeFeedback) dom.runtimeFeedback.textContent = err.message;
    }
  });

  dom.resetWorkspaceBtn?.addEventListener("click", async () => {
    try {
      if (!state.booted) await bootVm();
      await callWorker("reset_workspace");
      await loadFileIntoEditor("sales-q4.csv", true);
      const awkRes = await callWorker("analyze_csv", { file: "sales-q4.csv", sortBy: "revenue" });
      renderAnalytics(awkRes);
      if (dom.runtimeFeedback) dom.runtimeFeedback.textContent = "Workspace /work reset to seed files.";
    } catch (err) {
      if (dom.runtimeFeedback) dom.runtimeFeedback.textContent = err.message;
    }
  });

  dom.analyticsForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      if (!state.booted) await bootVm();
      const res = await callWorker("analyze_csv", {
        file: "sales-q4.csv",
        region: dom.analyticsRegion?.value || "",
        sortBy: dom.analyticsSort?.value || "revenue",
      });
      renderAnalytics(res);
    } catch (err) {
      setPill(dom.awkTimingPill, err.message, "danger");
    }
  });

  dom.searchForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      if (!state.booted) await bootVm();
      const res = await callWorker("search_project", {
        query: dom.searchQuery?.value || "",
        caseSensitive: Boolean(dom.searchCase?.checked),
      });
      renderSearchResults(res);
    } catch (err) {
      setPill(dom.grepTimingPill, err.message, "danger");
    }
  });

  for (const chip of document.querySelectorAll("[data-search-preset]")) {
    chip.addEventListener("click", () => {
      if (dom.searchQuery) dom.searchQuery.value = chip.getAttribute("data-search-preset") || "";
      dom.searchForm?.requestSubmit();
    });
  }

  dom.httpdForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      if (!state.booted) await bootVm();
      const res = await callWorker("preview_http", {
        path: dom.httpdPath?.value || "/",
      });
      renderHttpPreview(res);
    } catch (err) {
      setPill(dom.httpdStatusPill, err.message, "danger");
    }
  });

  dom.runComparatorBtn?.addEventListener("click", async () => {
    try {
      if (!state.booted) await bootVm();
      if (dom.runComparatorBtn) dom.runComparatorBtn.disabled = true;
      const report = await callWorker("compare_structured_vs_raw", {
        file: "sales-q4.csv",
        region: dom.analyticsRegion?.value || "",
      });
      renderComparator(report);
    } catch (err) {
      if (dom.runtimeFeedback) dom.runtimeFeedback.textContent = err.message;
    } finally {
      if (dom.runComparatorBtn) dom.runComparatorBtn.disabled = false;
    }
  });

  dom.webmcpInvokeForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const parsed = JSON.parse(dom.webmcpArgsInput?.value || "{}");
      if (dom.webmcpExecMeta) dom.webmcpExecMeta.textContent = "Executing…";
      const out = await invokeWebMcpTool(state.selectedTool, parsed);
      if (dom.webmcpExecMeta) {
        dom.webmcpExecMeta.textContent = `${out.elapsedMs} ms · ${out.wireBytes} B`;
      }
      if (dom.webmcpResultCode) {
        highlightElement(dom.webmcpResultCode, JSON.stringify(out, null, 2), "json");
      }
    } catch (err) {
      const errObj = { ok: false, error: err instanceof Error ? err.message : String(err) };
      if (dom.webmcpExecMeta) dom.webmcpExecMeta.textContent = "Error";
      if (dom.webmcpResultCode) {
        highlightElement(dom.webmcpResultCode, JSON.stringify(errObj, null, 2), "json");
      }
    }
  });

  dom.webmcpCheckpointBtn?.addEventListener("click", async () => {
    selectWebMcpTool("checkpoint_and_restore");
    if (dom.webmcpArgsInput) {
      dom.webmcpArgsInput.value = JSON.stringify({ action: "checkpoint", label: "manual-cp" }, null, 2);
    }
    dom.webmcpInvokeForm?.requestSubmit();
  });

  dom.webmcpMutateBtn?.addEventListener("click", async () => {
    selectWebMcpTool("checkpoint_and_restore");
    if (dom.webmcpArgsInput) {
      dom.webmcpArgsInput.value = JSON.stringify({ action: "mutate" }, null, 2);
    }
    dom.webmcpInvokeForm?.requestSubmit();
  });

  dom.webmcpRestoreBtn?.addEventListener("click", async () => {
    selectWebMcpTool("checkpoint_and_restore");
    if (dom.webmcpArgsInput) {
      dom.webmcpArgsInput.value = JSON.stringify({ action: "restore" }, null, 2);
    }
    dom.webmcpInvokeForm?.requestSubmit();
  });

  dom.connectPaBtn?.addEventListener("click", () => {
    connectPortAuthority();
  });

  dom.runScriptedAgentBtn?.addEventListener("click", () => {
    runScriptedWalkthrough().catch((err) => {
      if (dom.agentStatus) dom.agentStatus.textContent = err.message;
    });
  });

  dom.agentPromptForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      if (dom.runLlmAgentBtn) dom.runLlmAgentBtn.disabled = true;
      await runLiveLlmAgent(dom.agentPromptInput?.value || "");
    } catch (err) {
      if (dom.agentStatus) {
        dom.agentStatus.textContent = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (dom.runLlmAgentBtn) dom.runLlmAgentBtn.disabled = false;
    }
  });

  const runConsolePeek = async () => {
    try {
      if (!state.booted) await bootVm();
      const res = await callWorker("console_peek");
      const combined = [
        res.commandOutput.trim(),
        "",
        "--- Kernel Boot Console Tail ---",
        res.bootConsoleTail.trim(),
      ].join("\n");
      if (dom.consolePeekOutput) {
        highlightElement(dom.consolePeekOutput, combined, "text");
      }
    } catch (err) {
      if (dom.consolePeekOutput) {
        dom.consolePeekOutput.textContent = err instanceof Error ? err.message : String(err);
      }
    }
  };

  dom.refreshConsolePeekBtn?.addEventListener("click", runConsolePeek);
  dom.consolePeekDetails?.addEventListener("toggle", () => {
    if (dom.consolePeekDetails.open && state.booted) {
      runConsolePeek();
    }
  });
}

function highlightStaticBlueprints() {
  for (const codeEl of document.querySelectorAll(".blueprint-code code")) {
    const lang = codeEl.getAttribute("data-lang") || "js";
    highlightElement(codeEl, codeEl.textContent || "", lang);
  }
}

function init() {
  highlightStaticBlueprints();
  registerWebMcpTools();
  selectWebMcpTool(WEBMCP_TOOLS[1].name);
  checkChromeBuiltInAi();
  wireEvents();
  bootVm();
}

init();
