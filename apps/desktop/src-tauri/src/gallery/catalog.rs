use chrono::{Local, NaiveDateTime};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::PathBuf,
    time::SystemTime,
};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub name: String,
    pub result_id: Option<String>,
    pub renamed: bool,
    pub channel: String,
    pub platform: String,
    pub video: bool,
    pub date: i64,
    pub size: u64,
    #[serde(skip)]
    pub path: PathBuf,
    #[serde(skip)]
    modified: SystemTime,
    #[serde(skip)]
    pub original: String,
}

#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Library {
    pub folders: Vec<PathBuf>,
    pub aliases: HashMap<PathBuf, String>,
}

#[derive(Default)]
pub struct Catalog {
    pub files: HashMap<String, Item>,
    pub unavailable: Vec<PathBuf>,
    pub folders: Vec<PathBuf>,
}

fn info(name: &str, video: bool) -> Option<(&str, &str, i64)> {
    let stem = name.rsplit_once('.')?.0;
    let start = stem.rmatch_indices('_').find_map(|(i, _)| {
        let stamp = stem.get(i + 1..i + 20)?;
        let time = NaiveDateTime::parse_from_str(stamp, "%Y-%m-%d_%H-%M-%S").ok()?;
        Some((
            i,
            time.and_local_timezone(Local)
                .earliest()?
                .timestamp_millis(),
        ))
    })?;
    let prefix = &stem[..start.0];
    let (platform, channel) = if video {
        prefix.split_once('_')?
    } else {
        let (ch, p) = prefix.rsplit_once('_')?;
        (p, ch)
    };
    if channel.is_empty() || !matches!(platform, "twitch" | "kick" | "youtube" | "custom") {
        return None;
    }
    Some((platform, channel, start.1))
}

impl Item {
    pub(super) fn cache_key(&self) -> String {
        use sha2::{Digest, Sha256};
        let mut hasher = Sha256::new();
        hasher.update(b"v2|");
        hasher.update(self.path.to_string_lossy().as_bytes());
        hasher.update(b"|");
        hasher.update(self.size.to_le_bytes());
        hasher.update(b"|");
        if let Ok(dur) = self.modified.duration_since(std::time::UNIX_EPOCH) {
            hasher.update(dur.as_secs().to_le_bytes());
            hasher.update(dur.subsec_nanos().to_le_bytes());
        }
        format!("{:x}", hasher.finalize())
    }

    pub fn verify(&self) -> Result<(), String> {
        let meta = fs::symlink_metadata(&self.path).map_err(|e| e.to_string())?;
        if !meta.is_file()
            || meta.len() != self.size
            || meta.modified().ok() != Some(self.modified)
            || self.path.canonicalize().ok().as_ref() != Some(&self.path)
        {
            return Err("changed".into());
        }
        Ok(())
    }
}

impl Catalog {
    pub fn scan(roots: Vec<PathBuf>, library: &Library, old: &Catalog) -> Self {
        let mut next = Self {
            folders: library.folders.clone(),
            ..Default::default()
        };
        let previous: HashMap<_, _> = old.files.values().map(|item| (&item.path, item)).collect();
        let mut visited = HashSet::new();
        let mut pending: Vec<_> = roots
            .into_iter()
            .chain(library.folders.iter().cloned())
            .map(|p| (p, 0))
            .collect();
        while let Some((path, depth)) = pending.pop() {
            let Ok(dir) = path.canonicalize() else {
                next.unavailable.push(path);
                continue;
            };
            if !visited.insert(dir.clone()) {
                continue;
            }
            let Ok(list) = fs::read_dir(&dir) else {
                next.unavailable.push(path);
                continue;
            };
            for entry in list.flatten() {
                let path = entry.path();
                let Ok(kind) = entry.file_type() else {
                    continue;
                };
                if kind.is_symlink() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                if kind.is_dir()
                    && depth < 2
                    && matches!(name.len(), 2 | 4)
                    && name.bytes().all(|c| c.is_ascii_digit())
                    && path.canonicalize().ok().as_ref() == Some(&path)
                {
                    pending.push((path, depth + 1));
                    continue;
                }
                if !kind.is_file() || name.starts_with('.') {
                    continue;
                }
                let video = name.ends_with(".mp4");
                if !video && !name.ends_with(".png") {
                    continue;
                }
                let original = library.aliases.get(&path).unwrap_or(&name);
                let Some((platform, channel, date)) = info(original, video) else {
                    continue;
                };
                let Ok(meta) = entry.metadata() else { continue };
                let Ok(modified) = meta.modified() else {
                    continue;
                };
                let id = previous
                    .get(&path)
                    .filter(|i| i.modified == modified && i.size == meta.len())
                    .map(|i| i.id.clone())
                    .unwrap_or_else(|| Uuid::new_v4().to_string());
                let item = Item {
                    id: id.clone(),
                    result_id: None,
                    renamed: original != &name,
                    channel: channel.into(),
                    platform: platform.into(),
                    date,
                    video,
                    size: meta.len(),
                    modified,
                    original: original.clone(),
                    name,
                    path,
                };
                next.files.insert(id, item);
            }
        }
        next
    }
    pub fn page(&self, q: Query) -> Page {
        let term = q.search.trim().to_lowercase();
        let mut files: Vec<_> = self
            .files
            .values()
            .filter(|i| {
                (q.platform.is_empty() || q.platform == i.platform)
                    && q.from.map_or(true, |t| i.date >= t)
                    && q.until.map_or(true, |t| i.date < t)
                    && q.min.map_or(true, |n| i.size >= n)
                    && q.max.map_or(true, |n| i.size < n)
                    && (term.is_empty()
                        || [&i.name, &i.platform, &i.channel, &i.original]
                            .iter()
                            .any(|s| s.to_lowercase().contains(&term)))
            })
            .collect();
        let all = files.len();
        let videos = files.iter().filter(|i| i.video).count();
        files.retain(|i| match q.kind.as_str() {
            "images" => !i.video,
            "videos" => i.video,
            _ => true,
        });
        files.sort_unstable_by(|a, b| {
            match q.order.as_str() {
                "oldest" => a.date.cmp(&b.date),
                "largest" => b.size.cmp(&a.size),
                "smallest" => a.size.cmp(&b.size),
                "az" => a.channel.cmp(&b.channel),
                "za" => b.channel.cmp(&a.channel),
                _ => b.date.cmp(&a.date),
            }
            .then_with(|| b.date.cmp(&a.date))
            .then_with(|| a.path.cmp(&b.path))
        });
        let total = files.len();
        let bytes = files.iter().map(|i| i.size).sum();
        let page = q.page.clamp(1, total.div_ceil(12).max(1));
        let items = files
            .into_iter()
            .skip((page - 1) * 12)
            .take(12)
            .cloned()
            .collect();
        Page {
            items,
            all,
            videos,
            total,
            bytes,
            page,
            folders: self.folders.clone(),
            unavailable: self.unavailable.clone(),
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Query {
    pub page: usize,
    pub kind: String,
    pub search: String,
    pub platform: String,
    pub order: String,
    pub from: Option<i64>,
    pub until: Option<i64>,
    pub min: Option<u64>,
    pub max: Option<u64>,
}

#[derive(Serialize)]
pub struct Page {
    pub items: Vec<Item>,
    pub all: usize,
    pub videos: usize,
    pub total: usize,
    pub bytes: u64,
    pub page: usize,
    pub folders: Vec<PathBuf>,
    pub unavailable: Vec<PathBuf>,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_before_paging_and_ignores_temporary_files() {
        // Arrange
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        for n in 0..15 {
            fs::write(
                root.join(format!("name_{n}_kick_2026-12-21_11-00-{n:02}.png")),
                [1],
            )
            .unwrap();
        }
        for f in [
            "twitch_a_b_2026-12-20_10-00-00-recovered.mp4",
            "test.ts",
            ".multistream-remux-x.mp4",
            "private.png",
        ] {
            fs::write(root.join(f), [1]).unwrap();
        }
        // Act
        let catalog = Catalog::scan(
            vec![root.clone(), root],
            &Library::default(),
            &Catalog::default(),
        );
        let first = catalog.page(Query::default());
        let last = catalog.page(Query {
            page: 12,
            kind: "images".into(),
            ..Default::default()
        });
        let video = catalog.page(Query {
            search: "A_B".into(),
            ..Default::default()
        });
        // Assert
        assert_eq!((first.total, first.items.len(), first.videos), (16, 12, 1));
        assert_eq!(first.items[0].channel, "name_14");
        assert_eq!((last.page, last.items.len()), (2, 3));
        assert_eq!(video.items[0].channel, "a_b");
    }
    #[test]
    #[ignore = "local gallery load profile"]
    fn profile_gallery() {
        // Arrange
        let tmp = tempfile::tempdir().unwrap();
        let mut count = 0;
        for n in [100, 1000, 5000, 10000] {
            for i in count..n {
                fs::write(
                    tmp.path()
                        .join(format!("test_{i}_kick_2026-12-21_10-00-00.png")),
                    [1],
                )
                .unwrap();
            }
            count = n;
            // Act
            let start = std::time::Instant::now();
            let catalog = Catalog::scan(
                vec![tmp.path().to_owned()],
                &Library::default(),
                &Catalog::default(),
            );
            let scan = start.elapsed();
            let page = catalog.page(Query {
                page: 5,
                ..Default::default()
            });
            // Assert
            eprintln!(
                "Gallery {n}: scan {scan:?}, page {:?}",
                start.elapsed() - scan
            );
            assert_eq!(page.total, n);
            assert_eq!(page.items.len(), 12);
        }
    }
}
