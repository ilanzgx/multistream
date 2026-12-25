import type { BridgeClient } from "./bridge-client";

export type QaMode = "attach" | "isolated";

export interface QaOptions {
  mode: QaMode;
  port: number;
  online: boolean;
  json: boolean;
  saveBaseline: boolean;
  suiteFilter?: string;
}

export interface BenchmarkMetric {
  suite: string;
  name: string;
  durationMs: number;
  unit?: string;
  detail?: string;
}

export interface QaContext {
  client: BridgeClient;
  options: QaOptions;
  recordMetric: (name: string, durationMs: number, detail?: string, unit?: string) => void;
  measure: <T>(name: string, fn: () => Promise<T>, detail?: string) => Promise<T>;
  onCleanup: (fn: () => Promise<void> | void) => void;
}

export interface QaTestCase {
  name: string;
  run: (ctx: QaContext) => Promise<void>;
}

export interface QaSuite {
  id: string;
  title: string;
  onlineOnly?: boolean;
  tests: QaTestCase[];
}

export class QaSkipError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "QaSkipError";
  }
}

export function skipTest(reason: string): never {
  throw new QaSkipError(reason);
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

export function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed: ${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`
    );
  }
}
