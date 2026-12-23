mod cache;
mod catalog;
pub mod media;

use catalog::{Catalog, Item, Library, Page, Query};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;

#[derive(Default)]
pub struct Gallery {
    catalog: Mutex<Arc<Catalog>>,
    writes: Mutex<()>,
}

impl Gallery {
    async fn item(&self, id: &str) -> Result<Item, String> {
        let item = self
            .catalog
            .lock()
            .await
            .files
            .get(id)
            .cloned()
            .ok_or("missing")?;
        tokio::task::spawn_blocking(move || {
            item.verify()?;
            Ok(item)
        })
        .await
        .map_err(|e| e.to_string())?
    }
}
fn config(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("gallery.json"))
}
fn read(path: &Path) -> Result<Library, String> {
    match fs::read(path) {
        Ok(data) => serde_json::from_slice(&data).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Library::default()),
        Err(e) => Err(e.to_string()),
    }
}
fn write(path: &Path, library: &Library) -> Result<(), String> {
    let dir = path.parent().ok_or("directory")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut tmp, library).map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn gallery_page(
    app: AppHandle,
    state: State<'_, Gallery>,
    query: Query,
    roots: Option<Vec<PathBuf>>,
) -> Result<Page, String> {
    if let Some(roots) = roots {
        let _guard = state.writes.lock().await;
        let path = config(&app)?;
        let previous = state.catalog.lock().await.clone();
        let results = app
            .state::<crate::recording::RecordingManager>()
            .results
            .lock()
            .await
            .clone();
        let next = tokio::task::spawn_blocking(move || {
            let library = read(&path)?;
            let mut dirs: Vec<_> = [dirs::picture_dir(), dirs::video_dir()]
                .into_iter()
                .flatten()
                .map(|dir| dir.join("Multistream"))
                .filter(|d| d.exists())
                .collect();
            dirs.extend(roots.into_iter().filter(|d| {
                d.is_absolute()
                    && d.file_name()
                        .is_some_and(|n| n.eq_ignore_ascii_case("Multistream"))
            }));
            let mut catalog = Catalog::scan(dirs, &library, &previous);
            let saved: std::collections::HashMap<_, _> = results
                .into_iter()
                .filter_map(|(id, path)| Some((path.canonicalize().ok()?, id)))
                .collect();
            for item in catalog.files.values_mut().filter(|entry| entry.video) {
                item.result_id = saved.get(&item.path).cloned();
            }
            Ok::<_, String>(catalog)
        })
        .await
        .map_err(|e| e.to_string())??;
        *state.catalog.lock().await = Arc::new(next);
    }
    let snapshot = state.catalog.lock().await.clone();
    tokio::task::spawn_blocking(move || snapshot.page(query))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn gallery_folder(
    app: AppHandle,
    state: State<'_, Gallery>,
    remove: Option<PathBuf>,
) -> Result<(), String> {
    let picked = if remove.is_none() {
        let dialog = app.dialog().file();
        let Some(path) = tokio::task::spawn_blocking(move || dialog.blocking_pick_folder())
            .await
            .map_err(|e| e.to_string())?
        else {
            return Ok(());
        };
        Some(path.into_path().map_err(|e| e.to_string())?)
    } else {
        None
    };
    let _guard = state.writes.lock().await;
    let path = config(&app)?;
    let mut data = read(&path)?;
    if let Some(folder) = picked {
        if !data.folders.contains(&folder) {
            data.folders.push(folder)
        }
    } else {
        data.folders.retain(|f| Some(f) != remove.as_ref())
    }
    write(&path, &data)
}

fn rename(path: &Path, item: &Item, stem: &str) -> Result<PathBuf, String> {
    rename_with(path, item, stem, |source| fs::remove_file(source))
}

fn rename_with(
    path: &Path,
    item: &Item,
    stem: &str,
    remove_source: impl FnOnce(&Path) -> std::io::Result<()>,
) -> Result<PathBuf, String> {
    let stem = stem.trim();
    if stem.is_empty()
        || stem.starts_with('.')
        || stem.ends_with('.')
        || stem
            .chars()
            .any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c))
    {
        return Err("invalid".into());
    }
    let dest = item
        .path
        .with_file_name(format!("{stem}.{}", if item.video { "mp4" } else { "png" }));
    if dest == item.path {
        return Ok(dest);
    }
    let previous = read(path)?;
    let mut data = previous.clone();
    data.aliases.remove(&item.path);
    data.aliases.insert(dest.clone(), item.original.clone());
    // Never replace an existing destination, even if it appears during the rename.
    fs::hard_link(&item.path, &dest).map_err(|e| e.to_string())?;
    if let Err(e) = write(path, &data) {
        let _ = fs::remove_file(&dest);
        return Err(e);
    }
    if let Err(e) = remove_source(&item.path) {
        let _ = fs::remove_file(&dest);
        let _ = write(path, &previous);
        return Err(e.to_string());
    }
    Ok(dest)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Open,
    Reveal,
    Path,
    Rename,
    Trash,
}

#[tauri::command]
pub async fn gallery_action(
    app: AppHandle,
    state: State<'_, Gallery>,
    action: Action,
    id: String,
    name: Option<String>,
) -> Result<String, String> {
    let _guard = state.writes.lock().await;
    let item = state.item(&id).await?;
    let mut path = item.path.clone();
    match action {
        Action::Open => app
            .opener()
            .open_path(
                dunce::simplified(&path).to_string_lossy().into_owned(),
                None::<String>,
            )
            .map_err(|e| e.to_string())?,
        Action::Reveal => app
            .opener()
            .reveal_item_in_dir(&path)
            .map_err(|e| e.to_string())?,
        Action::Path => {}
        Action::Rename | Action::Trash => {
            let config = config(&app)?;
            let result_id = item.result_id.clone();
            let result = tokio::task::spawn_blocking(move || {
                item.verify()?;
                if matches!(action, Action::Rename) {
                    return rename(&config, &item, &name.ok_or("name")?).map(Some);
                }
                trash::delete(&item.path).map_err(|e| e.to_string())?;
                if let Ok(mut data) = read(&config) {
                    if data.aliases.remove(&item.path).is_some() {
                        write(&config, &data)?;
                    }
                }
                Ok(None)
            })
            .await
            .map_err(|e| e.to_string())??;
            if let Some(id) = result_id {
                let manager = app.state::<crate::recording::RecordingManager>();
                let mut results = manager.results.lock().await;
                if let Some(new) = &result {
                    if let Some((_, file)) = results.iter_mut().find(|(key, _)| key == &id) {
                        *file = new.clone();
                    }
                } else {
                    results.retain(|(key, _)| key != &id);
                }
            }
            if let Some(new) = result {
                path = new
            }
        }
    }
    Ok(dunce::simplified(&path).to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_second_rename_restores_previous_alias() {
        // Arrange
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("gallery.json");
        fs::write(dir.path().join("kick_name_2026-12-21_12-00-00.mp4"), [1]).unwrap();
        let scan = || {
            Catalog::scan(
                vec![dir.path().to_owned()],
                &read(&config).unwrap(),
                &Catalog::default(),
            )
        };
        let original = scan();
        let first = rename(&config, original.files.values().next().unwrap(), "first").unwrap();
        let catalog = scan();
        // Act
        let result = rename_with(
            &config,
            catalog.files.values().next().unwrap(),
            "second",
            |_| Err(std::io::ErrorKind::PermissionDenied.into()),
        );
        let restored = scan();
        // Assert
        assert!(result.is_err());
        assert_eq!(fs::read(first).unwrap(), [1]);
        assert!(!dir.path().join("second.mp4").exists());
        assert_eq!(read(&config).unwrap().aliases.len(), 1);
        assert_eq!(restored.files.values().next().unwrap().channel, "name");
    }

    #[test]
    fn rename_keeps_identity_and_blocks_overwrite() {
        // Arrange
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("gallery.json");
        let file = dir.path().join("kick_name_2026-12-21_12-00-00.mp4");
        fs::write(&file, [1]).unwrap();
        fs::write(dir.path().join("other.mp4"), [2]).unwrap();
        let roots = vec![dir.path().to_owned()];
        let catalog = Catalog::scan(roots.clone(), &Library::default(), &Catalog::default());
        let item = catalog.files.values().next().unwrap();
        // Act
        let invalid = rename(&config, item, "../outside");
        let exists = rename(&config, item, "other");
        let renamed = rename(&config, item, "custom").unwrap();
        let next = Catalog::scan(roots, &read(&config).unwrap(), &catalog);
        // Assert
        assert!(invalid.is_err() && exists.is_err());
        assert_eq!(fs::read(renamed).unwrap(), [1]);
        assert_eq!(next.files.values().next().unwrap().channel, "name");
        assert!(next.files.values().next().unwrap().renamed);
    }
}
