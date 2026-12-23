use super::media::Preview;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
    time::SystemTime,
};
use tauri::{AppHandle, Manager};

const MAX_CACHE_BYTES: u64 = 100 * 1024 * 1024;
const TARGET_CACHE_BYTES: u64 = 80 * 1024 * 1024;
const PRUNE_EVERY_WRITES: usize = 48;

static WRITES: AtomicUsize = AtomicUsize::new(0);

pub(super) fn dir(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_cache_dir()
        .ok()
        .map(|base| base.join("gallery-thumbnails"))
}

pub(super) fn get(dir: &Path, key: &str) -> Option<Preview> {
    let data = fs::read(dir.join(format!("{key}.json"))).ok()?;
    serde_json::from_slice(&data).ok()
}

pub(super) fn put(dir: &Path, key: &str, preview: &Preview) {
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    let dest = dir.join(format!("{key}.json"));
    let Ok(mut tmp) = tempfile::NamedTempFile::new_in(dir) else {
        return;
    };
    if serde_json::to_writer(&mut tmp, preview).is_err() || tmp.persist(&dest).is_err() {
        return;
    }
    if WRITES.fetch_add(1, Ordering::Relaxed) % PRUNE_EVERY_WRITES == 0 {
        prune(dir, MAX_CACHE_BYTES, TARGET_CACHE_BYTES);
    }
}

fn prune(dir: &Path, max_bytes: u64, target_bytes: u64) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total: u64 = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let len = meta.len();
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        total = total.saturating_add(len);
        files.push((path, len, modified));
    }
    if total <= max_bytes {
        return;
    }
    files.sort_by_key(|(_, _, modified)| *modified);
    for (path, len, _) in files {
        if total <= target_bytes {
            break;
        }
        if fs::remove_file(path).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_and_reads_cached_preview() {
        // Arrange
        let tmp = tempfile::tempdir().unwrap();
        let preview = Preview {
            image: Some("data:image/jpeg;base64,abc".into()),
            duration: Some("00:01:23".into()),
            resolution: Some("1920 × 1080".into()),
            fps: Some("60".into()),
            video: Some("h264".into()),
            audio: Some("aac".into()),
        };

        // Act
        put(tmp.path(), "sample_key", &preview);
        let loaded = get(tmp.path(), "sample_key");

        // Assert
        let loaded = loaded.expect("cached preview should be readable");
        assert_eq!(loaded.image.as_deref(), Some("data:image/jpeg;base64,abc"));
        assert_eq!(loaded.duration.as_deref(), Some("00:01:23"));
    }

    #[test]
    fn ignores_corrupted_cache_file() {
        // Arrange
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("broken.json"), b"{not valid json").unwrap();

        // Act
        let loaded = get(tmp.path(), "broken");

        // Assert
        assert!(loaded.is_none());
    }

    #[test]
    fn prunes_oldest_entries_when_over_budget() {
        // Arrange
        let tmp = tempfile::tempdir().unwrap();
        for i in 0..4 {
            let p = tmp.path().join(format!("item_{i}.json"));
            fs::write(&p, vec![b'a'; 100]).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(15));
        }

        // Act
        prune(tmp.path(), 250, 200);

        // Assert
        let remaining: Vec<_> = fs::read_dir(tmp.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(remaining.len(), 2);
        assert!(remaining.contains(&"item_2.json".to_string()));
        assert!(remaining.contains(&"item_3.json".to_string()));
    }
}
