use serde::{Deserialize, Serialize};
#[cfg(any(target_os = "linux", test))]
use std::path::{Path, PathBuf};

#[cfg(target_os = "linux")]
const DMABUF_ENV: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
#[cfg(target_os = "linux")]
const MANAGED_DMABUF_ENV: &str = "MULTISTREAM_MANAGED_DMABUF";

#[cfg(any(target_os = "linux", test))]
const CONFIG_FILE_STEM: &str = "linux_graphics";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TrialState {
    #[default]
    None,
    Armed,
    InProgress,
    Confirmed,
    Reverted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct LinuxGraphicsConfig {
    #[serde(default)]
    pub hardware_acceleration: bool,
    #[serde(default)]
    pub trial_state: TrialState,
    #[serde(default)]
    pub boot_pending: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg(any(target_os = "linux", test))]
pub struct StartupDecision {
    pub disable_dmabuf: bool,
    pub next_config: Option<LinuxGraphicsConfig>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinuxGraphicsStatus {
    pub supported: bool,
    pub hardware_acceleration: bool,
    pub active_for_session: bool,
    pub needs_confirmation: bool,
    pub was_auto_reverted: bool,
    pub overridden_by_env: bool,
    pub restart_required: bool,
}

#[cfg(not(target_os = "linux"))]
impl LinuxGraphicsStatus {
    fn unsupported() -> Self {
        Self {
            supported: false,
            hardware_acceleration: false,
            active_for_session: false,
            needs_confirmation: false,
            was_auto_reverted: false,
            overridden_by_env: false,
            restart_required: false,
        }
    }
}

#[cfg(any(target_os = "linux", test))]
pub fn evaluate_startup(config: &LinuxGraphicsConfig, user_env_override: bool) -> StartupDecision {
    if user_env_override {
        return StartupDecision {
            disable_dmabuf: false,
            next_config: None,
        };
    }

    match (
        config.hardware_acceleration,
        config.trial_state,
        config.boot_pending,
    ) {
        (false, TrialState::None | TrialState::Reverted, false) => StartupDecision {
            disable_dmabuf: true,
            next_config: None,
        },
        (false, state, _) => {
            let clean_state = if state == TrialState::Reverted {
                TrialState::Reverted
            } else {
                TrialState::None
            };
            StartupDecision {
                disable_dmabuf: true,
                next_config: Some(LinuxGraphicsConfig {
                    hardware_acceleration: false,
                    trial_state: clean_state,
                    boot_pending: false,
                }),
            }
        }
        (true, TrialState::Armed, _) => StartupDecision {
            disable_dmabuf: false,
            next_config: Some(LinuxGraphicsConfig {
                hardware_acceleration: true,
                trial_state: TrialState::InProgress,
                boot_pending: true,
            }),
        },
        (true, TrialState::InProgress, _) => StartupDecision {
            disable_dmabuf: true,
            next_config: Some(LinuxGraphicsConfig {
                hardware_acceleration: false,
                trial_state: TrialState::Reverted,
                boot_pending: false,
            }),
        },
        (true, TrialState::Confirmed, false) => StartupDecision {
            disable_dmabuf: false,
            next_config: Some(LinuxGraphicsConfig {
                hardware_acceleration: true,
                trial_state: TrialState::Confirmed,
                boot_pending: true,
            }),
        },
        (true, TrialState::Confirmed, true) => StartupDecision {
            disable_dmabuf: true,
            next_config: Some(LinuxGraphicsConfig {
                hardware_acceleration: false,
                trial_state: TrialState::Reverted,
                boot_pending: false,
            }),
        },
        (true, TrialState::None | TrialState::Reverted, _) => StartupDecision {
            disable_dmabuf: true,
            next_config: Some(LinuxGraphicsConfig::default()),
        },
    }
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn apply_set_hardware_acceleration(
    current: &LinuxGraphicsConfig,
    enabled: bool,
    auto_reverted: bool,
    restore_confirmed: bool,
) -> LinuxGraphicsConfig {
    if enabled {
        if (current.hardware_acceleration && current.trial_state == TrialState::Confirmed)
            || restore_confirmed
        {
            return LinuxGraphicsConfig {
                hardware_acceleration: true,
                trial_state: TrialState::Confirmed,
                boot_pending: false,
            };
        }
        return LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::Armed,
            boot_pending: false,
        };
    }

    LinuxGraphicsConfig {
        hardware_acceleration: false,
        trial_state: if auto_reverted {
            TrialState::Reverted
        } else {
            TrialState::None
        },
        boot_pending: false,
    }
}

#[cfg(any(target_os = "linux", test))]
pub fn apply_confirm_hardware_acceleration(current: &LinuxGraphicsConfig) -> LinuxGraphicsConfig {
    if current.hardware_acceleration
        && matches!(
            current.trial_state,
            TrialState::InProgress | TrialState::Confirmed
        )
    {
        return LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::Confirmed,
            boot_pending: false,
        };
    }

    current.clone()
}

#[cfg(any(target_os = "linux", test))]
pub fn apply_mark_boot_healthy(current: &LinuxGraphicsConfig) -> Option<LinuxGraphicsConfig> {
    if !current.boot_pending {
        return None;
    }

    Some(LinuxGraphicsConfig {
        hardware_acceleration: current.hardware_acceleration,
        trial_state: current.trial_state,
        boot_pending: false,
    })
}

#[cfg(any(target_os = "linux", test))]
pub fn apply_acknowledge_revert(current: &LinuxGraphicsConfig) -> Option<LinuxGraphicsConfig> {
    if current.trial_state != TrialState::Reverted {
        return None;
    }

    Some(LinuxGraphicsConfig {
        hardware_acceleration: current.hardware_acceleration,
        trial_state: TrialState::None,
        boot_pending: current.boot_pending,
    })
}

#[cfg(any(target_os = "linux", test))]
fn config_file_path_in(base_dir: &Path) -> PathBuf {
    let mut path = base_dir.join("multistream");
    #[cfg(debug_assertions)]
    path.push(format!("{}_dev.json", CONFIG_FILE_STEM));
    #[cfg(not(debug_assertions))]
    path.push(format!("{}.json", CONFIG_FILE_STEM));
    path
}

#[cfg(any(target_os = "linux", test))]
fn load_config_from(path: &Path) -> LinuxGraphicsConfig {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<LinuxGraphicsConfig>(&bytes).ok())
        .unwrap_or_default()
}

#[cfg(any(target_os = "linux", test))]
fn save_config_to(path: &Path, config: &LinuxGraphicsConfig) -> Result<(), String> {
    use std::io::Write;

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_vec(config).map_err(|e| e.to_string())?;
    let tmp_path = path.with_extension("json.tmp");
    let write_res = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp_path)?;
        file.write_all(&json)?;
        file.sync_all()
    })();
    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err.to_string());
    }
    std::fs::rename(&tmp_path, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        e.to_string()
    })?;
    #[cfg(unix)]
    if let Some(parent) = path.parent() {
        std::fs::File::open(parent)
            .and_then(|dir| dir.sync_all())
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use std::fs::{File, OpenOptions};
    use std::os::unix::io::AsRawFd;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, OnceLock};

    #[derive(Debug, Clone, Copy)]
    pub struct RuntimeState {
        pub active_for_session: bool,
        pub overridden_by_env: bool,
        pub owns_config: bool,
    }

    static RUNTIME_STATE: OnceLock<RuntimeState> = OnceLock::new();
    static SESSION_CONFIRMED: AtomicBool = AtomicBool::new(false);
    static INSTANCE_LOCK: Mutex<Option<File>> = Mutex::new(None);
    /// Serializes read-modify-write operations on `linux_graphics.json` across Tokio worker threads.
    static CONFIG_IO_LOCK: Mutex<()> = Mutex::new(());

    pub fn with_config_lock<T>(f: impl FnOnce() -> T) -> T {
        let _guard = CONFIG_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        f()
    }

    fn config_base_dir() -> PathBuf {
        dirs::config_dir().unwrap_or_else(|| PathBuf::from("."))
    }

    pub fn config_path() -> PathBuf {
        config_file_path_in(&config_base_dir())
    }

    fn lock_path() -> PathBuf {
        let mut path = config_base_dir().join("multistream");
        #[cfg(debug_assertions)]
        path.push(format!("{}_dev.lock", CONFIG_FILE_STEM));
        #[cfg(not(debug_assertions))]
        path.push(format!("{}.lock", CONFIG_FILE_STEM));
        path
    }

    /// Acquires a non-blocking exclusive flock so a secondary instance (e.g. deep link)
    /// launched before `tauri-plugin-single-instance` exits never mutates trial/boot state.
    fn try_acquire_instance_lock() -> bool {
        let path = lock_path();
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let Ok(file) = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(&path)
        else {
            return false;
        };

        // SAFETY: `file.as_raw_fd()` is a valid open file descriptor for the duration of this call.
        let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
        if rc != 0 {
            return false;
        }

        if let Ok(mut guard) = INSTANCE_LOCK.lock() {
            *guard = Some(file);
        }
        true
    }

    pub fn release_instance_lock() {
        if let Ok(mut guard) = INSTANCE_LOCK.lock() {
            guard.take();
        }
    }

    fn set_dmabuf_disabled_env() {
        std::env::set_var(DMABUF_ENV, "1");
        std::env::set_var(MANAGED_DMABUF_ENV, "1");
    }

    fn clear_dmabuf_disabled_env() {
        std::env::remove_var(DMABUF_ENV);
        std::env::remove_var(MANAGED_DMABUF_ENV);
    }

    fn is_dmabuf_currently_disabled_by_env() -> bool {
        match std::env::var(DMABUF_ENV) {
            Ok(val) => !val.is_empty() && val != "0",
            Err(_) => false,
        }
    }

    pub fn apply_startup_policy() {
        let user_env_override = std::env::var_os(DMABUF_ENV).is_some()
            && std::env::var_os(MANAGED_DMABUF_ENV).is_none();

        if user_env_override {
            let _ = RUNTIME_STATE.set(RuntimeState {
                active_for_session: !is_dmabuf_currently_disabled_by_env(),
                overridden_by_env: true,
                owns_config: false,
            });
            return;
        }

        let is_primary = try_acquire_instance_lock();
        if !is_primary {
            // Another live instance holds the lock; do not touch persisted state.
            set_dmabuf_disabled_env();
            let _ = RUNTIME_STATE.set(RuntimeState {
                active_for_session: false,
                overridden_by_env: false,
                owns_config: false,
            });
            return;
        }

        let path = config_path();
        let current = load_config_from(&path);
        let decision = evaluate_startup(&current, false);

        let mut disable_dmabuf = decision.disable_dmabuf;
        if let Some(next_config) = decision.next_config {
            if let Err(err) = save_config_to(&path, &next_config) {
                log::warn!(
                    "Failed to persist Linux graphics config ({}); falling back to safe mode",
                    err
                );
                // Never enable DMABUF without a persisted crash guard on disk.
                disable_dmabuf = true;
            }
        }

        if disable_dmabuf {
            set_dmabuf_disabled_env();
        } else {
            clear_dmabuf_disabled_env();
        }

        if !disable_dmabuf && current.trial_state == TrialState::Confirmed {
            SESSION_CONFIRMED.store(true, Ordering::Release);
        }

        let _ = RUNTIME_STATE.set(RuntimeState {
            active_for_session: !disable_dmabuf,
            overridden_by_env: false,
            owns_config: true,
        });
    }

    pub fn mark_boot_healthy() {
        let owns_config = RUNTIME_STATE.get().map(|r| r.owns_config).unwrap_or(false);
        if !owns_config {
            return;
        }
        with_config_lock(|| {
            let path = config_path();
            let current = load_config_from(&path);
            if let Some(next) = apply_mark_boot_healthy(&current) {
                if let Err(err) = save_config_to(&path, &next) {
                    log::warn!("Failed to clear Linux graphics boot_pending flag: {}", err);
                }
            }
        });
    }

    pub fn is_session_confirmed() -> bool {
        SESSION_CONFIRMED.load(Ordering::Acquire)
    }

    pub fn mark_session_confirmed() {
        SESSION_CONFIRMED.store(true, Ordering::Release);
    }

    pub fn build_status(config: &LinuxGraphicsConfig) -> LinuxGraphicsStatus {
        let runtime = RUNTIME_STATE.get().copied().unwrap_or(RuntimeState {
            active_for_session: false,
            overridden_by_env: false,
            owns_config: false,
        });

        let needs_confirmation = !runtime.overridden_by_env
            && runtime.active_for_session
            && config.hardware_acceleration
            && config.trial_state == TrialState::InProgress;

        let was_auto_reverted =
            !runtime.overridden_by_env && config.trial_state == TrialState::Reverted;

        let restart_required = !runtime.overridden_by_env
            && config.hardware_acceleration != runtime.active_for_session;

        LinuxGraphicsStatus {
            supported: true,
            hardware_acceleration: config.hardware_acceleration,
            active_for_session: runtime.active_for_session,
            needs_confirmation,
            was_auto_reverted,
            overridden_by_env: runtime.overridden_by_env,
            restart_required,
        }
    }
}

#[cfg(target_os = "linux")]
pub fn apply_startup_policy() {
    platform::apply_startup_policy();
}

pub fn mark_boot_healthy() {
    #[cfg(target_os = "linux")]
    platform::mark_boot_healthy();
}

pub fn release_instance_lock() {
    #[cfg(target_os = "linux")]
    platform::release_instance_lock();
}

#[tauri::command]
pub fn linux_get_graphics_status() -> LinuxGraphicsStatus {
    #[cfg(target_os = "linux")]
    {
        platform::with_config_lock(|| {
            let config = load_config_from(&platform::config_path());
            platform::build_status(&config)
        })
    }
    #[cfg(not(target_os = "linux"))]
    {
        LinuxGraphicsStatus::unsupported()
    }
}

#[tauri::command]
pub fn linux_set_hardware_acceleration(
    enabled: bool,
    auto_reverted: Option<bool>,
) -> Result<LinuxGraphicsStatus, String> {
    #[cfg(target_os = "linux")]
    {
        platform::with_config_lock(|| {
            let path = platform::config_path();
            let current = load_config_from(&path);
            let next = apply_set_hardware_acceleration(
                &current,
                enabled,
                auto_reverted.unwrap_or(false),
                platform::is_session_confirmed(),
            );
            save_config_to(&path, &next)?;
            Ok(platform::build_status(&next))
        })
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (enabled, auto_reverted);
        Ok(LinuxGraphicsStatus::unsupported())
    }
}

#[tauri::command]
pub fn linux_confirm_hardware_acceleration() -> Result<LinuxGraphicsStatus, String> {
    #[cfg(target_os = "linux")]
    {
        platform::with_config_lock(|| {
            let path = platform::config_path();
            let current = load_config_from(&path);
            let next = apply_confirm_hardware_acceleration(&current);
            save_config_to(&path, &next)?;
            if next.hardware_acceleration && next.trial_state == TrialState::Confirmed {
                platform::mark_session_confirmed();
            }
            Ok(platform::build_status(&next))
        })
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(LinuxGraphicsStatus::unsupported())
    }
}

#[tauri::command]
pub fn linux_acknowledge_graphics_revert() -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        platform::with_config_lock(|| {
            let path = platform::config_path();
            let current = load_config_from(&path);
            if let Some(next) = apply_acknowledge_revert(&current) {
                save_config_to(&path, &next)?;
            }
            Ok(())
        })
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok(())
    }
}

#[tauri::command]
pub async fn linux_restart_app(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        crate::recording::commands::shutdown_all_recordings(&app).await;
        platform::release_instance_lock();
        app.request_restart();
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        Err("Linux graphics restart is only supported on Linux".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_disable_dmabuf_by_default_with_no_writes() {
        // Arrange
        let config = LinuxGraphicsConfig::default();

        // Act
        let decision = evaluate_startup(&config, false);

        // Assert
        assert!(decision.disable_dmabuf);
        assert!(decision.next_config.is_none());
    }

    #[test]
    fn should_respect_user_env_override_without_mutating_config() {
        // Arrange
        let config = LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::InProgress,
            boot_pending: true,
        };

        // Act
        let decision = evaluate_startup(&config, true);

        // Assert
        assert!(!decision.disable_dmabuf);
        assert!(decision.next_config.is_none());
    }

    #[test]
    fn should_enable_dmabuf_and_mark_in_progress_on_armed_trial_boot() {
        // Arrange
        let config = LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::Armed,
            boot_pending: false,
        };

        // Act
        let decision = evaluate_startup(&config, false);

        // Assert
        assert!(!decision.disable_dmabuf);
        assert_eq!(
            decision.next_config,
            Some(LinuxGraphicsConfig {
                hardware_acceleration: true,
                trial_state: TrialState::InProgress,
                boot_pending: true,
            })
        );
    }

    #[test]
    fn should_auto_revert_when_previous_trial_boot_was_never_confirmed() {
        // Arrange
        let config = LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::InProgress,
            boot_pending: false,
        };

        // Act
        let decision = evaluate_startup(&config, false);

        // Assert
        assert!(decision.disable_dmabuf);
        assert_eq!(
            decision.next_config,
            Some(LinuxGraphicsConfig {
                hardware_acceleration: false,
                trial_state: TrialState::Reverted,
                boot_pending: false,
            })
        );
    }

    #[test]
    fn should_enable_dmabuf_and_arm_boot_pending_on_confirmed_healthy_boot() {
        // Arrange
        let config = LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::Confirmed,
            boot_pending: false,
        };

        // Act
        let decision = evaluate_startup(&config, false);

        // Assert
        assert!(!decision.disable_dmabuf);
        assert_eq!(
            decision.next_config,
            Some(LinuxGraphicsConfig {
                hardware_acceleration: true,
                trial_state: TrialState::Confirmed,
                boot_pending: true,
            })
        );
    }

    #[test]
    fn should_auto_revert_when_confirmed_boot_crashed_before_healthy_signal() {
        // Arrange
        let config = LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::Confirmed,
            boot_pending: true,
        };

        // Act
        let decision = evaluate_startup(&config, false);

        // Assert
        assert!(decision.disable_dmabuf);
        assert_eq!(
            decision.next_config,
            Some(LinuxGraphicsConfig {
                hardware_acceleration: false,
                trial_state: TrialState::Reverted,
                boot_pending: false,
            })
        );
    }

    #[test]
    fn should_fail_safe_for_inconsistent_enabled_without_trial_state() {
        // Arrange
        let config = LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::None,
            boot_pending: false,
        };

        // Act
        let decision = evaluate_startup(&config, false);

        // Assert
        assert!(decision.disable_dmabuf);
        assert_eq!(decision.next_config, Some(LinuxGraphicsConfig::default()));
    }

    #[test]
    fn should_preserve_in_progress_trial_when_marking_boot_healthy() {
        // Arrange
        let config = LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::InProgress,
            boot_pending: true,
        };

        // Act
        let updated = apply_mark_boot_healthy(&config);

        // Assert
        assert_eq!(
            updated,
            Some(LinuxGraphicsConfig {
                hardware_acceleration: true,
                trial_state: TrialState::InProgress,
                boot_pending: false,
            })
        );
    }

    #[test]
    fn should_confirm_in_progress_trial_to_confirmed() {
        // Arrange
        let config = LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::InProgress,
            boot_pending: false,
        };

        // Act
        let confirmed = apply_confirm_hardware_acceleration(&config);

        // Assert
        assert_eq!(
            confirmed,
            LinuxGraphicsConfig {
                hardware_acceleration: true,
                trial_state: TrialState::Confirmed,
                boot_pending: false,
            }
        );
    }

    #[test]
    fn should_arm_trial_when_enabling_and_clear_or_mark_reverted_when_disabling() {
        // Arrange
        let initial = LinuxGraphicsConfig::default();

        // Act
        let armed = apply_set_hardware_acceleration(&initial, true, false, false);
        let manual_off = apply_set_hardware_acceleration(&armed, false, false, false);
        let timed_out_off = apply_set_hardware_acceleration(&armed, false, true, false);

        // Assert
        assert_eq!(armed.trial_state, TrialState::Armed);
        assert!(armed.hardware_acceleration);
        assert_eq!(manual_off.trial_state, TrialState::None);
        assert!(!manual_off.hardware_acceleration);
        assert_eq!(timed_out_off.trial_state, TrialState::Reverted);
        assert!(!timed_out_off.hardware_acceleration);
    }

    #[test]
    fn should_restore_confirmed_when_toggling_off_and_back_on_in_confirmed_session() {
        // Arrange
        let confirmed = LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::Confirmed,
            boot_pending: false,
        };

        // Act
        let turned_off = apply_set_hardware_acceleration(&confirmed, false, false, true);
        let turned_back_on = apply_set_hardware_acceleration(&turned_off, true, false, true);

        // Assert
        assert!(!turned_off.hardware_acceleration);
        assert_eq!(turned_off.trial_state, TrialState::None);
        assert!(turned_back_on.hardware_acceleration);
        assert_eq!(turned_back_on.trial_state, TrialState::Confirmed);
    }

    #[test]
    fn should_acknowledge_revert_without_touching_other_states() {
        // Arrange
        let reverted = LinuxGraphicsConfig {
            hardware_acceleration: false,
            trial_state: TrialState::Reverted,
            boot_pending: false,
        };
        let confirmed = LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::Confirmed,
            boot_pending: false,
        };

        // Act
        let cleared = apply_acknowledge_revert(&reverted);
        let untouched = apply_acknowledge_revert(&confirmed);

        // Assert
        assert_eq!(cleared, Some(LinuxGraphicsConfig::default()));
        assert!(untouched.is_none());
    }

    #[test]
    fn should_round_trip_config_and_fallback_on_corrupted_json() {
        // Arrange
        let dir = tempfile::tempdir().expect("tempdir");
        let path = config_file_path_in(dir.path());
        let expected = LinuxGraphicsConfig {
            hardware_acceleration: true,
            trial_state: TrialState::Confirmed,
            boot_pending: false,
        };

        // Act
        save_config_to(&path, &expected).expect("save config");
        let loaded = load_config_from(&path);
        std::fs::write(&path, b"{not-valid-json").expect("write corrupted json");
        let fallback = load_config_from(&path);

        // Assert
        assert_eq!(loaded, expected);
        assert_eq!(fallback, LinuxGraphicsConfig::default());
    }
}
