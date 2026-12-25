import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { BenchmarkMetric, QaMode } from "./types";

export interface BaselineFile {
  updatedAt: string;
  metrics: Record<string, number>;
}

export interface BenchmarkDelta {
  key: string;
  currentMs: number;
  baselineMs: number;
  deltaPct: number;
  regression: boolean;
}

export interface QaTestReportEntry {
  suite: string;
  name: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  error?: string;
  skipReason?: string;
  diagnosticsJsonPath?: string;
  screenshotPath?: string;
}

export interface QaRunReport {
  timestamp: string;
  mode: QaMode;
  passed: number;
  failed: number;
  skipped: number;
  totalDurationMs: number;
  tests: QaTestReportEntry[];
  metrics: BenchmarkMetric[];
  summary: {
    opsTimed: number;
    minMs: number;
    p50Ms: number;
    avgMs: number;
    p95Ms: number;
    maxMs: number;
  };
  regressions: BenchmarkDelta[];
}

const BASELINE_PATH = resolve(process.cwd(), "scripts", "qa", "baseline.json");
const LAST_REPORT_PATH = resolve(process.cwd(), "qa-failures", "last-report.json");

function metricKey(m: BenchmarkMetric): string {
  return `${m.suite}:${m.name}`;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx] ?? 0;
}

export async function loadBaseline(): Promise<BaselineFile | null> {
  if (!existsSync(BASELINE_PATH)) return null;
  try {
    const raw = await readFile(BASELINE_PATH, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (!record.metrics || typeof record.metrics !== "object" || Array.isArray(record.metrics)) {
      return null;
    }

    const metrics: Record<string, number> = {};
    for (const [k, v] of Object.entries(record.metrics as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v) && v > 0) {
        metrics[k] = v;
      }
    }

    return {
      updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
      metrics,
    };
  } catch {
    return null;
  }
}

export async function saveBaseline(metrics: BenchmarkMetric[]): Promise<string> {
  const map: Record<string, number> = {};
  for (const m of metrics) {
    if (!m.unit || m.unit === "ms") {
      map[metricKey(m)] = Number(m.durationMs.toFixed(1));
    }
  }
  const payload: BaselineFile = {
    updatedAt: new Date().toISOString(),
    metrics: map,
  };
  await mkdir(dirname(BASELINE_PATH), { recursive: true });
  await writeFile(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return BASELINE_PATH;
}

export function compareWithBaseline(
  metrics: BenchmarkMetric[],
  baseline: BaselineFile | null
): Map<string, BenchmarkDelta> {
  const deltas = new Map<string, BenchmarkDelta>();
  if (!baseline) return deltas;

  for (const m of metrics) {
    if (m.unit && m.unit !== "ms") continue;
    const key = metricKey(m);
    const baseMs = baseline.metrics[key];
    if (typeof baseMs !== "number" || baseMs <= 0) continue;

    const diffMs = m.durationMs - baseMs;
    const deltaPct = (diffMs / baseMs) * 100;
    // Anti-noise threshold: only flag if > +50% AND > 25ms slower
    const regression = deltaPct > 50 && diffMs > 25;
    deltas.set(key, {
      key,
      currentMs: m.durationMs,
      baselineMs: baseMs,
      deltaPct,
      regression,
    });
  }

  return deltas;
}

export function buildRunReport(
  mode: QaMode,
  tests: QaTestReportEntry[],
  metrics: BenchmarkMetric[],
  deltas: Map<string, BenchmarkDelta>,
  totalDurationMs: number
): QaRunReport {
  const timed = metrics.filter((m) => !m.unit || m.unit === "ms");
  const sorted = timed.map((m) => m.durationMs).toSorted((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);

  return {
    timestamp: new Date().toISOString(),
    mode,
    passed: tests.filter((t) => t.status === "passed").length,
    failed: tests.filter((t) => t.status === "failed").length,
    skipped: tests.filter((t) => t.status === "skipped").length,
    totalDurationMs: Number(totalDurationMs.toFixed(1)),
    tests,
    metrics,
    summary: {
      opsTimed: sorted.length,
      minMs: Number((sorted[0] ?? 0).toFixed(1)),
      p50Ms: Number(percentile(sorted, 50).toFixed(1)),
      avgMs: Number((sorted.length ? sum / sorted.length : 0).toFixed(1)),
      p95Ms: Number(percentile(sorted, 95).toFixed(1)),
      maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(1)),
    },
    regressions: [...deltas.values()].filter((d) => d.regression),
  };
}

export async function writeLastReport(report: QaRunReport): Promise<string> {
  await mkdir(dirname(LAST_REPORT_PATH), { recursive: true });
  await writeFile(LAST_REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return LAST_REPORT_PATH;
}

export function printBenchmarkTable(
  report: QaRunReport,
  deltas: Map<string, BenchmarkDelta>
): void {
  console.log("\n=== Benchmark Statistics ===");
  for (const m of report.metrics) {
    const unit = m.unit ?? "ms";
    const valueStr = unit === "ms" ? `${m.durationMs.toFixed(1)} ms` : `${m.durationMs} ${unit}`;
    const detail = m.detail ? ` (${m.detail})` : "";
    const delta = deltas.get(metricKey(m));
    let deltaStr = "";
    if (delta) {
      const sign = delta.deltaPct >= 0 ? "+" : "";
      deltaStr = delta.regression
        ? ` [REGRESSION ${sign}${delta.deltaPct.toFixed(0)}% vs ${delta.baselineMs}ms]`
        : ` [${sign}${delta.deltaPct.toFixed(0)}%]`;
    }
    console.log(`  [${m.suite}] ${m.name.padEnd(36)} ${valueStr.padStart(12)}${detail}${deltaStr}`);
  }

  const s = report.summary;
  if (s.opsTimed > 0) {
    console.log("  -------------------------------------------------------------------");
    console.log(
      `  Ops timed: ${s.opsTimed} | min: ${s.minMs}ms | p50: ${s.p50Ms}ms | avg: ${s.avgMs}ms | p95: ${s.p95Ms}ms | max: ${s.maxMs}ms`
    );
  }
  if (report.regressions.length > 0) {
    console.log(`  ⚠ ${report.regressions.length} performance regression(s) vs baseline`);
  }
  console.log(`  Total QA runtime: ${(report.totalDurationMs / 1000).toFixed(2)}s\n`);
}
