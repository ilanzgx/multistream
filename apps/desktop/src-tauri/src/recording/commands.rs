use std::fs;

use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_shell::process::CommandEvent;
use tauri_plugin_shell::ShellExt;

use super::disk::{check_disk_space, check_disk_space_for_remux};
use super::error::RecordingError;
use super::orphan::OrphanRecording;
use super::paths::{final_path, temp_path};
use super::state::{RecordingEntry, RecordingManager, RecordingStatus, StopReason};
use super::utils::{build_stream_url, ffmpeg_remux_args, is_recording_supported, streamlink_args};
use super::validation::{
    validate_channel, validate_orphan_id, validate_platform, validate_quality, validate_stream_id,
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingStartedPayload {
    stream_id: String,
    channel: String,
    platform: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingIdPayload {
    stream_id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingErrorPayload {
    stream_id: String,
    error: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordingStreamEndedPayload {
    stream_id: String,
    channel: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RemuxProgressPayload {
    stream_id: String,
    bytes: u64,
    total_bytes: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingInfo {
    stream_id: String,
    channel: String,
    platform: String,
    status: RecordingStatus,
}

#[tauri::command]
pub async fn start_recording(
    app: AppHandle,
    state: State<'_, RecordingManager>,
    stream_id: String,
    channel: String,
    platform: String,
    quality: String,
    output_dir: Option<String>,
) -> Result<(), RecordingError> {
    validate_stream_id(&stream_id)?;
    validate_channel(&channel)?;
    validate_platform(&platform)?;
    validate_quality(&quality)?;

    if !is_recording_supported() {
        return Err(RecordingError::UnsupportedOs);
    }

    let mut entries = state.entries.lock().await;
    if entries.contains_key(&stream_id) {
        return Err(RecordingError::AlreadyRecording);
    }
    let ts_path = temp_path(&platform, &channel, output_dir)?;
    check_disk_space(ts_path.parent().unwrap_or(&ts_path))?;
    let mp4_path = final_path(&ts_path);

    let url = build_stream_url(&platform, &channel);
    let args = streamlink_args(&url, &quality, &ts_path);

    let python_exe =
        crate::recording::installer::get_python_exe(&app).map_err(RecordingError::SpawnFailed)?;

    let mut cmd = tokio::process::Command::new(python_exe);
    cmd.args(&args);
    cmd.stdout(std::process::Stdio::null());
    cmd.stderr(std::process::Stdio::null());
    cmd.stdin(std::process::Stdio::null());
    cmd.kill_on_drop(true); // Ensure it's killed if we drop it

    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }

    #[cfg(unix)]
    {
        cmd.process_group(0);
    }

    if capture_path_is_reserved(
        &ts_path,
        entries.values().map(|entry| entry.temp_path.as_path()),
    )? || ts_path
        .try_exists()
        .map_err(|error| RecordingError::PathError(error.to_string()))?
    {
        return Err(RecordingError::AlreadyRecording);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| RecordingError::SpawnFailed(e.to_string()))?;

    let pid = child.id();

    entries.insert(
        stream_id.clone(),
        RecordingEntry {
            stream_id: stream_id.clone(),
            platform: platform.clone(),
            channel: channel.clone(),
            status: RecordingStatus::Recording,
            temp_path: ts_path.clone(),
            output_path: mp4_path.clone(),
            started_at: std::time::Instant::now(),
            streamlink_pid: pid,
            stop_reason: None,
        },
    );
    drop(entries);

    let _ = app.emit(
        "recording:started",
        RecordingStartedPayload {
            stream_id: stream_id.clone(),
            channel: channel.clone(),
            platform: platform.clone(),
        },
    );

    let app_clone = app.clone();
    let sid = stream_id.clone();
    let ch = channel.clone();
    tokio::spawn(async move {
        let exit_status = child.wait().await.ok();
        let exit_code = exit_status.and_then(|s| s.code());

        let state_ref = app_clone.state::<RecordingManager>();
        let stop_reason = {
            let entries = state_ref.entries.lock().await;
            entries
                .get(&sid)
                .and_then(|e| e.stop_reason.clone())
                .unwrap_or(StopReason::StreamEnded)
        };

        let is_user_stop = matches!(stop_reason, StopReason::UserRequested);
        let mut emitted_error = false;

        if !is_user_stop {
            let clean_exit = exit_code == Some(0);
            if clean_exit {
                let _ = app_clone.emit(
                    "recording:stream-ended",
                    RecordingStreamEndedPayload {
                        stream_id: sid.clone(),
                        channel: ch.clone(),
                    },
                );
            } else {
                emitted_error = true;
                let _ = app_clone.emit(
                    "recording:error",
                    RecordingErrorPayload {
                        stream_id: sid.clone(),
                        error: "Streamlink process exited unexpectedly".into(),
                    },
                );
            }
        }

        if is_user_stop {
            // Let the OS finish tearing down the child process and releasing file handles
            // before FFmpeg opens the .ts capture for remuxing.
            #[cfg(unix)]
            let settle_delay = Duration::from_millis(500);
            #[cfg(not(unix))]
            let settle_delay = Duration::from_millis(150);
            tokio::time::sleep(settle_delay).await;
        }

        run_remux(app_clone, sid, is_user_stop, emitted_error).await;
    });

    Ok(())
}

async fn kill_streamlink_pid(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .creation_flags(0x08000000)
            .spawn()
            .and_then(|mut c| c.wait());
    }
    #[cfg(unix)]
    {
        unsafe { libc::kill(-(pid as i32), libc::SIGTERM) };
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        unsafe { libc::kill(-(pid as i32), libc::SIGKILL) };
    }
}

#[tauri::command]
pub async fn stop_recording(
    app: AppHandle,
    state: State<'_, RecordingManager>,
    stream_id: String,
) -> Result<(), RecordingError> {
    validate_stream_id(&stream_id)?;

    let pid = {
        let mut entries = state.entries.lock().await;
        let entry = entries
            .get_mut(&stream_id)
            .ok_or(RecordingError::NotRecording)?;
        entry.status = RecordingStatus::Stopping;
        entry.stop_reason = Some(StopReason::UserRequested);
        entry.streamlink_pid
    };

    if let Some(pid) = pid {
        kill_streamlink_pid(pid).await;
    }

    let _ = app.emit(
        "recording:stopping",
        RecordingIdPayload {
            stream_id: stream_id.clone(),
        },
    );

    Ok(())
}

#[tauri::command]
pub async fn stop_all_recordings_on_reload(state: State<'_, RecordingManager>) -> Result<(), ()> {
    let pids: Vec<Option<u32>> = {
        let mut entries = state.entries.lock().await;
        entries
            .values_mut()
            .filter(|e| {
                matches!(
                    e.status,
                    RecordingStatus::Recording | RecordingStatus::Starting
                )
            })
            .map(|e| {
                e.stop_reason = Some(StopReason::UserRequested);
                e.status = RecordingStatus::Stopping;
                e.streamlink_pid
            })
            .collect()
    };

    tauri::async_runtime::spawn(async move {
        for pid in pids.into_iter().flatten() {
            kill_streamlink_pid(pid).await;
        }
    });

    Ok(())
}

#[tauri::command]
pub async fn is_recording(
    state: State<'_, RecordingManager>,
    stream_id: String,
) -> Result<bool, RecordingError> {
    validate_stream_id(&stream_id)?;
    let entries = state.entries.lock().await;
    Ok(entries
        .get(&stream_id)
        .map(|e| {
            matches!(
                e.status,
                RecordingStatus::Recording | RecordingStatus::Starting
            )
        })
        .unwrap_or(false))
}

fn capture_path_is_reserved<'a>(
    proposed: &std::path::Path,
    mut active: impl Iterator<Item = &'a std::path::Path>,
) -> Result<bool, RecordingError> {
    let (Some(parent), Some(filename)) = (proposed.parent(), proposed.file_name()) else {
        return Err(RecordingError::PathError("Invalid capture path".into()));
    };
    let directory = parent
        .canonicalize()
        .map_err(|error| RecordingError::PathError(error.to_string()))?;
    Ok(active.any(|path| {
        let same_name = if cfg!(windows) {
            path.file_name().is_some_and(|name| {
                name.to_string_lossy().to_lowercase() == filename.to_string_lossy().to_lowercase()
            })
        } else {
            path.file_name() == Some(filename)
        };
        same_name
            && path
                .parent()
                .and_then(|parent| parent.canonicalize().ok())
                .is_some_and(|parent| parent == directory)
    }))
}

#[tauri::command]
pub async fn scan_orphans(
    _app: AppHandle,
    state: State<'_, RecordingManager>,
    output_dir: Option<String>,
) -> Result<Vec<OrphanRecording>, RecordingError> {
    let mut orphans = super::orphan::scan_orphans(output_dir);

    let active_paths: std::collections::HashSet<std::path::PathBuf> = {
        let entries = state.entries.lock().await;
        entries
            .values()
            .filter_map(|e| e.temp_path.canonicalize().ok())
            .collect()
    };

    orphans.retain(|orphan| !active_paths.contains(&orphan.full_path));

    {
        let mut guard = state.orphans.lock().await;
        for orphan in &mut orphans {
            orphan.is_recovering = guard.recovering.contains(&orphan.full_path);
            if let Some(previous) = guard
                .records
                .iter()
                .find(|previous| previous.full_path == orphan.full_path)
            {
                orphan.id.clone_from(&previous.id);
            }
        }
        let mut records = orphans.clone();
        records.extend(
            guard
                .records
                .iter()
                .filter(|orphan| {
                    guard.recovering.contains(&orphan.full_path)
                        && !orphans.iter().any(|listed| listed.id == orphan.id)
                })
                .cloned(),
        );
        guard.records = records;
    }
    Ok(orphans)
}

#[tauri::command]
pub async fn list_recordings(
    state: State<'_, RecordingManager>,
) -> Result<Vec<RecordingInfo>, RecordingError> {
    let entries = state.entries.lock().await;
    Ok(entries
        .values()
        .map(|e| RecordingInfo {
            stream_id: e.stream_id.clone(),
            channel: e.channel.clone(),
            platform: e.platform.clone(),
            status: e.status.clone(),
        })
        .collect())
}

#[tauri::command]
pub async fn open_recording_folder(
    app: AppHandle,
    _stream_id: String,
    output_dir: Option<String>,
) -> Result<(), RecordingError> {
    use tauri_plugin_opener::OpenerExt;
    let folder = super::paths::recording_dir(output_dir)?;
    app.opener()
        .open_path(folder.to_string_lossy().to_string(), None::<String>)
        .map_err(|e| RecordingError::SpawnFailed(e.to_string()))?;
    Ok(())
}

#[tauri::command]
pub async fn recover_orphan_recording(
    app: AppHandle,
    state: State<'_, RecordingManager>,
    orphan_id: String,
) -> Result<(), RecordingError> {
    validate_orphan_id(&orphan_id)?;

    let orphan = {
        let entries = state.entries.lock().await;
        let mut orphans = state.orphans.lock().await;
        let orphan = orphans
            .records
            .iter()
            .find(|orphan| orphan.id == orphan_id)
            .cloned()
            .ok_or(RecordingError::NotRecording)?;
        orphan
            .revalidate()
            .map_err(|error| RecordingError::PathError(error.to_string()))?;
        if entries.values().any(|entry| {
            entry
                .temp_path
                .canonicalize()
                .is_ok_and(|path| path == orphan.full_path)
        }) || !orphans.recovering.insert(orphan.full_path.clone())
        {
            return Err(RecordingError::AlreadyRecording);
        }
        orphan
    };

    let ts_path = orphan.full_path.clone();
    let mp4_path = final_path(&ts_path);

    let _ = app.emit(
        "recording:remux-started",
        RecordingIdPayload {
            stream_id: orphan_id.clone(),
        },
    );

    let app_clone = app.clone();
    let oid = orphan_id.clone();
    tokio::spawn(async move {
        let result = run_ffmpeg_remux(&app_clone, &oid, &ts_path, &mp4_path).await;
        let succeeded = result.is_ok();
        if succeeded {
            let _ = fs::remove_file(&ts_path);
        }
        {
            let state_ref = app_clone.state::<RecordingManager>();
            let mut orphans = state_ref.orphans.lock().await;
            orphans.recovering.remove(&ts_path);
            if succeeded {
                orphans.records.retain(|o| o.id != oid);
            }
        }
        match result {
            Ok(()) => {
                let _ = app_clone.emit(
                    "recording:remux-finished",
                    RecordingIdPayload {
                        stream_id: oid.clone(),
                    },
                );
            }
            Err(e) => {
                let _ = app_clone.emit(
                    "recording:remux-failed",
                    RecordingErrorPayload {
                        stream_id: oid.clone(),
                        error: e.to_string(),
                    },
                );
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub async fn dismiss_orphan_recording(
    state: State<'_, RecordingManager>,
    orphan_id: String,
) -> Result<(), RecordingError> {
    validate_orphan_id(&orphan_id)?;
    let entries = state.entries.lock().await;
    let mut orphans = state.orphans.lock().await;
    if let Some(orphan) = orphans.records.iter().find(|o| o.id == orphan_id) {
        if orphans.recovering.contains(&orphan.full_path)
            || entries.values().any(|entry| {
                entry
                    .temp_path
                    .canonicalize()
                    .is_ok_and(|path| path == orphan.full_path)
            })
        {
            return Err(RecordingError::AlreadyRecording);
        }
        let removal = orphan
            .revalidate()
            .and_then(|()| fs::remove_file(&orphan.full_path));
        if let Err(error) = removal {
            if error.kind() != std::io::ErrorKind::NotFound {
                return Err(RecordingError::PathError(error.to_string()));
            }
        }
    }
    orphans.records.retain(|o| o.id != orphan_id);
    Ok(())
}

#[tauri::command]
pub fn is_recording_supported_cmd() -> bool {
    is_recording_supported()
}

pub async fn shutdown_all_recordings(app: &AppHandle) {
    let state = app.state::<RecordingManager>();

    let (all_active_ids, kill_ids): (Vec<String>, Vec<String>) = {
        let mut entries = state.entries.lock().await;
        let all_active_ids: Vec<String> = entries.keys().cloned().collect();
        let kill_ids: Vec<String> = entries
            .values_mut()
            .filter(|e| {
                matches!(
                    e.status,
                    RecordingStatus::Recording | RecordingStatus::Starting
                )
            })
            .map(|e| {
                e.stop_reason = Some(StopReason::UserRequested);
                e.status = RecordingStatus::Stopping;
                e.stream_id.clone()
            })
            .collect();
        (all_active_ids, kill_ids)
    };

    let kill_futs: Vec<_> = {
        let entries = state.entries.lock().await;
        kill_ids
            .iter()
            .filter_map(|sid| entries.get(sid).and_then(|e| e.streamlink_pid))
            .map(kill_streamlink_pid)
            .collect()
    };
    futures_util::future::join_all(kill_futs).await;

    let start_time = std::time::Instant::now();
    loop {
        if start_time.elapsed() > Duration::from_secs(30) {
            break;
        }
        let entries = state.entries.lock().await;
        let all_done = all_active_ids.iter().all(|sid| !entries.contains_key(sid));
        if all_done {
            break;
        }
        drop(entries);
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

const MIN_CAPTURE_BYTES: u64 = 188;

#[derive(Debug, PartialEq, Eq)]
enum CaptureOutcome {
    ProceedToRemux,
    UserCancelled,
    EmptyStreamError,
    AlreadyReportedError,
}

fn classify_capture_before_remux(
    ts_size: u64,
    is_user_stop: bool,
    emitted_error: bool,
) -> CaptureOutcome {
    if ts_size >= MIN_CAPTURE_BYTES {
        return CaptureOutcome::ProceedToRemux;
    }
    if is_user_stop {
        return CaptureOutcome::UserCancelled;
    }
    if emitted_error {
        return CaptureOutcome::AlreadyReportedError;
    }
    CaptureOutcome::EmptyStreamError
}

async fn run_remux(app: AppHandle, stream_id: String, is_user_stop: bool, emitted_error: bool) {
    let state = app.state::<RecordingManager>();

    let (ts_path, mp4_path) = {
        let mut entries = state.entries.lock().await;
        let Some(entry) = entries.get_mut(&stream_id) else {
            return;
        };
        entry.status = RecordingStatus::Remuxing;
        (entry.temp_path.clone(), entry.output_path.clone())
    };

    let ts_size = std::fs::metadata(&ts_path).map(|m| m.len()).unwrap_or(0);
    match classify_capture_before_remux(ts_size, is_user_stop, emitted_error) {
        CaptureOutcome::ProceedToRemux => {}
        CaptureOutcome::UserCancelled => {
            let _ = std::fs::remove_file(&ts_path);
            let mut entries = state.entries.lock().await;
            entries.remove(&stream_id);
            let _ = app.emit(
                "recording:cancelled",
                RecordingIdPayload {
                    stream_id: stream_id.clone(),
                },
            );
            return;
        }
        CaptureOutcome::EmptyStreamError => {
            let _ = std::fs::remove_file(&ts_path);
            let mut entries = state.entries.lock().await;
            entries.remove(&stream_id);
            let _ = app.emit(
                "recording:error",
                RecordingErrorPayload {
                    stream_id: stream_id.clone(),
                    error: "Stream ended before any video was recorded.".into(),
                },
            );
            return;
        }
        CaptureOutcome::AlreadyReportedError => {
            let _ = std::fs::remove_file(&ts_path);
            let mut entries = state.entries.lock().await;
            entries.remove(&stream_id);
            return;
        }
    }

    let _ = app.emit(
        "recording:remux-started",
        RecordingIdPayload {
            stream_id: stream_id.clone(),
        },
    );

    match run_ffmpeg_remux(&app, &stream_id, &ts_path, &mp4_path).await {
        Ok(()) => {
            for i in 0..5 {
                if std::fs::remove_file(&ts_path).is_ok() {
                    break;
                }
                if i == 4 {
                    eprintln!("Failed to remove temporary .ts file after retries");
                }
                tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            }
            let mut entries = state.entries.lock().await;
            entries.remove(&stream_id);
            let _ = app.emit(
                "recording:remux-finished",
                RecordingIdPayload {
                    stream_id: stream_id.clone(),
                },
            );
        }
        Err(e) => {
            let mut entries = state.entries.lock().await;
            entries.remove(&stream_id);
            let _ = app.emit(
                "recording:remux-failed",
                RecordingErrorPayload {
                    stream_id: stream_id.clone(),
                    error: e.to_string(),
                },
            );
        }
    }
}

async fn run_ffmpeg_remux(
    app: &AppHandle,
    stream_id: &str,
    ts_path: &std::path::Path,
    mp4_path: &std::path::Path,
) -> Result<(), RecordingError> {
    let ts_size = std::fs::metadata(ts_path).map(|m| m.len()).unwrap_or(0);
    check_disk_space_for_remux(ts_path.parent().unwrap_or(ts_path), ts_size)?;

    let ffmpeg_exe =
        crate::recording::installer::get_ffmpeg_exe(app).map_err(RecordingError::SpawnFailed)?;
    let temporary = tempfile::Builder::new()
        .prefix(".multistream-remux-")
        .suffix(".mp4")
        .tempfile_in(
            mp4_path
                .parent()
                .unwrap_or_else(|| std::path::Path::new(".")),
        )
        .map_err(|error| RecordingError::PathError(error.to_string()))?
        .into_temp_path();
    let args = ffmpeg_remux_args(ts_path, &temporary);
    let (mut rx, child) = app
        .shell()
        .command(ffmpeg_exe.to_string_lossy().to_string())
        .args(&args)
        .spawn()
        .map_err(|e| RecordingError::SpawnFailed(e.to_string()))?;

    let remux_timeout = Duration::from_secs(30 * 60);
    let deadline = tokio::time::Instant::now() + remux_timeout;
    let mut last_stderr = String::new();

    loop {
        match tokio::time::timeout_at(deadline, rx.recv()).await {
            Err(_) => {
                let _ = child.kill();
                return Err(RecordingError::SpawnFailed(
                    "ffmpeg remux timed out after 30 minutes".into(),
                ));
            }
            Ok(None) => break,
            Ok(Some(event)) => match event {
                CommandEvent::Stdout(line) => {
                    let text = String::from_utf8_lossy(&line);
                    for l in text.lines() {
                        if let Some(rest) = l.strip_prefix("total_size=") {
                            if let Ok(bytes) = rest.parse::<u64>() {
                                let _ = app.emit(
                                    "recording:remux-progress",
                                    RemuxProgressPayload {
                                        stream_id: stream_id.to_string(),
                                        bytes,
                                        total_bytes: ts_size,
                                    },
                                );
                            }
                        }
                    }
                }
                CommandEvent::Stderr(line) => {
                    let text = String::from_utf8_lossy(&line);
                    if let Some(non_empty) = text.lines().rev().find(|l| !l.trim().is_empty()) {
                        last_stderr = non_empty.trim().to_string();
                    }
                }
                CommandEvent::Terminated(payload) => {
                    return if payload.code == Some(0) {
                        publish_remux(temporary, mp4_path)
                    } else if last_stderr.is_empty() {
                        Err(RecordingError::SpawnFailed(format!(
                            "ffmpeg exited with code {:?}",
                            payload.code
                        )))
                    } else {
                        Err(RecordingError::SpawnFailed(format!(
                            "ffmpeg exited with code {:?}: {}",
                            payload.code, last_stderr
                        )))
                    };
                }
                _ => {}
            },
        }
    }

    Err(RecordingError::SpawnFailed(
        "ffmpeg terminated without reporting an exit status".into(),
    ))
}

fn publish_remux(
    mut temporary: tempfile::TempPath,
    destination: &std::path::Path,
) -> Result<(), RecordingError> {
    let size = fs::metadata(&temporary)
        .map_err(|error| RecordingError::PathError(error.to_string()))?
        .len();
    if size == 0 {
        return Err(RecordingError::SpawnFailed(
            "FFmpeg produced an empty file".into(),
        ));
    }
    let stem = destination
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy();
    let mut candidate = destination.to_owned();
    let mut attempt = 1;
    loop {
        match temporary.persist_noclobber(&candidate) {
            Ok(()) => return Ok(()),
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temporary = error.path;
                let suffix = if attempt == 1 {
                    String::new()
                } else {
                    format!("-{attempt}")
                };
                candidate.set_file_name(format!("{stem}-recovered{suffix}.mp4"));
                attempt += 1;
            }
            Err(error) => return Err(RecordingError::PathError(error.error.to_string())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reserves_a_capture_path_before_the_process_creates_the_file() {
        // Arrange
        let root = tempfile::tempdir().unwrap();
        let active = root.path().join("capture.ts");
        let alias = root.path().join("./capture.ts");
        assert!(!active.exists());

        // Act
        let is_reserved = capture_path_is_reserved(&alias, [active.as_path()].into_iter()).unwrap();

        // Assert
        assert!(is_reserved);
    }

    #[test]
    fn refuses_to_publish_an_empty_remux() {
        // Arrange
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("recording.mp4");
        let source = destination.with_extension("ts");
        fs::write(&source, b"capture").unwrap();
        let temporary = tempfile::NamedTempFile::new_in(directory.path())
            .unwrap()
            .into_temp_path();
        let temporary_path = temporary.to_path_buf();

        // Act
        let result = publish_remux(temporary, &destination);

        // Assert
        assert!(result.is_err());
        assert!(!destination.exists());
        assert!(!temporary_path.exists());
        assert_eq!(fs::read(&source).unwrap(), b"capture");
    }

    #[test]
    fn publishes_in_a_copy_without_overwriting_existing_mp4s() {
        // Arrange
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("recording.mp4");
        fs::write(&destination, b"original").unwrap();
        fs::write(
            directory.path().join("recording-recovered.mp4"),
            b"previous",
        )
        .unwrap();
        let temporary = tempfile::NamedTempFile::new_in(directory.path())
            .unwrap()
            .into_temp_path();
        fs::write(&temporary, b"recovered").unwrap();

        // Act
        publish_remux(temporary, &destination).unwrap();

        // Assert
        assert_eq!(fs::read(&destination).unwrap(), b"original");
        assert_eq!(
            fs::read(directory.path().join("recording-recovered-2.mp4")).unwrap(),
            b"recovered"
        );
    }

    #[test]
    fn cancels_cleanly_when_user_stops_before_capture_writes_any_packet() {
        // Arrange
        let ts_size = 0;
        let is_user_stop = true;
        let emitted_error = false;

        // Act
        let outcome = classify_capture_before_remux(ts_size, is_user_stop, emitted_error);

        // Assert
        assert_eq!(outcome, CaptureOutcome::UserCancelled);
    }

    #[test]
    fn treats_partial_ts_packet_as_cancelled_on_user_stop() {
        // Arrange
        let ts_size = MIN_CAPTURE_BYTES - 1;
        let is_user_stop = true;
        let emitted_error = false;

        // Act
        let outcome = classify_capture_before_remux(ts_size, is_user_stop, emitted_error);

        // Assert
        assert_eq!(outcome, CaptureOutcome::UserCancelled);
    }

    #[test]
    fn proceeds_to_remux_when_at_least_one_ts_packet_was_captured() {
        // Arrange
        let ts_size = MIN_CAPTURE_BYTES;
        let is_user_stop = true;
        let emitted_error = false;

        // Act
        let outcome = classify_capture_before_remux(ts_size, is_user_stop, emitted_error);

        // Assert
        assert_eq!(outcome, CaptureOutcome::ProceedToRemux);
    }

    #[test]
    fn avoids_duplicate_error_when_process_error_was_already_emitted() {
        // Arrange
        let ts_size = 0;
        let is_user_stop = false;
        let emitted_error = true;

        // Act
        let outcome = classify_capture_before_remux(ts_size, is_user_stop, emitted_error);

        // Assert
        assert_eq!(outcome, CaptureOutcome::AlreadyReportedError);
    }

    #[test]
    fn emits_empty_stream_error_when_stream_ends_cleanly_without_video() {
        // Arrange
        let ts_size = 0;
        let is_user_stop = false;
        let emitted_error = false;

        // Act
        let outcome = classify_capture_before_remux(ts_size, is_user_stop, emitted_error);

        // Assert
        assert_eq!(outcome, CaptureOutcome::EmptyStreamError);
    }
}
