import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { startQaSession } from "./launcher";
import {
  buildRunReport,
  compareWithBaseline,
  loadBaseline,
  printBenchmarkTable,
  saveBaseline,
  writeLastReport,
  type QaTestReportEntry,
} from "./benchmark";
import {
  QaSkipError,
  type BenchmarkMetric,
  type QaContext,
  type QaMode,
  type QaOptions,
  type QaSuite,
} from "./types";
import { generalSuite } from "./suites/00-general";
import { bootHealthSuite } from "./suites/01-boot-health";
import { settingsI18nSuite } from "./suites/02-settings-i18n";
import { gallerySuite } from "./suites/03-gallery";
import { recordingSuite } from "./suites/04-recording";
import { streamsSuite } from "./suites/05-streams";
import { platformsSuite } from "./suites/06-platforms";
import { workspaceControlsSuite } from "./suites/07-workspace-controls";
import { galleryDeepSuite } from "./suites/08-gallery-deep";
import { streamsTabsShareSuite } from "./suites/09-streams-tabs-share";
import { autoRecordingRulesSuite } from "./suites/10-auto-recording-rules";
import { sidebarDiscoverySuite } from "./suites/11-sidebar-discovery";

const ALL_SUITES: QaSuite[] = [
  generalSuite,
  bootHealthSuite,
  settingsI18nSuite,
  gallerySuite,
  recordingSuite,
  streamsSuite,
  platformsSuite,
  workspaceControlsSuite,
  galleryDeepSuite,
  streamsTabsShareSuite,
  autoRecordingRulesSuite,
  sidebarDiscoverySuite,
];

function parseArgs(argv: string[]): QaOptions {
  let mode: QaMode = "attach";
  let port = 9223;
  let online = false;
  let json = false;
  let saveBaselineFlag = false;
  let suiteFilter: string | undefined;

  for (const arg of argv) {
    if (arg === "--isolated") mode = "isolated";
    else if (arg === "--attach") mode = "attach";
    else if (arg === "--online") online = true;
    else if (arg === "--json") json = true;
    else if (arg === "--save-baseline") saveBaselineFlag = true;
    else if (arg.startsWith("--port=")) port = Number(arg.slice("--port=".length)) || 9223;
    else if (arg.startsWith("--suite=")) suiteFilter = arg.slice("--suite=".length).toLowerCase();
  }

  return { mode, port, online, json, saveBaseline: saveBaselineFlag, suiteFilter };
}

function sanitizeFilename(input: string): string {
  return input
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "")
    .slice(0, 64);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const log = (...args: unknown[]) => {
    if (!options.json) console.log(...args);
  };
  const logErr = (...args: unknown[]) => {
    if (!options.json) console.error(...args);
  };

  const selectedSuites = ALL_SUITES.filter((suite) => {
    if (suite.onlineOnly && !options.online) return false;
    if (options.suiteFilter) {
      return (
        suite.id.toLowerCase().includes(options.suiteFilter) ||
        suite.title.toLowerCase().includes(options.suiteFilter)
      );
    }
    return true;
  });

  if (selectedSuites.length === 0) {
    console.error(`No QA suites matched filter "${options.suiteFilter ?? ""}".`);
    process.exit(1);
  }

  log(
    `Starting Multistream Local QA (${options.mode} mode, port ${options.port}, ${selectedSuites.length} suites)...`
  );

  const runStart = performance.now();
  const session = await startQaSession(options);
  const metrics: BenchmarkMetric[] = [];
  const testResults: QaTestReportEntry[] = [];

  try {
    await session.client.startIpcMonitor();

    for (const suite of selectedSuites) {
      log(`\n[${suite.id}] ${suite.title}`);

      const ctx: QaContext = {
        client: session.client,
        options,
        recordMetric: (name, durationMs, detail, unit) => {
          metrics.push({ suite: suite.id, name, durationMs, detail, unit });
        },
        measure: async <T>(name: string, fn: () => Promise<T>, detail?: string): Promise<T> => {
          const t0 = performance.now();
          const result = await fn();
          metrics.push({ suite: suite.id, name, durationMs: performance.now() - t0, detail });
          return result;
        },
      };

      for (const testCase of suite.tests) {
        const t0 = performance.now();
        try {
          await testCase.run(ctx);
          const ms = performance.now() - t0;
          testResults.push({
            suite: suite.id,
            name: testCase.name,
            status: "passed",
            durationMs: Number(ms.toFixed(1)),
          });
          log(`  ✓ ${testCase.name} (${ms.toFixed(0)}ms)`);
        } catch (err) {
          const ms = performance.now() - t0;
          if (err instanceof QaSkipError) {
            testResults.push({
              suite: suite.id,
              name: testCase.name,
              status: "skipped",
              durationMs: Number(ms.toFixed(1)),
              skipReason: err.message,
            });
            log(`  ⊘ ${testCase.name} [SKIP: ${err.message}]`);
            continue;
          }

          const errorMsg = err instanceof Error ? err.message : String(err);
          logErr(`  ✗ ${testCase.name} (${ms.toFixed(0)}ms)`);
          logErr(`    ${errorMsg}`);

          const failDir = resolve(process.cwd(), "qa-failures");
          const slug = sanitizeFilename(`${suite.id}-${testCase.name}`);
          let diagnosticsPath: string | undefined;

          try {
            await mkdir(failDir, { recursive: true });
            const pngPath = join(failDir, `${slug}.png`);
            await session.client.captureScreenshot(pngPath).catch(() => {});
            const [consoleErrors, ipcEvents] = await Promise.all([
              session.client.getConsoleErrors(),
              session.client.getIpcEvents(),
            ]);
            const jsonPath = join(failDir, `${slug}.json`);
            await writeFile(
              jsonPath,
              JSON.stringify(
                {
                  suite: suite.id,
                  test: testCase.name,
                  error: err instanceof Error ? (err.stack ?? err.message) : String(err),
                  consoleErrors,
                  ipcEvents: ipcEvents.slice(-30),
                },
                null,
                2
              )
            );
            diagnosticsPath = `qa-failures/${slug}.{png,json}`;
            logErr(`    Saved diagnostics to ${diagnosticsPath}`);
          } catch {
            // Best-effort diagnostics capture
          }

          testResults.push({
            suite: suite.id,
            name: testCase.name,
            status: "failed",
            durationMs: Number(ms.toFixed(1)),
            error: errorMsg,
            diagnosticsPath,
          });
        }
      }
    }
  } finally {
    await session.cleanup();
  }

  const totalDurationMs = performance.now() - runStart;
  const baseline = await loadBaseline();
  const deltas = compareWithBaseline(metrics, baseline);
  const report = buildRunReport(options.mode, testResults, metrics, deltas, totalDurationMs);

  await writeLastReport(report);

  if (options.saveBaseline && report.failed === 0) {
    const savedPath = await saveBaseline(metrics);
    log(`Saved benchmark baseline to ${savedPath}`);
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printBenchmarkTable(report, deltas);
    const skipPart = report.skipped > 0 ? `, ${report.skipped} skipped` : "";
    console.log(`QA Result: ${report.passed} passed, ${report.failed} failed${skipPart}.`);
  }

  if (report.failed > 0) {
    process.exit(1);
  }
}

await main();
