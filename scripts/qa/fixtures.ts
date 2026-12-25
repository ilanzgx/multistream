import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Valid 1x1 dark PNG (generated once, zero external dependencies)
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

export interface GalleryFixtureSet {
  dir: string;
  pngPath: string;
  pngName: string;
  png2Path: string;
  png2Name: string;
  mp4Path: string | null;
  mp4Name: string | null;
  cleanup: () => Promise<void>;
}

export async function createGalleryFixtures(): Promise<GalleryFixtureSet> {
  const baseDir = await mkdtemp(join(tmpdir(), "multistream-qa-gallery-"));
  // Gallery only scans directories named "Multistream"
  const dir = join(baseDir, "Multistream");
  await mkdir(dir, { recursive: true });
  // Screenshots follow "{channel}_{platform}_{YYYY-MM-DD_HH-MM-SS}.png"
  const pngName = "qatest_twitch_2026-12-24_00-00-01.png";
  const pngPath = join(dir, pngName);
  await writeFile(pngPath, Buffer.from(TINY_PNG_BASE64, "base64"));

  const png2Name = "qatest_kick_2026-12-24_00-00-03.png";
  const png2Path = join(dir, png2Name);
  await writeFile(png2Path, Buffer.from(TINY_PNG_BASE64, "base64"));

  let mp4Path: string | null = null;
  let mp4Name: string | null = null;

  const candidateMp4Name = "kick_qatest_2026-12-24_00-00-02.mp4";
  const candidateMp4Path = join(dir, candidateMp4Name);
  try {
    const proc = Bun.spawn(
      [
        "ffmpeg",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=0x14161a:s=320x180:d=1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-t",
        "1",
        candidateMp4Path,
      ],
      { stdout: "ignore", stderr: "ignore" }
    );
    const code = await proc.exited;
    if (code === 0) {
      mp4Path = candidateMp4Path;
      mp4Name = candidateMp4Name;
    }
  } catch {
    // FFmpeg not in PATH; image-only fixture still validates the full pipeline
  }

  return {
    dir,
    pngPath,
    pngName,
    png2Path,
    png2Name,
    mp4Path,
    mp4Name,
    cleanup: async () => {
      await rm(baseDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}
