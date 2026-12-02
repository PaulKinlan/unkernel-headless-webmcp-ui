# Headless Browser Linux & WebMCP Custom UI

Live demo: https://unkernel-headless-webmcp-ui.kinlan-test.workers.dev

This experiment boots a real Linux 7.x kernel inside a browser Dedicated Worker using [Unkernel](https://unkernel.dev/) (`unkernel@0.3.0-261202-b033dc7`) and [WebAssembly JSPI](https://github.com/WebAssembly/js-promise-integration) (`memoryMiB: 112`, `jit: true`, zero external network sockets) to power a headless custom Web UI and five typed [WebMCP](https://github.com/webmachinelearning/webmcp) tools—with no default terminal window.

## Features

- **Reactive 9p File Explorer (`/work`)** backed by `MemoryFs` and live `mem.onChange()` notifications, seeded with `sales-q4.csv`, `notes.md`, `site/index.html`, and `config.json`.
- **Visual CSV Analytics Card** powered by real BusyBox `awk` via `vm.exec("awk", ...)`.
- **Project Search Card** powered by real BusyBox `grep -rnF` via `vm.exec("grep", ...)`.
- **Loopback Service Preview Card** running a guest BusyBox loopback HTTP server on port `8080` serving `/work/site` and fetching it into the UI over `vm.fetch("http://localhost:8080/")` with zero external sockets.
- **WebMCP Tool Surface + Optional Live LLM Agent Runner** registering `list_workspace_files`, `analyze_csv_with_awk`, `search_project`, `preview_guest_http`, and `checkpoint_and_restore` via `navigator.modelContext?.registerTool` (plus a local fallback registry), with optional Port Authority AI Router (`https://llmchannel.dev/router.js`), Chrome Built-in `LanguageModel`, and local Ollama backends.
- **Structured WebMCP JSON vs. Raw Shell Stdout Comparator** measuring exact wire bytes, parse stability, and real `vm.exec()` execution latency side by side.
- **Optional Collapsible Raw Console Peek** verifying real `uname -a` and `/proc/version` inside Linux 7.x without exposing a terminal as the primary interface.

## Commands

```bash
npm run build      # Copy unkernel@0.3.0-261202-b033dc7 web assets to public/vendor/ (gitignored)
npm run typecheck  # Strict TypeScript check on Worker + shared domain model
npm test           # Worker CSP/hygiene tests + real Node v25 Linux 7.x integration tests
npm run check      # Full build + typecheck + test + wrangler deploy --dry-run
npm run deploy     # Build + deploy to Cloudflare Workers
```
