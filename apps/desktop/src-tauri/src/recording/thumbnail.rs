use super::{error::RecordingError, installer::get_ffmpeg_exe, state::RecordingManager};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{process::Command, sync::Semaphore};

pub(crate) static SLOTS: Semaphore = Semaphore::const_new(2);

#[tauri::command]
pub async fn recording_thumbnail(
    app: tauri::AppHandle,
    state: tauri::State<'_, RecordingManager>,
    id: String,
) -> Result<Option<String>, RecordingError> {
    let Ok(_slot) = SLOTS.acquire().await else {
        return Ok(None);
    };
    let Some(path) = state.recording_path(&id).await else {
        return Ok(None);
    };
    let exe = get_ffmpeg_exe(&app).map_err(RecordingError::PathError)?;
    Ok(frame(&exe, &path).await)
}

pub(crate) async fn frame(exe: &Path, path: &Path) -> Option<String> {
    let format = match path.extension()?.to_str()? {
        "ts" => "mpegts",
        "mp4" => "mov",
        _ => return None,
    };
    if !tokio::fs::symlink_metadata(path).await.ok()?.is_file() {
        return None;
    }
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.args([
        "-nostdin",
        "-loglevel",
        "error",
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
        "scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2",
        "-threads",
        "1",
        "-c:v",
        "mjpeg",
        "-f",
        "image2pipe",
        "pipe:1",
    ])
    .stderr(Stdio::null())
    .kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(5), cmd.output())
        .await
        .ok()?
        .ok()?;
    (output.status.success() && !output.stdout.is_empty()).then(|| STANDARD.encode(output.stdout))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn extracts_thumbnails_from_both_recording_formats() {
        // Arrange
        let exe = Path::new("ffmpeg");
        if Command::new(exe).arg("-version").output().await.is_err() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        for ext in ["ts", "mp4"] {
            let file = dir.path().join(format!("sample.{ext}"));
            assert!(Command::new(exe)
                .args([
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=blue:size=320x180:duration=1",
                    "-c:v",
                    "mpeg2video"
                ])
                .arg(&file)
                .status()
                .await
                .unwrap()
                .success());
            // Act
            let image = frame(exe, &file).await;
            // Assert
            assert!(image.unwrap().starts_with("/9j/"));
        }
    }
}
