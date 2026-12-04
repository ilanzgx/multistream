import { createApp } from "vue";
import "./style.css";
import App from "./App.vue";
import { i18n } from "./i18n";
import { invoke } from "@tauri-apps/api/core";

const appEl = document.getElementById("app");
const isTauriRuntime = "__TAURI_INTERNALS__" in window;

if (isTauriRuntime && appEl) {
  // Keep #app hidden until the maximized native window has completed its first
  // resize frame after show(), preventing a brief 1280x720 flash on Windows WebView2.
  appEl.style.opacity = "0";
}

function revealApp() {
  if (!appEl || appEl.style.opacity === "") return;
  appEl.style.transition = "opacity 80ms ease-out";
  appEl.style.opacity = "";
  setTimeout(() => {
    appEl.style.transition = "";
  }, 120);
}

createApp(App).use(i18n).mount("#app");

const revealFailsafe = isTauriRuntime ? setTimeout(revealApp, 1500) : null;

// Ensure splash screen is dismissed regardless of component mount delays.
// A brief timeout guarantees the DOM is fully painted in the main window.
setTimeout(() => {
  invoke("close_splashscreen")
    .catch(() => {
      // ignore
    })
    .finally(() => {
      if (revealFailsafe !== null) clearTimeout(revealFailsafe);
      requestAnimationFrame(() => {
        requestAnimationFrame(revealApp);
      });
    });
}, 250);
