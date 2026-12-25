import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

interface BridgeResponse {
  id: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

interface PendingRequest {
  resolve: (value: BridgeResponse) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class BridgeClient {
  private ws: WebSocket | null = null;
  private pending = new Map<string, PendingRequest>();
  private nextId = 1;

  constructor(
    public readonly host: string,
    public readonly port: number
  ) {}

  async connect(timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;

    while (Date.now() < deadline) {
      try {
        await this.openSocket(3_000);
        return;
      } catch (err) {
        lastError = err;
        await Bun.sleep(250);
      }
    }

    throw new Error(
      `Could not connect to tauri-plugin-mcp-bridge at ws://${this.host}:${this.port} within ${timeoutMs}ms: ${String(lastError)}`
    );
  }

  private openSocket(timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://${this.host}:${this.port}`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error("WebSocket connection timed out"));
      }, timeoutMs);

      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          this.ws = ws;
          ws.addEventListener("message", (event) => this.handleMessage(String(event.data)));
          ws.addEventListener("close", () => this.rejectAllPending(new Error("WebSocket closed")));
          resolve();
        },
        { once: true }
      );

      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("WebSocket connection error"));
        },
        { once: true }
      );
    });
  }

  private handleMessage(raw: string): void {
    let parsed: BridgeResponse;
    try {
      parsed = JSON.parse(raw) as BridgeResponse;
    } catch {
      return;
    }
    if (!parsed.id) return;
    const entry = this.pending.get(parsed.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(parsed.id);
    entry.resolve(parsed);
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  async send<T = unknown>(
    command: string,
    args?: Record<string, unknown>,
    timeoutMs = 15_000
  ): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Bridge WebSocket is not connected");
    }

    const id = `qa-${this.nextId++}`;
    const payload = JSON.stringify(args ? { id, command, args } : { id, command });

    const response = await new Promise<BridgeResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Bridge command "${command}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.ws!.send(payload);
    });

    if (!response.success) {
      throw new Error(response.error ?? `Bridge command "${command}" failed`);
    }

    return response.data as T;
  }

  async evalJs<T = unknown>(script: string, timeoutMs = 15_000): Promise<T> {
    return this.send<T>("execute_js", { script, windowLabel: "main" }, timeoutMs);
  }

  async invokeTauri<T = unknown>(
    command: string,
    args: Record<string, unknown> = {},
    timeoutMs = 15_000
  ): Promise<T> {
    const serializedCmd = JSON.stringify(command);
    const serializedArgs = JSON.stringify(args);
    return this.evalJs<T>(
      `(async () => { return await window.__TAURI__.core.invoke(${serializedCmd}, ${serializedArgs}); })()`,
      timeoutMs
    );
  }

  async listWindows(): Promise<unknown> {
    return this.send("list_windows");
  }

  async getBackendState(): Promise<unknown> {
    return this.send("invoke_tauri", { command: "plugin:mcp-bridge|get_backend_state" });
  }

  async startIpcMonitor(): Promise<void> {
    await this.send("invoke_tauri", { command: "plugin:mcp-bridge|start_ipc_monitor" }).catch(
      () => {}
    );
  }

  async stopIpcMonitor(): Promise<void> {
    await this.send("invoke_tauri", { command: "plugin:mcp-bridge|stop_ipc_monitor" }).catch(
      () => {}
    );
  }

  async getIpcEvents(): Promise<unknown[]> {
    try {
      const data = await this.send<unknown>("invoke_tauri", {
        command: "plugin:mcp-bridge|get_ipc_events",
      });
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  }

  async installConsoleCapture(): Promise<void> {
    await this.evalJs(`(() => {
      if (window.__qaConsoleInstalled) return true;
      window.__qaConsoleErrors = [];
      const origError = console.error.bind(console);
      console.error = (...args) => {
        try {
          window.__qaConsoleErrors.push(args.map((a) => String(a)).join(" "));
          if (window.__qaConsoleErrors.length > 50) window.__qaConsoleErrors.shift();
        } catch {}
        return origError(...args);
      };
      window.addEventListener("error", (ev) => {
        window.__qaConsoleErrors.push("window.error: " + (ev.message || String(ev.error)));
      });
      window.addEventListener("unhandledrejection", (ev) => {
        window.__qaConsoleErrors.push("unhandledrejection: " + String(ev.reason));
      });
      window.__qaConsoleInstalled = true;
      return true;
    })()`);
  }

  async getConsoleErrors(): Promise<string[]> {
    try {
      const errors = await this.evalJs<string[]>(`(() => window.__qaConsoleErrors || [])()`);
      return Array.isArray(errors) ? errors : [];
    } catch {
      return [];
    }
  }

  async clearConsoleErrors(): Promise<void> {
    await this.evalJs(`(() => { window.__qaConsoleErrors = []; return true; })()`).catch(() => {});
  }

  async captureScreenshot(filePath: string): Promise<string> {
    const raw = await this.send<string | { dataUrl?: string; image?: string }>(
      "capture_native_screenshot",
      { format: "png", windowLabel: "main" },
      15_000
    );
    const dataUrl = typeof raw === "string" ? raw : (raw?.dataUrl ?? raw?.image ?? "");
    if (!dataUrl) throw new Error("Empty screenshot payload from mcp-bridge");
    const base64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : dataUrl;
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, Buffer.from(base64, "base64"));
    return filePath;
  }

  close(): void {
    this.rejectAllPending(new Error("Bridge client closed"));
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
