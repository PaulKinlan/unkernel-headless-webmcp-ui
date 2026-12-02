export const UNKERNEL_VERSION: string;
export const UNKERNEL_WEB_MODULE: string;
export const WORKSPACE_MOUNT: string;

export function utf8ByteLength(text: string): number;

export const DEFAULT_WORKSPACE_FILES: Readonly<Record<string, string>>;

export function normalizeWorkspacePath(rawPath: string): string;
export function buildMemoryFsTree(flatFiles: Record<string, string>): Record<string, unknown>;
export function buildCsvAwkProgram(options?: { region?: string }): string;
export function buildRawShellAwkProgram(options?: { region?: string }): string;

export interface AnalyticsRegionRow {
  region: string;
  lineItems: number;
  units: number;
  grossRevenue: number;
  netRevenue: number;
  avgNetUnitPrice: number;
  sharePct: number;
}

export interface CsvAnalyticsResult {
  file: string;
  filterRegion: string | null;
  sortBy: "revenue" | "units" | "region";
  rows: AnalyticsRegionRow[];
  totals: {
    lineItems: number;
    units: number;
    grossRevenue: number;
    netRevenue: number;
  };
  awkExitCode: number;
  stderr: string;
}

export function parseAwkAnalyticsOutput(
  stdout: string,
  stderr: string,
  exitCode: number,
  meta?: { file?: string; region?: string | null; sortBy?: "revenue" | "units" | "region" }
): CsvAnalyticsResult;

export interface GrepMatch {
  file: string;
  line: number;
  text: string;
}

export function parseGrepOutput(stdout: string): GrepMatch[];

export interface WebMcpToolSpec {
  name:
    | "list_workspace_files"
    | "analyze_csv_with_awk"
    | "search_project"
    | "preview_guest_http"
    | "checkpoint_and_restore";
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  sampleArgs: Record<string, unknown>;
}

export const WEBMCP_TOOLS: readonly WebMcpToolSpec[];

export function validateToolArgs(
  toolName: string,
  rawArgs: unknown
): { ok: true; args: Record<string, unknown> } | { ok: false; error: string };

export function webmcpToolsToOpenAiTools(): Array<{
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}>;

export function parseAgentJsonAction(
  rawText: string
):
  | { kind: "tool"; tool: string; arguments: Record<string, unknown> }
  | { kind: "final"; answer: string };

export interface ComparatorLaneMetrics {
  wireBytes: number;
  execMs: number;
  rowCount: number;
  parseStability: string;
  nonDataNoiseLines: number;
  schemaValid: boolean;
  payloadPreview: string;
}

export interface ComparatorReport {
  structured: ComparatorLaneMetrics;
  rawShell: ComparatorLaneMetrics;
  deltaBytes: number;
  deltaExecMs: number;
}

export function buildComparatorReport(input: {
  structuredJson: CsvAnalyticsResult;
  structuredExecMs: number;
  rawStdout: string;
  rawExecMs: number;
}): ComparatorReport;
