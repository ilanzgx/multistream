use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Default)]
pub struct Reservations(HashMap<PathBuf, (Volume, u64)>);

#[cfg(windows)]
type Volume = Vec<u16>;
#[cfg(windows)]
fn volume(path: &Path) -> Option<Volume> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetVolumePathNameW;
    let wide: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut name = vec![0u16; wide.len().max(261)];
    if unsafe { GetVolumePathNameW(wide.as_ptr(), name.as_mut_ptr(), name.len() as u32) } == 0 {
        return None;
    }
    name.truncate(name.iter().position(|v| *v == 0)?);
    Some(name)
}

#[cfg(unix)]
type Volume = u64;
#[cfg(unix)]
fn volume(path: &Path) -> Option<Volume> {
    use std::os::unix::fs::MetadataExt;
    Some(path.metadata().ok()?.dev())
}

#[derive(Debug, PartialEq)]
pub enum Pressure {
    Normal,
    Warn,
    Stop,
}

fn pressure(free: u64, reserved: u64) -> Pressure {
    match free.saturating_sub(reserved) {
        remaining if remaining <= 512 * 1024 * 1024 => Pressure::Stop,
        remaining if remaining <= MIN_FREE_BYTES => Pressure::Warn,
        _ => Pressure::Normal,
    }
}

impl Reservations {
    fn other_bytes(&self, path: &Path, disk: &Volume) -> u64 {
        self.0
            .iter()
            .filter(|(key, (id, _))| key.as_path() != path && id == disk)
            .fold(0u64, |sum, (_, (_, bytes))| sum.saturating_add(*bytes))
    }

    pub fn observe(&mut self, path: &Path, bytes: u64) -> Pressure {
        let Some(dir) = path.parent() else {
            return Pressure::Normal;
        };
        let Some(disk) = volume(dir) else {
            return Pressure::Normal;
        };
        let total = self.other_bytes(path, &disk).saturating_add(bytes);
        self.0.insert(path.to_owned(), (disk, bytes));
        available_space(dir).map_or(Pressure::Normal, |free| pressure(free, total))
    }

    pub fn reserve_remux(&mut self, path: &Path, bytes: u64) -> Result<(), RecordingError> {
        let dir = path.parent().unwrap_or(path);
        let Some(disk) = volume(dir) else {
            return check_disk_space_for_remux(dir, bytes);
        };
        check_disk_space_for_remux(dir, bytes.saturating_add(self.other_bytes(path, &disk)))?;
        self.0.insert(path.to_owned(), (disk, bytes));
        Ok(())
    }

    pub fn progress(&mut self, path: &Path, remaining: u64) {
        if let Some((_, size)) = self.0.get_mut(path) {
            *size = remaining;
        }
    }

    pub fn release(&mut self, path: &Path) {
        self.0.remove(path);
    }
}

use super::error::RecordingError;

const MIN_FREE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

fn format_size(bytes: u64) -> String {
    if bytes >= 1024 * 1024 * 1024 {
        format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    } else {
        format!("{} MB", bytes / (1024 * 1024))
    }
}

pub fn check_disk_space(dir: &Path) -> Result<(), RecordingError> {
    let available = available_space(dir);
    match available {
        Some(bytes) if bytes < MIN_FREE_BYTES => Err(RecordingError::DiskSpace(format!(
            "{} free, 2.00 GB required",
            format_size(bytes)
        ))),
        _ => Ok(()),
    }
}

pub fn check_disk_space_for_remux(dir: &Path, ts_size: u64) -> Result<(), RecordingError> {
    let available = available_space(dir);
    match available {
        Some(bytes) if bytes < ts_size => Err(RecordingError::DiskSpace(format!(
            "{} free, {} required for conversion",
            format_size(bytes),
            format_size(ts_size)
        ))),
        _ => Ok(()),
    }
}

#[cfg(target_os = "windows")]
fn available_space(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;

    let path_wide: Vec<u16> = dir
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let mut free_bytes_available: u64 = 0;
    let mut total_number_of_bytes: u64 = 0;
    let mut total_number_of_free_bytes: u64 = 0;

    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            path_wide.as_ptr(),
            &mut free_bytes_available,
            &mut total_number_of_bytes,
            &mut total_number_of_free_bytes,
        )
    };

    if ok != 0 {
        Some(free_bytes_available)
    } else {
        None
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn available_space(dir: &Path) -> Option<u64> {
    use std::ffi::CString;

    let path_cstr = CString::new(dir.to_string_lossy().as_bytes()).ok()?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let ret = unsafe { libc::statvfs(path_cstr.as_ptr(), &mut stat) };
    if ret == 0 {
        (stat.f_bavail as u64).checked_mul(stat.f_bsize as u64)
    } else {
        None
    }
}

#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
fn available_space(_dir: &Path) -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_reserves_other_captures_on_the_same_volume() {
        // Arrange
        let mut reservations = Reservations::default();
        let disk = Volume::default();
        let current = Path::new("a.ts");
        reservations.0.insert(current.into(), (disk.clone(), 12));
        reservations.0.insert("b.ts".into(), (disk.clone(), 20));
        #[cfg(windows)]
        let other = vec![1];
        #[cfg(unix)]
        let other = 1;
        reservations.0.insert("c.ts".into(), (other, 100));
        // Act
        reservations.progress(Path::new("b.ts"), 10);
        let reserved = reservations.other_bytes(current, &disk);
        reservations.release(Path::new("b.ts"));
        // Assert
        assert_eq!(reserved, 10);
        assert_eq!(reservations.other_bytes(current, &disk), 0);
        assert_eq!(pressure(MIN_FREE_BYTES + 1, 0), Pressure::Normal);
        assert_eq!(pressure(MIN_FREE_BYTES + 1, 10), Pressure::Warn);
        assert_eq!(pressure(1, 10), Pressure::Stop);
    }

    #[test]
    fn should_format_size_correctly() {
        // Arrange & Act & Assert
        assert_eq!(format_size(1024 * 1024), "1 MB");
        assert_eq!(format_size(500 * 1024 * 1024), "500 MB");
        assert_eq!(format_size(1024 * 1024 * 1024), "1.00 GB");
        assert_eq!(
            format_size(2 * 1024 * 1024 * 1024 + 512 * 1024 * 1024),
            "2.50 GB"
        );
    }
}
