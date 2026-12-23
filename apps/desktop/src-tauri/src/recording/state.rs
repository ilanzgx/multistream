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

#[derive(Clone, PartialEq)]
pub struct RecordedFile {
    pub path: PathBuf,
    identity: (u64, u64),
    size: u64,
    modified: std::time::SystemTime,
}

impl RecordedFile {
    pub fn capture(path: PathBuf) -> Option<Self> {
        if !path.symlink_metadata().ok()?.is_file() {
            return None;
        }
        let path = path.canonicalize().ok()?;
        let file = std::fs::File::open(&path).ok()?;
        let metadata = file.metadata().ok()?;
        #[cfg(unix)]
        let identity = {
            use std::os::unix::fs::MetadataExt;
            (metadata.dev(), metadata.ino())
        };
        #[cfg(windows)]
        let identity = {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::GetFileInformationByHandle;
            let mut info = std::mem::MaybeUninit::uninit();
            // The file owns the handle throughout the call. Success initializes the output.
            let info = unsafe {
                if GetFileInformationByHandle(file.as_raw_handle() as _, info.as_mut_ptr()) == 0 {
                    return None;
                }
                info.assume_init()
            };
            (
                u64::from(info.dwVolumeSerialNumber),
                (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
            )
        };
        Some(Self {
            path,
            identity,
            size: metadata.len(),
            modified: metadata.modified().ok()?,
        })
    }

    pub fn verified_path(self) -> Option<PathBuf> {
        (Self::capture(self.path.clone())? == self).then_some(self.path)
    }
}

pub struct RecordingManager {
    pub results: Mutex<std::collections::VecDeque<(String, RecordedFile)>>,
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
            .map(|(_, file)| file.clone());
        if let Some(file) = saved {
            let path = tokio::task::spawn_blocking(move || file.verified_path())
                .await
                .ok()??;
            return matches!(path.extension()?.to_str()?, "mp4" | "ts").then_some(path);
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

    #[test]
    fn rejects_replacement_even_with_matching_size_and_timestamp() {
        // Arrange
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("video.mp4");
        std::fs::write(&path, [1]).unwrap();
        let original = RecordedFile::capture(path.clone()).unwrap();

        // Act
        std::fs::rename(&path, dir.path().join("moved.mp4")).unwrap();
        std::fs::write(&path, [2]).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(original.modified)
            .unwrap();

        // Assert
        assert!(original.verified_path().is_none());
        assert_eq!(std::fs::read(path).unwrap(), [2]);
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
        state.results.lock().await.extend([
            ("saved".into(), RecordedFile::capture(file.clone()).unwrap()),
            ("invalid".into(), RecordedFile::capture(other).unwrap()),
        ]);
        // Act
        let saved = state.recording_path("saved").await;
        let invalid = state.recording_path("invalid").await;
        let arbitrary = state.recording_path(file.to_str().unwrap()).await;
        // Assert
        assert_eq!(saved, file.canonicalize().ok());
        assert!(invalid.is_none());
        assert!(arbitrary.is_none());
    }
}
