export const selectRecordingFolder = async () => {
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      directory: true,
      multiple: false,
    });
    if (selected && typeof selected === "string") {
      const pathStr = selected.trim();
      if (
        !pathStr.toLowerCase().endsWith("multistream") &&
        !pathStr.toLowerCase().endsWith("multistream/") &&
        !pathStr.toLowerCase().endsWith("multistream\\")
      ) {
        const { join } = await import("@tauri-apps/api/path");
        return await join(pathStr, "Multistream");
      } else {
        return pathStr;
      }
    }
  } catch (e) {
    console.error("Failed to open dialog:", e);
  }
};
