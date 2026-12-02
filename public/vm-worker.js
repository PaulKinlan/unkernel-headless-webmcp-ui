import {
  checkSupport,
  createKernel,
  MemoryFs,
} from "/vendor/unkernel/0.3.0-261202-b033dc7/web.mjs";
import {
  DEFAULT_WORKSPACE_FILES,
  WORKSPACE_MOUNT,
  buildCsvAwkProgram,
  buildMemoryFsTree,
  buildRawShellAwkProgram,
  normalizeWorkspacePath,
  parseAwkAnalyticsOutput,
  parseGrepOutput,
  buildComparatorReport,
  utf8ByteLength,
} from "/lib/workspace-model.js";

const TEXT_DECODER = new TextDecoder();
const MAX_CONSOLE_CHARS = 24000;

let vm = null;
let mem = null;
let unsubscribeFs = null;
let unsubscribeConsole = null;
let consoleBuffer = "";
let kernelUname = "";
let httpdStarted = false;
let httpdBackend = "unstarted";
let savedCheckpoint = null;
let fsEventSeq = 0;

function appendConsole(text) {
  consoleBuffer += text;
  if (consoleBuffer.length > MAX_CONSOLE_CHARS) {
    consoleBuffer = consoleBuffer.slice(consoleBuffer.length - MAX_CONSOLE_CHARS);
  }
}

function walkMemoryFs(fsObj, dirPath = "/") {
  const results = [];
  const entries = fsObj.readdir(dirPath);
  for (const entry of entries) {
    const name = entry.name;
    if (!name || name === "." || name === "..") continue;
    const full = dirPath === "/" ? `/${name}` : `${dirPath}/${name}`;
    const rel = full.replace(/^\/+/, "");
    const attr = fsObj.stat(full);
    if (attr && attr.type === "dir") {
      results.push(...walkMemoryFs(fsObj, full));
    } else if (attr) {
      const bytes = fsObj.readFile(full);
      results.push({
        path: rel,
        size: bytes.byteLength,
        ext: rel.includes(".") ? rel.slice(rel.lastIndexOf(".") + 1) : "txt",
      });
    }
  }
  results.sort((a, b) => a.path.localeCompare(b.path));
  return results;
}

function snapshotWorkspaceFiles(fsObj) {
  const flat = {};
  for (const entry of walkMemoryFs(fsObj)) {
    flat[entry.path] = fsObj.readText(`/${entry.path}`);
  }
  return flat;
}

function attachMemoryFsWatcher(fsObj) {
  if (unsubscribeFs) {
    unsubscribeFs();
    unsubscribeFs = null;
  }
  unsubscribeFs = fsObj.onChange((change) => {
    fsEventSeq += 1;
    const relPath = String(change.path || "").replace(/^\/+/, "");
    self.postMessage({
      event: "fs_change",
      payload: {
        seq: fsEventSeq,
        source: "guest-9p",
        type: change.type,
        path: relPath,
        to: change.to ? String(change.to).replace(/^\/+/, "") : undefined,
        timestamp: new Date().toISOString(),
        files: walkMemoryFs(fsObj),
      },
    });
  });
}

function attachConsoleWatcher(kernelInstance) {
  if (unsubscribeConsole) {
    unsubscribeConsole();
    unsubscribeConsole = null;
  }
  unsubscribeConsole = kernelInstance.onOutput((bytes) => {
    const chunk = TEXT_DECODER.decode(bytes, { stream: true });
    if (chunk) {
      appendConsole(chunk);
    }
  });
}

function requireBootedVm() {
  if (!vm || !mem) {
    throw new Error("Linux VM is not booted yet. Click Boot Linux 7.x VM first.");
  }
}

const GUEST_HTTPD_SCRIPT = `#!/bin/sh
read -r method req_path proto
req_path="\${req_path%%\\?*}"
[ -z "$req_path" ] && req_path="/"
[ "$req_path" = "/" ] && req_path="/index.html"
while IFS= read -r hdr; do
  hdr="\${hdr%$(printf '\\r')}"
  [ -z "$hdr" ] && break
done
case "$req_path" in
  *..*|*[[:space:]]*)
    body="400 Bad Request"
    printf "HTTP/1.1 400 Bad Request\\r\\nContent-Type: text/plain; charset=utf-8\\r\\nContent-Length: %s\\r\\nConnection: close\\r\\n\\r\\n%s" "\${#body}" "$body"
    exit 0
    ;;
esac
target="/work/site$req_path"
if [ -f "$target" ]; then
  size=$(wc -c < "$target" | tr -d " ")
  ctype="text/plain; charset=utf-8"
  case "$target" in
    *.html|*.htm) ctype="text/html; charset=utf-8" ;;
    *.json) ctype="application/json; charset=utf-8" ;;
    *.css) ctype="text/css; charset=utf-8" ;;
    *.csv) ctype="text/csv; charset=utf-8" ;;
    *.md) ctype="text/markdown; charset=utf-8" ;;
  esac
  printf "HTTP/1.1 200 OK\\r\\nContent-Type: %s\\r\\nContent-Length: %s\\r\\nConnection: close\\r\\nX-Guest-Kernel: %s\\r\\nX-Guest-Server: busybox-nc-loopback\\r\\n\\r\\n" "$ctype" "$size" "$(uname -r)"
  cat "$target"
else
  body="404 Not Found: $req_path"
  printf "HTTP/1.1 404 Not Found\\r\\nContent-Type: text/plain; charset=utf-8\\r\\nContent-Length: %s\\r\\nConnection: close\\r\\nX-Guest-Kernel: %s\\r\\n\\r\\n%s" "\${#body}" "$(uname -r)" "$body"
fi
`;

async function ensureGuestHttpServer() {
  requireBootedVm();
  // Check if port 8080 is already listening inside the guest
  const checkListen = await vm.exec("sh", [
    "-c",
    "netstat -tln 2>/dev/null | grep -q ':8080 ' && echo up || echo down",
  ]);
  if (checkListen.stdout.trim() === "up") {
    httpdStarted = true;
    return { alreadyRunning: true, backend: httpdBackend };
  }

  // Prefer native BusyBox httpd if compiled in, else BusyBox nc -lk loopback handler
  const hasHttpd = await vm.exec("sh", [
    "-c",
    "command -v httpd >/dev/null 2>&1 && echo yes || echo no",
  ]);

  if (hasHttpd.stdout.trim() === "yes") {
    await vm.exec("sh", ["-c", "httpd -p 127.0.0.1:8080 -h /work/site"]);
    httpdBackend = "busybox httpd -p 8080 -h /work/site";
  } else {
    const b64 = btoa(GUEST_HTTPD_SCRIPT);
    await vm.exec("sh", [
      "-c",
      `printf '%s' '${b64}' | base64 -d > /tmp/guest-httpd.sh && chmod +x /tmp/guest-httpd.sh && nohup nc -lk -p 8080 -e /bin/sh /tmp/guest-httpd.sh >/tmp/httpd.log 2>&1 &`,
    ]);
    httpdBackend = "busybox nc -lk -p 8080 -e /bin/sh /tmp/guest-httpd.sh (serves /work/site)";
  }

  for (let attempt = 0; attempt < 15; attempt += 1) {
    const probe = await vm.exec("sh", [
      "-c",
      "netstat -tln 2>/dev/null | grep -q ':8080 ' && echo up || echo down",
    ]);
    if (probe.stdout.trim() === "up") {
      httpdStarted = true;
      return { alreadyRunning: false, backend: httpdBackend };
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  httpdStarted = true;
  return { alreadyRunning: false, backend: httpdBackend };
}

async function handleBoot() {
  const support = await checkSupport();
  if (!support.ok) {
    throw new Error(
      `Browser lacks required Unkernel features (${support.problems.join(", ") || "JSPI unavailable"}). Use Chrome/Edge 137+ or a browser with WebAssembly JSPI enabled.`
    );
  }

  if (vm) {
    try {
      await vm.stop();
    } catch {
      // Ignore stop errors on reboot
    }
    vm = null;
  }

  consoleBuffer = "";
  httpdStarted = false;
  httpdBackend = "unstarted";
  savedCheckpoint = null;

  mem = new MemoryFs(buildMemoryFsTree({ ...DEFAULT_WORKSPACE_FILES }));
  attachMemoryFsWatcher(mem);

  const t0 = performance.now();
  vm = await createKernel({
    memoryMiB: 112,
    jit: true,
    mounts: { [WORKSPACE_MOUNT]: mem },
  });
  attachConsoleWatcher(vm);
  const bootMs = Math.round((performance.now() - t0) * 10) / 10;

  const unameRes = await vm.exec("uname", ["-a"]);
  kernelUname = unameRes.stdout.trim();

  await vm.exec("sh", ["-c", "echo 'initial-boot' > /tmp/checkpoint-state.txt"]);

  return {
    booted: true,
    bootMs,
    memoryMiB: 112,
    jit: true,
    externalNet: false,
    mountPoint: WORKSPACE_MOUNT,
    uname: kernelUname,
    support,
    files: walkMemoryFs(mem),
    consolePreview: consoleBuffer.slice(-3000),
  };
}

async function handleListFiles(params = {}) {
  requireBootedVm();
  const prefix = typeof params.prefix === "string" ? params.prefix.trim().replace(/^\/+/, "") : "";
  const all = walkMemoryFs(mem);
  const files = prefix ? all.filter((item) => item.path.startsWith(prefix)) : all;
  return {
    mountPoint: WORKSPACE_MOUNT,
    totalCount: files.length,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    files,
  };
}

async function handleReadFile(params = {}) {
  requireBootedVm();
  const rel = normalizeWorkspacePath(params.path);
  const full = `/${rel}`;
  if (!mem.exists(full)) {
    throw new Error(`File not found in /work: ${rel}`);
  }
  const content = mem.readText(full);
  return {
    path: rel,
    size: utf8ByteLength(content),
    content,
  };
}

async function handleWriteFile(params = {}) {
  requireBootedVm();
  const rel = normalizeWorkspacePath(params.path);
  const content = String(params.content ?? "");
  const full = `/${rel}`;
  mem.writeFile(full, content);

  // Verify guest 9p sees the exact updated byte length immediately
  const statRes = await vm.exec("wc", ["-c", `${WORKSPACE_MOUNT}/${rel}`]);
  fsEventSeq += 1;
  const files = walkMemoryFs(mem);
  self.postMessage({
    event: "fs_change",
    payload: {
      seq: fsEventSeq,
      source: "host-ui",
      type: "write",
      path: rel,
      timestamp: new Date().toISOString(),
      files,
    },
  });

  return {
    path: rel,
    size: utf8ByteLength(content),
    guestWcOutput: statRes.stdout.trim(),
    files,
  };
}

async function handleDeleteFile(params = {}) {
  requireBootedVm();
  const rel = normalizeWorkspacePath(params.path);
  const full = `/${rel}`;
  if (!mem.exists(full)) {
    throw new Error(`File not found in /work: ${rel}`);
  }
  mem.rm(full);
  fsEventSeq += 1;
  const files = walkMemoryFs(mem);
  self.postMessage({
    event: "fs_change",
    payload: {
      seq: fsEventSeq,
      source: "host-ui",
      type: "remove",
      path: rel,
      timestamp: new Date().toISOString(),
      files,
    },
  });
  return { deleted: rel, files };
}

async function handleResetWorkspace() {
  requireBootedVm();
  for (const entry of walkMemoryFs(mem)) {
    mem.rm(`/${entry.path}`, { force: true });
  }
  for (const [rel, content] of Object.entries(DEFAULT_WORKSPACE_FILES)) {
    mem.writeFile(`/${rel}`, content);
  }
  const files = walkMemoryFs(mem);
  fsEventSeq += 1;
  self.postMessage({
    event: "fs_change",
    payload: {
      seq: fsEventSeq,
      source: "host-ui",
      type: "reset",
      path: "(workspace reset)",
      timestamp: new Date().toISOString(),
      files,
    },
  });
  return { reset: true, files };
}

async function handleAnalyzeCsv(params = {}) {
  requireBootedVm();
  const rel = normalizeWorkspacePath(params.file || "sales-q4.csv");
  const region = typeof params.region === "string" ? params.region.trim() : "";
  const sortBy =
    params.sortBy === "units" || params.sortBy === "region" ? params.sortBy : "revenue";

  const program = buildCsvAwkProgram({ region: region || undefined });
  const guestPath = `${WORKSPACE_MOUNT}/${rel}`;
  const t0 = performance.now();
  const res = await vm.exec("awk", ["-F,", program, guestPath]);
  const execMs = Math.round((performance.now() - t0) * 10) / 10;

  const analytics = parseAwkAnalyticsOutput(res.stdout, res.stderr, res.exitCode ?? 1, {
    file: rel,
    region: region || null,
    sortBy,
  });

  return {
    analytics,
    execMs,
    command: `awk -F, '<region-net-revenue-program>' ${guestPath}`,
    rawStdout: res.stdout,
    wireBytes: utf8ByteLength(JSON.stringify(analytics)),
  };
}

async function handleSearchProject(params = {}) {
  requireBootedVm();
  const query = String(params.query ?? "").trim();
  if (!query) {
    throw new Error("Search query must not be empty");
  }
  const caseSensitive = params.caseSensitive === true;
  const flags = caseSensitive ? ["-rnF"] : ["-rniF"];
  const t0 = performance.now();
  const res = await vm.exec("grep", [...flags, "--", query, WORKSPACE_MOUNT]);
  const execMs = Math.round((performance.now() - t0) * 10) / 10;
  const matches = parseGrepOutput(res.stdout);

  return {
    query,
    caseSensitive,
    matchCount: matches.length,
    matches,
    execMs,
    exitCode: res.exitCode ?? 1,
    command: `grep ${flags[0]} -- ${JSON.stringify(query)} ${WORKSPACE_MOUNT}`,
    rawStdout: res.stdout,
  };
}

async function handlePreviewHttp(params = {}) {
  requireBootedVm();
  let reqPath = typeof params.path === "string" && params.path.trim() ? params.path.trim() : "/";
  if (!reqPath.startsWith("/")) reqPath = `/${reqPath}`;

  const serverInfo = await ensureGuestHttpServer();
  const targetUrl = `http://localhost:8080${reqPath}`;

  const t0 = performance.now();
  const response = await vm.fetch(targetUrl);
  const body = await response.text();
  const fetchMs = Math.round((performance.now() - t0) * 10) / 10;

  const headers = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });

  return {
    url: targetUrl,
    path: reqPath,
    status: response.status,
    statusText: response.statusText,
    headers,
    body,
    bytes: utf8ByteLength(body),
    fetchMs,
    serverBackend: serverInfo.backend,
    externalSockets: 0,
  };
}

async function handleCheckpointAction(params = {}) {
  requireBootedVm();
  const action = String(params.action || "checkpoint");

  if (action === "checkpoint") {
    const label = String(params.label || "baseline-q4")
      .replace(/[^a-zA-Z0-9._-]/g, "-")
      .slice(0, 40);
    const markerValue = `checkpoint:${label}@${new Date().toISOString()}`;
    await vm.exec("sh", ["-c", `printf '%s\\n' '${markerValue}' > /tmp/checkpoint-state.txt`]);

    const t0 = performance.now();
    const snap = await vm.snapshot();
    const snapshotMs = Math.round((performance.now() - t0) * 10) / 10;
    const filesSnapshot = snapshotWorkspaceFiles(mem);

    savedCheckpoint = {
      label,
      markerValue,
      snapshot: snap,
      files: filesSnapshot,
      capturedAt: new Date().toISOString(),
      memoryBytes: snap.memory?.byteLength ?? 0,
    };

    return {
      action: "checkpoint",
      label,
      guestTmpMarker: markerValue,
      snapshotMs,
      memoryBytes: savedCheckpoint.memoryBytes,
      fileCount: Object.keys(filesSnapshot).length,
      capturedAt: savedCheckpoint.capturedAt,
    };
  }

  if (action === "mutate") {
    const mutatedMarker = `mutated-in-guest@${new Date().toISOString()}`;
    const t0 = performance.now();
    await vm.exec("sh", [
      "-c",
      `printf '%s\\n' '${mutatedMarker}' > /tmp/checkpoint-state.txt && printf '\\n- [guest mutation %s] Temporary edit written from inside Linux.\\n' '${new Date().toISOString().slice(11, 19)}' >> /work/notes.md`,
    ]);
    const execMs = Math.round((performance.now() - t0) * 10) / 10;
    const readBack = await vm.exec("cat", ["/tmp/checkpoint-state.txt"]);
    return {
      action: "mutate",
      execMs,
      guestTmpMarker: readBack.stdout.trim(),
      mutatedWorkspaceFile: "notes.md",
      files: walkMemoryFs(mem),
    };
  }

  if (action === "restore") {
    if (!savedCheckpoint) {
      throw new Error("No checkpoint captured yet. Run checkpoint first.");
    }
    const checkpointToRestore = savedCheckpoint;
    const t0 = performance.now();
    await vm.stop();

    mem = new MemoryFs(buildMemoryFsTree({ ...checkpointToRestore.files }));
    attachMemoryFsWatcher(mem);

    vm = await createKernel({
      restore: checkpointToRestore.snapshot,
      mounts: { [WORKSPACE_MOUNT]: mem },
    });
    attachConsoleWatcher(vm);
    const restoreMs = Math.round((performance.now() - t0) * 10) / 10;

    const readBack = await vm.exec("cat", ["/tmp/checkpoint-state.txt"]);
    const files = walkMemoryFs(mem);
    fsEventSeq += 1;
    self.postMessage({
      event: "fs_change",
      payload: {
        seq: fsEventSeq,
        source: "checkpoint-restore",
        type: "restore",
        path: "(restored checkpoint)",
        timestamp: new Date().toISOString(),
        files,
      },
    });

    return {
      action: "restore",
      label: checkpointToRestore.label,
      restoreMs,
      guestTmpMarker: readBack.stdout.trim(),
      expectedMarker: checkpointToRestore.markerValue,
      kernelMemoryRolledBack: readBack.stdout.trim() === checkpointToRestore.markerValue,
      fileCount: files.length,
      files,
    };
  }

  throw new Error(`Unsupported checkpoint action: ${action}`);
}

async function handleCompareStructuredVsRaw(params = {}) {
  requireBootedVm();
  const rel = normalizeWorkspacePath(params.file || "sales-q4.csv");
  const region = typeof params.region === "string" ? params.region.trim() : "";
  const guestPath = `${WORKSPACE_MOUNT}/${rel}`;

  // Lane 1: Structured WebMCP awk -> strict typed JSON
  const structuredProg = buildCsvAwkProgram({ region: region || undefined });
  const t1 = performance.now();
  const structuredExec = await vm.exec("awk", ["-F,", structuredProg, guestPath]);
  const structuredExecMs = performance.now() - t1;
  const structuredJson = parseAwkAnalyticsOutput(
    structuredExec.stdout,
    structuredExec.stderr,
    structuredExec.exitCode ?? 1,
    { file: rel, region: region || null, sortBy: "revenue" }
  );

  // Lane 2: Raw Shell stdout human-formatted table
  const rawProg = buildRawShellAwkProgram({ region: region || undefined });
  const t2 = performance.now();
  const rawExec = await vm.exec("awk", ["-F,", rawProg, guestPath]);
  const rawExecMs = performance.now() - t2;

  return buildComparatorReport({
    structuredJson,
    structuredExecMs,
    rawStdout: rawExec.stdout,
    rawExecMs,
  });
}

async function handleConsolePeek() {
  requireBootedVm();
  const t0 = performance.now();
  const probe = await vm.exec("sh", [
    "-c",
    "printf '$ uname -a\\n'; uname -a; printf '\\n$ cat /proc/version\\n'; cat /proc/version; printf '\\n$ ls -la /work\\n'; ls -la /work; printf '\\n$ cat /tmp/checkpoint-state.txt\\n'; cat /tmp/checkpoint-state.txt 2>/dev/null || echo '(none)'",
  ]);
  const execMs = Math.round((performance.now() - t0) * 10) / 10;
  return {
    execMs,
    uname: kernelUname,
    commandOutput: probe.stdout,
    bootConsoleTail: consoleBuffer.slice(-3000),
  };
}

self.addEventListener("message", async (event) => {
  const data = event.data || {};
  const { id, type, params } = data;
  if (!id || !type) return;

  try {
    let result;
    switch (type) {
      case "boot":
        result = await handleBoot();
        break;
      case "list_files":
        result = await handleListFiles(params);
        break;
      case "read_file":
        result = await handleReadFile(params);
        break;
      case "write_file":
        result = await handleWriteFile(params);
        break;
      case "delete_file":
        result = await handleDeleteFile(params);
        break;
      case "reset_workspace":
        result = await handleResetWorkspace();
        break;
      case "analyze_csv":
        result = await handleAnalyzeCsv(params);
        break;
      case "search_project":
        result = await handleSearchProject(params);
        break;
      case "preview_http":
        result = await handlePreviewHttp(params);
        break;
      case "checkpoint_action":
        result = await handleCheckpointAction(params);
        break;
      case "compare_structured_vs_raw":
        result = await handleCompareStructuredVsRaw(params);
        break;
      case "console_peek":
        result = await handleConsolePeek();
        break;
      default:
        throw new Error(`Unknown worker RPC type: ${type}`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
