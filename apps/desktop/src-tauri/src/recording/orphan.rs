use std::{
    fs, io,
    path::{Path, PathBuf},
};

use chrono::{Datelike, NaiveDateTime};

use serde::Serialize;
use uuid::Uuid;

use super::paths::orphan_scan_root;
use super::validation::{validate_channel, validate_platform};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanRecording {
    pub id: String,
    pub channel: String,
    pub filename: String,
    pub size_bytes: u64,
    pub is_recovering: bool,
    pub full_path: PathBuf,
    #[serde(skip)]
    root: PathBuf,
}

#[cfg(test)]
pub fn scan_orphans(base_dir: Option<String>) -> Vec<OrphanRecording> {
    scan_roots([base_dir])
}

pub fn scan_roots(dirs: impl IntoIterator<Item = Option<String>>) -> Vec<OrphanRecording> {
    let mut visited = std::collections::HashSet::new();
    dirs.into_iter()
        .filter_map(orphan_scan_root)
        .filter_map(|path| path.canonicalize().ok())
        .filter(|path| visited.insert(path.clone()))
        .flat_map(scan_root)
        .collect()
}

fn scan_root(root: PathBuf) -> Vec<OrphanRecording> {
    directories(&root)
        .filter(|year| archive_directory_number(year, 4).is_some())
        .flat_map(|year| directories(&year))
        .filter(|month| archive_directory_number(month, 2).is_some_and(|n| (1..=12).contains(&n)))
        .flat_map(|month| entries(&month))
        .filter_map(|path| {
            let channel = recording_channel(path.strip_prefix(&root).ok()?)?.to_owned();
            let metadata = fs::symlink_metadata(&path).ok()?;
            if !metadata.is_file() || is_link(&metadata) {
                return None;
            }
            Some(OrphanRecording {
                id: Uuid::new_v4().to_string(),
                channel,
                filename: path.file_name()?.to_str()?.to_owned(),
                size_bytes: metadata.len(),
                is_recovering: false,
                full_path: path,
                root: root.clone(),
            })
        })
        .collect()
}

impl OrphanRecording {
    pub fn revalidate(&self) -> io::Result<()> {
        let year = self.full_path.parent().and_then(Path::parent);
        let month = self.full_path.parent();
        for directory in [Some(self.root.as_path()), year, month]
            .into_iter()
            .flatten()
        {
            let metadata = fs::symlink_metadata(directory)?;
            if !metadata.is_dir() || is_link(&metadata) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Invalid recording directory",
                ));
            }
        }
        let metadata = fs::symlink_metadata(&self.full_path)?;
        if !metadata.is_file()
            || is_link(&metadata)
            || self.full_path.canonicalize()? != self.full_path
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid recording file",
            ));
        }
        Ok(())
    }
}

fn entries(path: &Path) -> impl Iterator<Item = PathBuf> + 'static {
    fs::read_dir(path)
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
}

fn directories(path: &Path) -> impl Iterator<Item = PathBuf> + 'static {
    entries(path).filter(|entry| {
        fs::symlink_metadata(entry).is_ok_and(|metadata| metadata.is_dir() && !is_link(&metadata))
    })
}

fn archive_directory_number(path: &Path, digits: usize) -> Option<u32> {
    let name = path.file_name()?.to_str()?;
    if name.len() != digits || !name.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    name.parse().ok()
}

fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    metadata.is_symlink()
}

fn recording_channel(path: &Path) -> Option<&str> {
    let mut parts = path.iter().map(|part| part.to_str());
    let year = parts.next()??;
    let month = parts.next()??;
    let filename = parts.next()??;
    if parts.next().is_some() || year.len() != 4 || month.len() != 2 {
        return None;
    }
    let (platform, rest) = filename.strip_suffix(".ts")?.split_once('_')?;
    let (prefix, time) = rest.rsplit_once('_')?;
    let (channel, date) = prefix.rsplit_once('_')?;
    validate_platform(platform).ok()?;
    validate_channel(channel).ok()?;
    let timestamp = format!("{date}_{time}");
    let recorded = NaiveDateTime::parse_from_str(&timestamp, "%Y-%m-%d_%H-%M-%S").ok()?;
    if recorded.format("%Y-%m-%d_%H-%M-%S").to_string() != timestamp
        || recorded.year() != year.parse::<i32>().ok()?
        || recorded.month() != month.parse::<u32>().ok()?
    {
        return None;
    }
    Some(channel)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_files_and_archive_directories() {
        // Arrange
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        let external = tempfile::tempdir().unwrap();
        let month = root.path().join("2026/11");
        fs::create_dir_all(&month).unwrap();
        let source = external.path().join("source.ts");
        fs::write(&source, b"external").unwrap();
        symlink(&source, month.join("twitch_name_2026-11-30_10-00-00.ts")).unwrap();
        fs::write(
            external.path().join("twitch_name_2026-12-01_10-00-00.ts"),
            b"external",
        )
        .unwrap();
        symlink(external.path(), root.path().join("2026/12")).unwrap();

        // Act
        let records = scan_orphans(Some(root.path().display().to_string()));

        // Assert
        assert!(records.is_empty());
    }

    #[test]
    fn scans_distinct_archives_once_even_when_one_is_missing() {
        // Arrange
        let dir = tempfile::tempdir().unwrap();
        for folder in ["global", "rule"] {
            let month = dir.path().join(folder).join("2026/11");
            fs::create_dir_all(&month).unwrap();
            fs::write(month.join("twitch_name_2026-11-30_10-00-00.ts"), b"data").unwrap();
        }
        let roots = ["global", "missing", "rule", "rule/."]
            .map(|p| Some(dir.path().join(p).display().to_string()));
        // Act
        let records = scan_roots(roots);
        // Assert
        assert_eq!(records.len(), 2);
        assert_ne!(records[0].full_path, records[1].full_path);
        assert!(records.iter().all(|r| r.revalidate().is_ok()));
    }

    #[test]
    fn scans_only_matching_recordings_in_the_archive_layout() {
        // Arrange
        let root = tempfile::tempdir().unwrap();
        let month = root.path().join("2026/11");
        fs::create_dir_all(&month).unwrap();
        let matching = month.join("twitch_name_with_underscores_2026-11-30_10-00-00.ts");
        for path in [
            matching.clone(),
            matching.with_extension("mp4"),
            month.join("source.ts"),
            month.join("kick_name_2026-11-31_10-00-00.ts"),
            month.join("kick_name_2026-12-01_10-00-00.ts"),
            root.path().join("kick_name_2026-11-30_10-00-00.ts"),
        ] {
            fs::write(path, b"fixture").unwrap();
        }

        // Act
        let records = scan_orphans(Some(root.path().display().to_string()));

        // Assert
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].channel, "name_with_underscores");
        assert!(records[0].revalidate().is_ok());
    }
}
