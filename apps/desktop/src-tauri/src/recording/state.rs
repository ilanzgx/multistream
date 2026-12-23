use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use std::time::Instant;

use serde::Serialize;

use tokio::sync::Mutex;

use super::orphan::OrphanRecording;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RecordingStatus {
    Starting,
    Reconnecting,
    Recording,
    Stopping,
    Remuxing,
}

#[derive(Debug, Clone)]
pub enum StopReason {
    UserRequested,
    StreamEnded,
    DiskSpace,
}

#[derive(Debug)]
pub struct RecordingEntry {
    pub stream_id: String,
    pub platform: String,
    pub channel: String,
    pub status: RecordingStatus,
    pub parts: Vec<PathBuf>,
    pub temp_path: PathBuf,
    pub output_path: PathBuf,
    pub started_at: Instant,
    pub quality: String,
    pub streamlink_pid: Option<u32>,
    pub stop_reason: Option<StopReason>,
}

#[derive(Default)]
pub struct OrphanState {
    pub records: Vec<OrphanRecording>,
    pub recovering: HashSet<PathBuf>,
}

pub struct RecordingManager {
    pub results: Mutex<std::collections::VecDeque<(String, PathBuf)>>,
    pub reservations: Mutex<super::disk::Reservations>,
    pub entries: Mutex<HashMap<String, RecordingEntry>>,
    pub orphans: Mutex<OrphanState>,
}

impl RecordingManager {
    pub fn new() -> Self {
        Self {
            results: Mutex::default(),
            reservations: Mutex::default(),
            entries: Mutex::new(HashMap::new()),
            orphans: Mutex::new(OrphanState::default()),
        }
    }
}

impl RecordingManager {
    pub async fn recording_path(&self, id: &str) -> Option<PathBuf> {
        let saved = self
            .results
            .lock()
            .await
            .iter()
            .find(|(key, _)| key == id)
            .map(|(_, path)| path.clone());
        if let Some(path) = saved {
            if !matches!(path.extension()?.to_str()?, "mp4" | "ts")
                || !tokio::fs::symlink_metadata(&path).await.ok()?.is_file()
            {
                return None;
            }
            return Some(path);
        }
        let orphan = {
            let guard = self.orphans.lock().await;
            guard
                .records
                .iter()
                .find(|o| o.id == id && !guard.recovering.contains(&o.full_path))
                .cloned()?
        };
        orphan.revalidate().ok()?;
        Some(orphan.full_path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn resolves_incomplete_files_until_recovery_starts() {
        // Arrange
        let state = RecordingManager::new();
        let dir = tempfile::tempdir().unwrap();
        let month = dir.path().join("2026").join("12");
        std::fs::create_dir_all(&month).unwrap();
        let file = month.join("kick_test_2026-12-22_10-00-00.ts");
        std::fs::write(&file, [1]).unwrap();
        let records =
            crate::recording::orphan::scan_orphans(Some(dir.path().to_string_lossy().into_owned()));
        let id = records[0].id.clone();
        state.orphans.lock().await.records = records;
        // Act
        let found = state.recording_path(&id).await;
        state
            .orphans
            .lock()
            .await
            .recovering
            .insert(file.canonicalize().unwrap());
        let recovering = state.recording_path(&id).await;
        // Assert
        assert_eq!(found, Some(file.canonicalize().unwrap()));
        assert!(recovering.is_none());
    }

    #[tokio::test]
    async fn resolves_only_registered_media_files() {
        // Arrange
        let state = RecordingManager::new();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("video.mp4");
        let other = dir.path().join("other.exe");
        std::fs::write(&file, []).unwrap();
        std::fs::write(&other, []).unwrap();
        state
            .results
            .lock()
            .await
            .extend([("saved".into(), file.clone()), ("invalid".into(), other)]);
        // Act
        let saved = state.recording_path("saved").await;
        let invalid = state.recording_path("invalid").await;
        let arbitrary = state.recording_path(file.to_str().unwrap()).await;
        // Assert
        assert_eq!(saved, Some(file));
        assert!(invalid.is_none());
        assert!(arbitrary.is_none());
    }
}
