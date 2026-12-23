use super::{cache, Gallery};
use crate::recording::{installer::get_ffmpeg_exe, join, thumbnail};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::codecs::jpeg::JpegEncoder;
use serde::{Deserialize, Serialize};
use std::{io::Cursor, path::Path, time::Duration};
use tauri::{AppHandle, State};
use tokio::{process::Command, sync::Semaphore};

static IMAGE_SLOTS: Semaphore = Semaphore::const_new(4);

#[derive(Serialize, Deserialize, Default)]
pub struct Preview {
    pub(super) image: Option<String>,
    pub(super) duration: Option<String>,
    pub(super) resolution: Option<String>,
    pub(super) fps: Option<String>,
    pub(super) video: Option<String>,
    pub(super) audio: Option<String>,
}

fn parse(report: &str) -> Preview {
    let mut info = Preview::default();
    for line in report.lines().map(str::trim) {
        if line == "Stream mapping:" || line.starts_with("Output #") {
            break;
        }
        if let Some(duration) = line.strip_prefix("Duration: ") {
            info.duration = duration
                .split('.')
                .next()
                .filter(|s| s.contains(':'))
                .map(str::to_string);
        }
        if let Some((_, v)) = line.split_once("Video: ") {
            info.video = v
                .split_whitespace()
                .next()
                .map(|s| s.trim_end_matches(',').into());
            for field in v.split(',').map(str::trim) {
                if let Some(f) = field.strip_suffix(" fps") {
                    info.fps = Some(f.into())
                }
                if let Some((w, h)) = field
                    .split_whitespace()
                    .next()
                    .and_then(|s| s.split_once('x'))
                {
                    if w.parse::<u32>().is_ok() && h.parse::<u32>().is_ok() {
                        info.resolution = Some(format!("{w} × {h}"))
                    }
                }
            }
        }
        if let Some((_, a)) = line.split_once("Audio: ") {
            info.audio = a
                .split_whitespace()
                .next()
                .map(|s| s.trim_end_matches(',').into());
        }
    }
    info
}

fn picture(path: &Path, full: bool) -> Result<Preview, String> {
    let (w, h) = image::image_dimensions(path).map_err(|e| e.to_string())?;
    if u64::from(w) * u64::from(h) > 64_000_000 {
        return Err("size".into());
    }
    let (mime, bytes) = if full {
        ("image/png", std::fs::read(path).map_err(|e| e.to_string())?)
    } else {
        let thumb = image::open(path)
            .map_err(|e| e.to_string())?
            .thumbnail(320, 180)
            .to_rgb8();
        let mut bytes = Cursor::new(Vec::new());
        JpegEncoder::new_with_quality(&mut bytes, 82)
            .encode_image(&thumb)
            .map_err(|e| e.to_string())?;
        ("image/jpeg", bytes.into_inner())
    };
    Ok(Preview {
        image: Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes))),
        resolution: Some(format!("{w} × {h}")),
        ..Default::default()
    })
}

async fn video_preview(exe: &Path, path: &Path) -> Preview {
    let format = match path.extension().and_then(|s| s.to_str()) {
        Some("ts") => "mpegts",
        Some("mp4") => "mov",
        _ => return Preview::default(),
    };
    if !tokio::fs::symlink_metadata(path)
        .await
        .map(|m| m.is_file())
        .unwrap_or(false)
    {
        return Preview::default();
    }
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.args([
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "info",
        "-protocol_whitelist",
        "file",
        "-threads",
        "1",
        "-f",
        format,
        "-i",
    ])
    .arg(path)
    .args([
        "-map",
        "0:V:0",
        "-an",
        "-frames:v",
        "1",
        "-vf",
        "scale=320:180:force_original_aspect_ratio=decrease",
        "-threads",
        "1",
        "-c:v",
        "mjpeg",
        "-q:v",
        "4",
        "-f",
        "image2pipe",
        "pipe:1",
    ])
    .kill_on_drop(true);
    let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(6), cmd.output()).await else {
        return Preview::default();
    };
    let mut data = parse(&String::from_utf8_lossy(&output.stderr));
    if output.status.success() && !output.stdout.is_empty() && data.video.is_some() {
        data.image = Some(format!(
            "data:image/jpeg;base64,{}",
            STANDARD.encode(&output.stdout)
        ));
    }
    data
}

#[tauri::command]
pub async fn gallery_preview(
    app: AppHandle,
    state: State<'_, Gallery>,
    id: String,
    full: bool,
) -> Result<Preview, String> {
    let item = state.item(&id).await?;
    let cache_dir = (!full).then(|| cache::dir(&app)).flatten();
    let cache_key = cache_dir.as_ref().map(|_| item.cache_key());

    if let (Some(dir), Some(key)) = (cache_dir.clone(), cache_key.clone()) {
        if let Ok(Some(hit)) = tokio::task::spawn_blocking(move || cache::get(&dir, &key)).await {
            return Ok(hit);
        }
    }

    let data = if !item.video {
        if item.size > 128 * 1024 * 1024 {
            return Err("size".into());
        }
        let _slot = IMAGE_SLOTS.acquire().await.map_err(|e| e.to_string())?;
        let path = item.path.clone();
        tokio::task::spawn_blocking(move || picture(&path, full))
            .await
            .map_err(|e| e.to_string())??
    } else {
        let _slot = thumbnail::SLOTS
            .acquire()
            .await
            .map_err(|e| e.to_string())?;
        let exe = get_ffmpeg_exe(&app)?;
        if full {
            join::report(&exe, &item.path, false)
                .await
                .map(|r| parse(&r))
                .unwrap_or_default()
        } else {
            video_preview(&exe, &item.path).await
        }
    };

    if let (Some(dir), Some(key)) = (cache_dir, cache_key) {
        if data.image.is_some() || data.duration.is_some() {
            let cached = Preview {
                image: data.image.clone(),
                duration: data.duration.clone(),
                resolution: data.resolution.clone(),
                fps: data.fps.clone(),
                video: data.video.clone(),
                audio: data.audio.clone(),
            };
            let _ = tokio::task::spawn_blocking(move || cache::put(&dir, &key, &cached)).await;
        }
    }

    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_video_details() {
        // Arrange
        let report="Duration: 01:22:12.40, start: 0\nStream #0: Video: h264 (High), yuv420p, 1920x1080 [SAR 1:1], 60 fps, 90k tbn\nStream #1: Audio: aac (LC), 48000 Hz\nStream mapping:\nOutput #0, image2pipe, to 'pipe:1':\nStream #0:0: Video: mjpeg, yuvj420p, 320x180, q=2-31, 200 kb/s";
        // Act
        let info = parse(report);
        // Assert
        assert_eq!(info.duration.as_deref(), Some("01:22:12"));
        assert_eq!(info.resolution.as_deref(), Some("1920 × 1080"));
        assert_eq!(info.fps.as_deref(), Some("60"));
        assert_eq!(info.video.as_deref(), Some("h264"));
        assert_eq!(info.audio.as_deref(), Some("aac"));
    }
    #[test]
    fn picture_preview_uses_jpeg_thumb_and_preserves_png_full() {
        // Arrange
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("test.png");
        image::RgbaImage::new(640, 360).save(&path).unwrap();
        // Act
        let thumb = picture(&path, false).unwrap();
        let full = picture(&path, true).unwrap();
        // Assert
        assert_eq!(thumb.resolution.as_deref(), Some("640 × 360"));
        assert!(thumb.image.unwrap().starts_with("data:image/jpeg;base64,"));
        assert!(full.image.unwrap().starts_with("data:image/png;base64,"));
        assert_eq!(image::image_dimensions(path).unwrap(), (640, 360));
    }
    #[tokio::test]
    async fn video_preview_extracts_frame_and_metadata_in_single_spawn() {
        // Arrange
        let exe = Path::new("ffmpeg");
        if Command::new(exe).arg("-version").output().await.is_err() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let video = dir.path().join("sample.mp4");
        assert!(Command::new(exe)
            .args([
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=blue:size=320x180:duration=1",
                "-c:v",
                "mpeg2video",
            ])
            .arg(&video)
            .status()
            .await
            .unwrap()
            .success());
        // Act
        let preview = video_preview(exe, &video).await;
        // Assert
        assert!(preview
            .image
            .unwrap()
            .starts_with("data:image/jpeg;base64,"));
        assert!(preview.duration.is_some());
        assert!(preview.video.is_some());
    }
}
