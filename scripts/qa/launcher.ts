import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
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

  const binary = resolveDebugBinary();
  const profileDir = await mkdtemp(join(tmpdir(), "multistream-qa-profile-"));
  const port = options.port === 9223 ? 9224 : options.port;
  const localhostPort = 14832;

  const proc = Bun.spawn([binary], {
    env: {
      ...process.env,
      APPDATA: profileDir,
      LOCALAPPDATA: profileDir,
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
  try {
    await client.connect(20_000);
    await client.installConsoleCapture();
  } catch (err) {
    proc.kill();
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  return {
    client,
    cleanup: async () => {
      await client.stopIpcMonitor();
      client.close();
      proc.kill();
      await proc.exited.catch(() => {});
      await rm(profileDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}
