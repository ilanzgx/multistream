use std::fs;

use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_shell::process::CommandEvent;
use tauri_plugin_shell::ShellExt;

use super::disk::{check_disk_space, Pressure};
use super::error::RecordingError;
use super::orphan::OrphanRecording;
use super::paths::{final_path, temp_path};
use super::reconnect::{identify, Broadcast, Retry, RetryOutcome};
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
struct CaptureProgressPayload {
    stream_id: String,
    bytes: u64,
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
    elapsed: u64,
    quality: String,
}

fn same_source(platform: &str, channel: &str, other_platform: &str, other_channel: &str) -> bool {
    platform == other_platform
        && if platform == "youtube" {
            channel == other_channel
        } else {
            channel.eq_ignore_ascii_case(other_channel)
        }
}

#[test]
fn recording_identity_respects_platform_and_video_case() {
    assert!(same_source("kick", "Live", "kick", "live"));
    assert!(!same_source("kick", "Live", "twitch", "Live"));
    assert!(!same_source("youtube", "Live", "youtube", "live"));
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn start_recording(
    app: AppHandle,
    state: State<'_, RecordingManager>,
    stream_id: String,
    channel: String,
    platform: String,
    quality: String,
    output_dir: Option<String>,
    duration_seconds: Option<u64>,
) -> Result<(), RecordingError> {
    let started_at = std::time::Instant::now();
    validate_stream_id(&stream_id)?;
    validate_channel(&channel)?;
    validate_platform(&platform)?;
    validate_quality(&quality)?;
    if matches!(duration_seconds, Some(0 | 86401..)) {
        return Err(RecordingError::InvalidInput(
            "Invalid recording duration".into(),
        ));
    }

    if !is_recording_supported() {
        return Err(RecordingError::UnsupportedOs);
    }

    let mut entries = state.entries.lock().await;
    if entries.contains_key(&stream_id)
        || entries
            .values()
            .any(|entry| same_source(&platform, &channel, &entry.platform, &entry.channel))
    {
        return Err(RecordingError::AlreadyRecording);
    }
    let ts_path = temp_path(&platform, &channel, output_dir)?;
    check_disk_space(ts_path.parent().unwrap_or(&ts_path))?;
    let mp4_path = final_path(&ts_path);

    let url = build_stream_url(&platform, &channel);
    if capture_path_is_reserved(
        &ts_path,
        entries
            .values()
            .flat_map(|entry| entry.parts.iter().map(|p| p.as_path())),
    )? || ts_path
        .try_exists()
        .map_err(|error| RecordingError::PathError(error.to_string()))?
    {
        return Err(RecordingError::AlreadyRecording);
    }
    #[cfg(windows)]
    let job = super::windows_job::CaptureJob::new()
        .map_err(|e| RecordingError::SpawnFailed(e.to_string()))?;
    let capture_app = app.clone();
    let capture_quality = quality.clone();
    let launch = move |path: &std::path::Path| -> Result<tokio::process::Child, RecordingError> {
        let args = streamlink_args(&url, &capture_quality, path);

        let python_exe = crate::recording::installer::get_python_exe(&capture_app)
            .map_err(RecordingError::SpawnFailed)?;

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

        let child = cmd
            .spawn()
            .map_err(|e| RecordingError::SpawnFailed(e.to_string()))?;
        #[cfg(windows)]
        job.attach(&child)
            .map_err(|e| RecordingError::SpawnFailed(e.to_string()))?;

        Ok(child)
    };
    let mut child = launch(&ts_path)?;
    let pid = child.id();

    entries.insert(
        stream_id.clone(),
        RecordingEntry {
            stream_id: stream_id.clone(),
            platform: platform.clone(),
            channel: channel.clone(),
            status: RecordingStatus::Starting,
            parts: vec![ts_path.clone()],
            temp_path: ts_path.clone(),
            output_path: mp4_path.clone(),
            started_at,
            quality,
            streamlink_pid: pid,
            stop_reason: None,
        },
    );
    drop(entries);

    let app_clone = app.clone();
    let sid = stream_id;
    tokio::spawn(async move {
        let mut warned = false;
        let timeout = tokio::time::sleep(Duration::from_secs(duration_seconds.unwrap_or_default()));
        tokio::pin!(timeout);
        let mut timed = duration_seconds.is_some();
        let mut interval = tokio::time::interval(Duration::from_millis(100));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut current = ts_path.clone();
        let mut previous = 0u64;
        let mut retry = Retry::default();
        let identity = identify(&platform, &channel);
        tokio::pin!(identity);
        let mut original = None;
        let manager = app_clone.state::<RecordingManager>();
        let exit_status = 'capture: loop {
            let exited = tokio::select! {
                id = &mut identity, if original.is_none() => {
                    original = Some(id);
                    continue;
                }
                status = child.wait() => Some(status),
                _ = &mut timeout, if timed => {
                    timed = false;
                    let _ = stop_recording(app_clone.clone(), app_clone.state::<RecordingManager>(), sid.clone()).await;
                    continue;
                }
                _ = interval.tick() => None
            };
            if let Some(status) = exited {
                let status = status.ok();
                let mut entries = manager.entries.lock().await;
                let Some(entry) = entries.get_mut(&sid) else {
                    return;
                };
                entry.streamlink_pid = None;
                let Ok(size) = capture_size(&current) else {
                    break None;
                };
                if size == 0 && previous > 0 {
                    let _ = fs::remove_file(&current);
                    entry.parts.pop();
                }
                if entry.stop_reason.is_some()
                    || (previous == 0 && size < MIN_CAPTURE_BYTES)
                    || matches!(original, Some(Broadcast::Ended))
                {
                    break status;
                }
                if size >= MIN_CAPTURE_BYTES {
                    previous += size;
                }
                entry.status = RecordingStatus::Reconnecting;
                let _ = app_clone.emit(
                    "recording:reconnecting",
                    RecordingIdPayload {
                        stream_id: sid.clone(),
                    },
                );
                drop(entries);
                let wait = retry.after_exit(&platform, &channel, &mut original, identity.as_mut());
                tokio::pin!(wait);
                loop {
                    tokio::select! {
                        outcome = &mut wait => match outcome {
                            RetryOutcome::Resume => break,
                            RetryOutcome::TimedOut | RetryOutcome::Unidentified => break 'capture None,
                            RetryOutcome::Ended | RetryOutcome::ChangedBroadcast => break 'capture status,
                        },
                        _=&mut timeout,if timed=>{
                            let _=stop_recording(app_clone.clone(),app_clone.state::<RecordingManager>(),sid.clone()).await;
                            break 'capture status;
                        }
                        _=tokio::time::sleep(Duration::from_millis(100))=>{
                            if manager
                                .entries
                                .lock()
                                .await
                                .get(&sid)
                                .map_or(true, |e| e.stop_reason.is_some())
                            {
                                break 'capture status;
                            }
                        }
                    }
                }
                let mut entries = manager.entries.lock().await;
                let Some(entry) = entries.get_mut(&sid) else {
                    return;
                };
                if entry.stop_reason.is_some() {
                    break status;
                }
                let now = chrono::Local::now();
                // Keep the archive month valid even across midnight on the last day.
                let Some(date) = ts_path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .and_then(|s| s.rsplit('_').nth(1))
                else {
                    break None;
                };
                let path = ts_path.with_file_name(format!(
                    "{platform}_{channel}_{date}_{}.ts",
                    now.format("%H-%M-%S")
                ));
                if path.try_exists().unwrap_or(true)
                    || check_disk_space(path.parent().unwrap_or(&path)).is_err()
                {
                    break None;
                }
                let Ok(next) = launch(&path) else { break None };
                child = next;
                current = path;
                entry.parts.push(current.clone());
                entry.streamlink_pid = child.id();
                interval.reset_immediately();
                continue;
            }
            if retry
                .deadline
                .is_some_and(|d| tokio::time::Instant::now() >= d)
            {
                if let Some(pid) = child.id() {
                    kill_streamlink_pid(pid).await;
                }
                let _ = child.kill().await;
                break None;
            }
            let Ok(bytes) = capture_size(&current) else {
                continue;
            };
            if bytes < MIN_CAPTURE_BYTES {
                continue;
            }
            retry = Retry::default();
            let bytes = previous + bytes;
            interval.reset_after(Duration::from_secs(3));
            let manager = app_clone.state::<RecordingManager>();
            let pressure = manager.reservations.lock().await.observe(&ts_path, bytes);
            let mut entries = manager.entries.lock().await;
            let Some(entry) = entries.get_mut(&sid) else {
                return;
            };
            if matches!(entry.status, RecordingStatus::Stopping) {
                continue;
            }
            if matches!(
                entry.status,
                RecordingStatus::Starting | RecordingStatus::Reconnecting
            ) {
                entry.status = RecordingStatus::Recording;
                let _ = app_clone.emit(
                    "recording:started",
                    RecordingStartedPayload {
                        stream_id: sid.clone(),
                        channel: channel.clone(),
                        platform: platform.clone(),
                    },
                );
            }
            let _ = app_clone.emit(
                "recording:progress",
                CaptureProgressPayload {
                    stream_id: sid.clone(),
                    bytes,
                },
            );
            if pressure == Pressure::Stop {
                entry.status = RecordingStatus::Stopping;
                entry.stop_reason = Some(StopReason::DiskSpace);
                drop(entries);
                let payload = RecordingIdPayload {
                    stream_id: sid.clone(),
                };
                let _ = app_clone.emit("recording:disk-stop", payload.clone());
                let _ = app_clone.emit("recording:stopping", payload);
                if let Some(pid) = child.id() {
                    kill_streamlink_pid(pid).await;
                }
            } else if pressure == Pressure::Warn && !warned {
                warned = true;
                let _ = app_clone.emit(
                    "recording:low-space",
                    RecordingIdPayload {
                        stream_id: sid.clone(),
                    },
                );
            }
        };
        drop(launch);
        let exit_code = exit_status.and_then(|s| s.code());

        let state_ref = app_clone.state::<RecordingManager>();
        let stop_reason = {
            let mut entries = state_ref.entries.lock().await;
            let Some(entry) = entries.get_mut(&sid) else {
                return;
            };
            entry.status = RecordingStatus::Stopping;
            entry.streamlink_pid = None;
            entry.stop_reason.clone().unwrap_or(StopReason::StreamEnded)
        };

        let is_user_stop = matches!(stop_reason, StopReason::UserRequested);
        let partial = is_partial_capture(&stop_reason, exit_code);
        if !partial
            && !is_user_stop
            && capture_size(&ts_path).is_ok_and(|size| size >= MIN_CAPTURE_BYTES)
        {
            let _ = app_clone.emit(
                "recording:stream-ended",
                RecordingStreamEndedPayload {
                    stream_id: sid.clone(),
                    channel: channel.clone(),
                },
            );
        }
        if is_user_stop || matches!(stop_reason, StopReason::DiskSpace) {
            // Let the OS finish tearing down the child process and releasing file handles
            // before FFmpeg opens the .ts capture for remuxing.
            #[cfg(unix)]
            let settle_delay = Duration::from_millis(500);
            #[cfg(not(unix))]
            let settle_delay = Duration::from_millis(150);
            tokio::time::sleep(settle_delay).await;
        }

        run_remux(&app_clone, sid, is_user_stop, partial).await;
        state_ref.reservations.lock().await.release(&ts_path);
    });

    Ok(())
}

fn is_partial_capture(reason: &StopReason, exit_code: Option<i32>) -> bool {
    match reason {
        StopReason::UserRequested => false,
        StopReason::DiskSpace => true,
        StopReason::StreamEnded => exit_code != Some(0),
    }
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
        if matches!(
            entry.status,
            RecordingStatus::Stopping | RecordingStatus::Remuxing
        ) {
            return Ok(());
        }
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
                RecordingStatus::Recording
                    | RecordingStatus::Starting
                    | RecordingStatus::Reconnecting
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
    folders: Option<Vec<String>>,
) -> Result<Vec<OrphanRecording>, RecordingError> {
    let mut orphans = tokio::task::spawn_blocking(move || {
        super::orphan::scan_roots(
            std::iter::once(None)
                .chain(output_dir.map(Some))
                .chain(folders.unwrap_or_default().into_iter().map(Some)),
        )
    })
    .await
    .map_err(|e| RecordingError::PathError(e.to_string()))?;

    let active_paths: std::collections::HashSet<std::path::PathBuf> = {
        let entries = state.entries.lock().await;
        entries
            .values()
            .flat_map(|e| e.parts.iter())
            .filter_map(|p| p.canonicalize().ok())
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
            elapsed: e.started_at.elapsed().as_secs(),
            quality: e.quality.clone(),
        })
        .collect())
}

#[tauri::command]
pub async fn open_recording_file(
    app: AppHandle,
    state: State<'_, RecordingManager>,
    id: String,
) -> Result<(), RecordingError> {
    use tauri_plugin_opener::OpenerExt;
    let path = state
        .recording_path(&id)
        .await
        .ok_or(RecordingError::NotRecording)?;
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<String>)
        .map_err(|e| RecordingError::SpawnFailed(e.to_string()))
}

#[tauri::command]
pub async fn delete_recording_file(
    state: State<'_, RecordingManager>,
    id: String,
) -> Result<(), RecordingError> {
    let path = {
        let results = state.results.lock().await;
        results
            .iter()
            .find(|(key, _)| key == &id)
            .map(|(_, path)| path.clone())
    }
    .ok_or(RecordingError::NotRecording)?;

    let to_delete = path.clone();
    tokio::task::spawn_blocking(move || {
        let meta = std::fs::symlink_metadata(&to_delete)
            .map_err(|e| RecordingError::SpawnFailed(e.to_string()))?;
        if !meta.is_file() {
            return Err(RecordingError::NotRecording);
        }
        trash::delete(&to_delete).map_err(|e| RecordingError::SpawnFailed(e.to_string()))
    })
    .await
    .map_err(|e| RecordingError::SpawnFailed(e.to_string()))??;

    state.results.lock().await.retain(|(key, _)| key != &id);
    Ok(())
}

#[tauri::command]
pub async fn open_recording_folder(
    app: AppHandle,
    state: State<'_, RecordingManager>,
    stream_id: String,
    output_dir: Option<String>,
) -> Result<(), RecordingError> {
    use tauri_plugin_opener::OpenerExt;
    if !stream_id.is_empty() {
        let path = state
            .recording_path(&stream_id)
            .await
            .ok_or(RecordingError::NotRecording)?;
        return app
            .opener()
            .reveal_item_in_dir(path)
            .map_err(|e| RecordingError::PathError(e.to_string()));
    }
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
                .parts
                .iter()
                .any(|p| p.canonicalize().is_ok_and(|path| path == orphan.full_path))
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
        let result =
            run_ffmpeg_remux(&app_clone, &oid, std::slice::from_ref(&ts_path), &mp4_path).await;
        app_clone
            .state::<RecordingManager>()
            .reservations
            .lock()
            .await
            .release(&ts_path);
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
            Ok(output) => notify_saved(&app_clone, oid, output, false).await,
            Err(e) => {
                notify_failure(&app_clone, oid, ts_path, e).await;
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
                    .parts
                    .iter()
                    .any(|p| p.canonicalize().is_ok_and(|path| path == orphan.full_path))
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
                    RecordingStatus::Recording
                        | RecordingStatus::Starting
                        | RecordingStatus::Reconnecting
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
        drop(entries);
        if all_done && state.orphans.lock().await.recovering.is_empty() {
            break;
        }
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

fn capture_size(path: &std::path::Path) -> std::io::Result<u64> {
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() => Ok(meta.len()),
        Ok(_) => Err(std::io::ErrorKind::InvalidData.into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(e),
    }
}

async fn run_remux(app: &AppHandle, stream_id: String, is_user_stop: bool, partial: bool) {
    let state = app.state::<RecordingManager>();

    let (ts_path, mp4_path, mut parts) = {
        let mut entries = state.entries.lock().await;
        let Some(entry) = entries.get_mut(&stream_id) else {
            return;
        };
        entry.status = RecordingStatus::Remuxing;
        (
            entry.temp_path.clone(),
            entry.output_path.clone(),
            entry.parts.clone(),
        )
    };

    let ts_size = match capture_size(&ts_path) {
        Ok(size) => size,
        Err(_) => {
            state.entries.lock().await.remove(&stream_id);
            let _ = app.emit(
                "recording:error",
                RecordingErrorPayload {
                    stream_id,
                    error: "captureRead".into(),
                },
            );
            return;
        }
    };
    let report_failure = partial && ts_size < MIN_CAPTURE_BYTES;
    if report_failure {
        let _ = app.emit(
            "recording:error",
            RecordingErrorPayload {
                stream_id: stream_id.clone(),
                error: "captureFailed".into(),
            },
        );
    }
    match classify_capture_before_remux(ts_size, is_user_stop, report_failure) {
        CaptureOutcome::ProceedToRemux => {}
        CaptureOutcome::UserCancelled => {
            if ts_size == 0 {
                let _ = std::fs::remove_file(&ts_path);
            }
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
            if ts_size == 0 {
                let _ = std::fs::remove_file(&ts_path);
            }
            let mut entries = state.entries.lock().await;
            entries.remove(&stream_id);
            let _ = app.emit(
                "recording:error",
                RecordingErrorPayload {
                    stream_id: stream_id.clone(),
                    error: "captureEmpty".into(),
                },
            );
            return;
        }
        CaptureOutcome::AlreadyReportedError => {
            if ts_size == 0 {
                let _ = std::fs::remove_file(&ts_path);
            }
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

    parts.retain(|path| {
        path == &ts_path || capture_size(path).is_ok_and(|n| n >= MIN_CAPTURE_BYTES)
    });
    match run_ffmpeg_remux(app, &stream_id, &parts, &mp4_path).await {
        Ok(output) => {
            for ts_path in parts {
                for i in 0..5 {
                    if std::fs::remove_file(&ts_path).is_ok() {
                        break;
                    }
                    if i == 4 {
                        eprintln!("Failed to remove temporary .ts file after retries");
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                }
            }
            let mut entries = state.entries.lock().await;
            entries.remove(&stream_id);
            drop(entries);
            notify_saved(app, stream_id, output, partial).await;
        }
        Err(error) if parts.len() > 1 => {
            eprintln!(
                "Recording join failed ({} segments), saving separately: {error}",
                parts.len()
            );
            let mut results = Vec::new();
            for part in &parts {
                let result = run_ffmpeg_remux(
                    app,
                    &stream_id,
                    std::slice::from_ref(part),
                    &final_path(part),
                )
                .await;
                if result.is_ok() {
                    let _ = fs::remove_file(part);
                }
                state.reservations.lock().await.release(part);
                results.push(result);
            }
            state.entries.lock().await.remove(&stream_id);
            let _ = app.emit(
                "recording:separate",
                RecordingIdPayload {
                    stream_id: stream_id.clone(),
                },
            );
            for (part, result) in parts.into_iter().zip(results) {
                match result {
                    Ok(output) => notify_saved(app, stream_id.clone(), output, partial).await,
                    Err(error) => notify_failure(app, stream_id.clone(), part, error).await,
                }
            }
        }
        Err(e) => {
            let mut entries = state.entries.lock().await;
            entries.remove(&stream_id);
            drop(entries);
            notify_failure(app, stream_id, ts_path, e).await;
        }
    }
}

#[derive(Debug)]
struct PublishedRecording {
    path: std::path::PathBuf,
    size_bytes: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedPayload {
    stream_id: String,
    result_id: String,
    filename: String,
    size_bytes: u64,
    partial: bool,
}

async fn remember_file(app: &AppHandle, path: std::path::PathBuf) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let state = app.state::<RecordingManager>();
    let mut results = state.results.lock().await;
    // Toast actions may only reveal recent files known to the backend.
    if results.len() >= 64 {
        results.pop_front();
    }
    results.push_back((id.clone(), path));
    id
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RemuxFailedPayload {
    stream_id: String,
    result_id: String,
    error: String,
}

async fn notify_failure(
    app: &AppHandle,
    stream_id: String,
    path: std::path::PathBuf,
    error: RecordingError,
) {
    let result_id = remember_file(app, path).await;
    let _ = app.emit(
        "recording:remux-failed",
        RemuxFailedPayload {
            stream_id,
            result_id,
            error: error.to_string(),
        },
    );
}

async fn notify_saved(
    app: &AppHandle,
    stream_id: String,
    output: PublishedRecording,
    partial: bool,
) {
    let filename = output
        .path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let result_id = remember_file(app, output.path).await;
    let _ = app.emit(
        "recording:remux-finished",
        SavedPayload {
            stream_id,
            result_id,
            filename,
            size_bytes: output.size_bytes,
            partial,
        },
    );
}

async fn run_ffmpeg_remux(
    app: &AppHandle,
    stream_id: &str,
    parts: &[std::path::PathBuf],
    mp4_path: &std::path::Path,
) -> Result<PublishedRecording, RecordingError> {
    let ts_path = &parts[0];
    let ts_size = parts
        .iter()
        .try_fold(0u64, |total, path| {
            capture_size(path).map(|n| total.saturating_add(n))
        })
        .map_err(|e| RecordingError::PathError(e.to_string()))?;
    let manager = app.state::<RecordingManager>();
    manager
        .reservations
        .lock()
        .await
        .reserve_remux(ts_path, ts_size)?;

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
    let join = if parts.len() > 1 {
        Some(super::join::Join::prepare(&ffmpeg_exe, parts).await?)
    } else {
        None
    };
    let mut args = match &join {
        Some(plan) => plan.args(&temporary),
        None => ffmpeg_remux_args(ts_path, &temporary),
    };
    super::join::guard_truncated_tail(&ffmpeg_exe, parts.last().unwrap(), join.as_ref(), &mut args)
        .await;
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
                                manager
                                    .reservations
                                    .lock()
                                    .await
                                    .progress(ts_path, ts_size.saturating_sub(bytes));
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
                        if let Some(plan) = &join {
                            plan.validate(&ffmpeg_exe, &temporary).await?;
                        }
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
) -> Result<PublishedRecording, RecordingError> {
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
            Ok(()) => {
                return Ok(PublishedRecording {
                    path: candidate,
                    size_bytes: size,
                })
            }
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
    fn incomplete_capture_warns_unless_stop_was_requested() {
        // Arrange
        let interrupted = None;
        // Act
        let partial = is_partial_capture(&StopReason::StreamEnded, interrupted);
        let stopped = is_partial_capture(&StopReason::UserRequested, interrupted);
        let complete = is_partial_capture(&StopReason::StreamEnded, Some(0));
        let disk = is_partial_capture(&StopReason::DiskSpace, Some(0));
        // Assert
        assert!(partial && disk);
        assert!(!stopped && !complete);
    }

    #[test]
    fn unreadable_capture_is_not_classified_as_empty() {
        // Arrange
        let dir = tempfile::tempdir().unwrap();
        // Act
        let result = capture_size(dir.path());
        // Assert
        assert!(result.is_err());
        assert_eq!(capture_size(&dir.path().join("missing.ts")).unwrap(), 0);
    }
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
        let saved = publish_remux(temporary, &destination).unwrap();
        assert_eq!(
            saved.path,
            directory.path().join("recording-recovered-2.mp4")
        );
        assert_eq!(saved.size_bytes, 9);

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
