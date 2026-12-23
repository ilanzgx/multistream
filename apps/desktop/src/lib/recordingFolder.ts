export async function selectRecordingFolder(): Promise<string | undefined> {
  let selected: string | string[] | null;

  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    selected = await open({ directory: true, multiple: false });
  } catch (error) {
    console.error("Failed to open dialog:", error);
    return undefined;
  }

  if (!selected || typeof selected !== "string") return undefined;

  const finalSegment = selected.split(/[\\/]/).findLast(Boolean);
  if (finalSegment?.toLowerCase() === "multistream") return selected;

  const { join } = await import("@tauri-apps/api/path");
  return join(selected, "Multistream");
}
