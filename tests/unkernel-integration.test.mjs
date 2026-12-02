import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkSupport, createKernel, MemoryFs } from "unkernel";
import {
  DEFAULT_WORKSPACE_FILES,
  buildCsvAwkProgram,
  buildMemoryFsTree,
  parseAwkAnalyticsOutput,
  parseGrepOutput,
} from "../public/lib/workspace-model.js";

const GUEST_HTTPD_SCRIPT = `#!/bin/sh
read -r method req_path proto
req_path="\${req_path%%\\?*}"
[ -z "$req_path" ] && req_path="/"
[ "$req_path" = "/" ] && req_path="/index.html"
while IFS= read -r hdr; do
  hdr="\${hdr%$(printf '\\r')}"
  [ -z "$hdr" ] && break
done
target="/work/site$req_path"
if [ -f "$target" ]; then
  size=$(wc -c < "$target" | tr -d " ")
  printf "HTTP/1.1 200 OK\\r\\nContent-Type: text/html; charset=utf-8\\r\\nContent-Length: %s\\r\\nConnection: close\\r\\nX-Guest-Kernel: %s\\r\\n\\r\\n" "$size" "$(uname -r)"
  cat "$target"
else
  body="404 Not Found"
  printf "HTTP/1.1 404 Not Found\\r\\nContent-Type: text/plain\\r\\nContent-Length: %s\\r\\nConnection: close\\r\\n\\r\\n%s" "\${#body}" "$body"
fi
`;

describe("Real Unkernel Linux 7.x Node integration", () => {
  it("boots Linux 7.x, executes awk & grep, watches MemoryFs.onChange, fetches loopback HTTP, and restores snapshot", async () => {
    const support = await checkSupport();
    assert.equal(support.ok, true, `Expected JSPI support in Node v25: ${support.problems.join(", ")}`);

    const mem = new MemoryFs(buildMemoryFsTree({ ...DEFAULT_WORKSPACE_FILES }));
    const fsEvents = [];
    const unsubscribe = mem.onChange((change) => fsEvents.push(change));

    let vm = await createKernel({
      memoryMiB: 112,
      jit: true,
      mounts: { "/work": mem },
    });

    try {
      // 1. Verify real Linux 7.x kernel
      const uname = await vm.exec("uname", ["-a"]);
      assert.equal(uname.exitCode, 0);
      assert.match(uname.stdout, /Linux unkernel 7\./);

      // 2. Verify real BusyBox awk CSV analytics over /work/sales-q4.csv
      const awkRes = await vm.exec("awk", [
        "-F,",
        buildCsvAwkProgram(),
        "/work/sales-q4.csv",
      ]);
      assert.equal(awkRes.exitCode, 0);
      const analytics = parseAwkAnalyticsOutput(awkRes.stdout, awkRes.stderr, awkRes.exitCode, {
        file: "sales-q4.csv",
        sortBy: "revenue",
      });
      assert.equal(analytics.rows.length, 4);
      assert.equal(analytics.rows[0].region, "NAMER");
      assert.equal(analytics.totals.lineItems, 12);
      assert.ok(analytics.totals.netRevenue > 200000);

      // 3. Verify real BusyBox grep search across /work
      const grepRes = await vm.exec("grep", ["-rniF", "--", "vsock", "/work"]);
      assert.equal(grepRes.exitCode, 0);
      const hits = parseGrepOutput(grepRes.stdout);
      assert.ok(hits.length >= 2, `Expected at least 2 grep hits for 'vsock', got ${hits.length}`);

      // 4. Verify MemoryFs.onChange() fires on guest writes
      await vm.exec("sh", ["-c", "echo 'guest-9p-probe' > /work/probe.txt"]);
      assert.equal(mem.readText("/probe.txt").trim(), "guest-9p-probe");
      assert.ok(
        fsEvents.some((ev) => ev.path === "/probe.txt" && (ev.type === "create" || ev.type === "write")),
        "Expected MemoryFs.onChange event for /probe.txt"
      );

      // 5. Verify loopback HTTP via vm.fetch("http://localhost:8080/") with zero external net
      const b64 = Buffer.from(GUEST_HTTPD_SCRIPT, "utf8").toString("base64");
      await vm.exec("sh", [
        "-c",
        `printf '%s' '${b64}' | base64 -d > /tmp/guest-httpd.sh && chmod +x /tmp/guest-httpd.sh && nohup nc -lk -p 8080 -e /bin/sh /tmp/guest-httpd.sh >/tmp/httpd.log 2>&1 &`,
      ]);
      for (let i = 0; i < 15; i += 1) {
        const check = await vm.exec("sh", [
          "-c",
          "netstat -tln 2>/dev/null | grep -q ':8080 ' && echo up || echo down",
        ]);
        if (check.stdout.trim() === "up") break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const httpRes = await vm.fetch("http://localhost:8080/");
      assert.equal(httpRes.status, 200);
      assert.match(httpRes.headers.get("x-guest-kernel") || "", /^7\./);
      const htmlBody = await httpRes.text();
      assert.match(htmlBody, /Q4 Revenue/);

      // 6. Verify real vm.snapshot() + mutation + createKernel({ restore })
      await vm.exec("sh", ["-c", "echo 'checkpoint-v1' > /tmp/checkpoint-state.txt"]);
      const snap = await vm.snapshot();
      assert.ok(snap.memory.byteLength > 0);

      await vm.exec("sh", ["-c", "echo 'mutated-v2' > /tmp/checkpoint-state.txt"]);
      const afterMutate = await vm.exec("cat", ["/tmp/checkpoint-state.txt"]);
      assert.equal(afterMutate.stdout.trim(), "mutated-v2");

      await vm.stop();
      vm = await createKernel({
        restore: snap,
        mounts: { "/work": mem },
      });

      const afterRestore = await vm.exec("cat", ["/tmp/checkpoint-state.txt"]);
      assert.equal(afterRestore.stdout.trim(), "checkpoint-v1");
    } finally {
      unsubscribe();
      await vm.stop();
    }
  });
});
