import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BridgeClient } from "./bridge-client";
import type { QaOptions } from "./types";

export interface QaSession {
  client: BridgeClient;
  cleanup: () => Promise<void>;
}

function resolveDebugBinary(): string {
  const ext = process.platform === "win32" ? ".exe" : "";
  const binaryPath = resolve(
    process.cwd(),
    "apps",
    "desktop",
    "src-tauri",
    "target",
    "debug",
    `multistream${ext}`
  );
  if (!existsSync(binaryPath)) {
    throw new Error(
      `Debug binary not found at ${binaryPath}. Run "bun run desktop:tauri:dev" once or build the debug binary first.`
    );
  }
  return binaryPath;
}

function isPortListening(host: string, port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = createConnection({ host, port });
    const done = (listening: boolean) => {
      socket.destroy();
      resolvePromise(listening);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

async function ensureViteDevServerReachable(): Promise<void> {
  try {
    const res = await fetch("http://127.0.0.1:5173", { signal: AbortSignal.timeout(2_000) });
    if (!res.ok && res.status >= 500) {
      throw new Error(`HTTP ${res.status}`);
    }
  } catch (err) {
    throw new Error(
      `Isolated mode requires the Vite dev server to be running at http://127.0.0.1:5173 (${String(err)}). Start it first or use --attach.`,
      { cause: err }
    );
  }
}

export async function startQaSession(options: QaOptions): Promise<QaSession> {
  if (options.mode === "attach") {
    const client = new BridgeClient("127.0.0.1", options.port);
    await client.connect(10_000);
    await client.installConsoleCapture();
    return {
      client,
      cleanup: async () => {
        await client.stopIpcMonitor();
        client.close();
      },
    };
  }

  if (process.platform === "win32" || process.platform === "darwin") {
    throw new Error(
      `--isolated mode is only supported on Linux because dirs v6 ignores APPDATA/LOCALAPPDATA on Windows and uses HOME/Library/Application Support on macOS. Use --attach against your running dev app instead.`
    );
  }

  const binary = resolveDebugBinary();
  const port = options.port === 9223 ? 9224 : options.port;
  const localhostPort = 14832;

  await ensureViteDevServerReachable();

  if (await isPortListening("127.0.0.1", port)) {
    throw new Error(
      `Port 127.0.0.1:${port} is already in use. Stop the existing process or pass a free --port=<n>.`
    );
  }

  const profileDir = await mkdtemp(join(tmpdir(), "multistream-qa-profile-"));

  const proc = Bun.spawn([binary], {
    env: {
      ...process.env,
      XDG_DATA_HOME: profileDir,
      XDG_CONFIG_HOME: profileDir,
      XDG_CACHE_HOME: profileDir,
      MULTISTREAM_QA_ISOLATED: "1",
      TAURI_MCP_BRIDGE_PORT: String(port),
      MULTISTREAM_LOCALHOST_PORT: String(localhostPort),
    },
    stdout: "ignore",
    stderr: "ignore",
  });

  const client = new BridgeClient("127.0.0.1", port);
  let cleanedUp = false;

  const teardown = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    await client.stopIpcMonitor().catch(() => {});
    client.close();
    proc.kill();
    await proc.exited.catch(() => {});
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  };

  const handleSignal = () => {
    void teardown().finally(() => process.exit(130));
  };

  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  try {
    await client.connect(20_000);
    await client.installConsoleCapture();
  } catch (err) {
    await teardown();
    throw err;
  }

  return {
    client,
    cleanup: teardown,
  };
}
