(function () {
  // only run inside iframes, not the main app frame
  if (window === window.top) return;

  // intercept keydown events inside the iframe and forward to parent
  window.addEventListener("keydown", function (e) {
    if (
      document.activeElement &&
      (document.activeElement.tagName === "INPUT" ||
        document.activeElement.tagName === "TEXTAREA" ||
        document.activeElement.isContentEditable)
    )
      return;

    var key = e.key;
    var hasModifier = e.ctrlKey || e.metaKey;

    if (hasModifier) {
      var lower = key.toLowerCase();
      if (lower === "t" || lower === "w" || key === "Tab" || (key >= "1" && key <= "9")) {
        window.parent.postMessage(
          { type: "SHORTCUT", key: key, ctrlKey: true, shiftKey: Boolean(e.shiftKey) },
          "*"
        );
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }

    // forward 1-9 (select chat), S (screenshot), D (add dialog), F11 (toggle immersive/fullscreen), Escape (exit immersive/fullscreen)
    if (
      (key >= "1" && key <= "9") ||
      key === "s" ||
      key === "S" ||
      key === "d" ||
      key === "D" ||
      key === "F11" ||
      key === "Escape"
    ) {
      window.parent.postMessage({ type: "SHORTCUT", key: key }, "*");

      e.preventDefault();
      e.stopPropagation();
    }
  });
})();
