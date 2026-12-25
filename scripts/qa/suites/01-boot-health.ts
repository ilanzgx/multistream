import { assert, type QaSuite } from "../types";

export const bootHealthSuite: QaSuite = {
  id: "01-boot-health",
  title: "Boot, Main Window & Backend Health",
  tests: [
    {
      name: "exposes window.__TAURI__ and main window is active",
      run: async (ctx) => {
        const hasTauri = await ctx.client.evalJs<boolean>(
          `Boolean(window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === "function")`
        );
        assert(hasTauri, "window.__TAURI__.core.invoke must be available");

        const windows = await ctx.measure("list_windows", () => ctx.client.listWindows());
        assert(Boolean(windows), "list_windows must return active window metadata");
      },
    },
    {
      name: "get_backend_state and check_network_connectivity respond cleanly",
      run: async (ctx) => {
        const state = await ctx.measure("get_backend_state", () => ctx.client.getBackendState());
        assert(Boolean(state), "get_backend_state must return state object");

        const online = await ctx.measure("check_network_connectivity", () =>
          ctx.client.invokeTauri<boolean>("check_network_connectivity")
        );
        assert(typeof online === "boolean", "check_network_connectivity must return boolean");
      },
    },
    {
      name: "zero fatal console errors during boot/health checks",
      run: async (ctx) => {
        const errors = await ctx.client.getConsoleErrors();
        const fatal = errors.filter(
          (e) => e.includes("window.error:") || e.includes("unhandledrejection:")
        );
        assert(fatal.length === 0, `Unexpected fatal console errors: ${fatal.join(" | ")}`);
      },
    },
  ],
};
