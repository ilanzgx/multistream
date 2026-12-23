use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

pub struct CaptureJob(OwnedHandle);

impl CaptureJob {
    pub fn new() -> io::Result<Self> {
        // The backend must be the sole owner so a crash closes the last handle.
        let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if raw == 0 {
            return Err(io::Error::last_os_error());
        }
        let handle = unsafe { OwnedHandle::from_raw_handle(raw as _) };
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = unsafe {
            SetInformationJobObject(
                raw,
                JobObjectExtendedLimitInformation,
                std::ptr::addr_of!(limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(handle))
    }

    pub fn attach(&self, child: &tokio::process::Child) -> io::Result<()> {
        let process = child.raw_handle().ok_or(io::ErrorKind::BrokenPipe)?;
        if unsafe { AssignProcessToJobObject(self.0.as_raw_handle() as _, process as _) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn abrupt_parent_exit_stops_file_writes() {
        const OUTPUT: &str = "MULTISTREAM_TEST_CAPTURE_FILE";
        if let Some(path) = std::env::var_os(OUTPUT) {
            let job = CaptureJob::new().unwrap();
            let file = std::fs::File::create(&path).unwrap();
            let child = tokio::process::Command::new("ping.exe")
                .args(["-n", "15", "127.0.0.1"])
                .creation_flags(0x08000000)
                .stdout(file)
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            job.attach(&child).unwrap();
            for _ in 0..100 {
                if std::fs::metadata(&path).unwrap().len() > 0 {
                    // Skip Rust destructors, including Child::drop.
                    std::process::exit(42);
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            panic!("capture did not write");
        }

        // Arrange
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("capture.ts");
        let mut parent = tokio::process::Command::new(std::env::current_exe().unwrap());
        parent
            .arg("abrupt_parent_exit_stops_file_writes")
            .env(OUTPUT, &path);

        // Act
        let status = parent.status().await.unwrap();
        let captured = std::fs::read(&path).unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;

        // Assert
        assert_eq!(status.code(), Some(42));
        assert!(!captured.is_empty());
        assert_eq!(std::fs::read(path).unwrap(), captured);
    }

    #[tokio::test]
    async fn closing_job_terminates_only_its_capture() {
        // Arrange
        let job = CaptureJob::new().unwrap();
        let mut command = tokio::process::Command::new("ping.exe");
        command
            .args(["-n", "30", "127.0.0.1"])
            .kill_on_drop(true)
            .creation_flags(0x08000000)
            .stdout(std::process::Stdio::null());
        let mut other = command.spawn().unwrap();
        let mut capture = command.spawn().unwrap();
        job.attach(&capture).unwrap();

        // Act
        drop(job);
        let status = tokio::time::timeout(std::time::Duration::from_secs(5), capture.wait()).await;

        // Assert
        assert!(status.unwrap().is_ok());
        assert!(other.try_wait().unwrap().is_none());
        other.kill().await.unwrap();
    }
}
