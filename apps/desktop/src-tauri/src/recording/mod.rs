pub mod commands;
pub mod disk;
pub mod error;
pub mod installer;
pub(crate) mod join;
pub mod orphan;
pub mod paths;
mod reconnect;
pub mod state;
pub mod thumbnail;
pub mod utils;
pub mod validation;
#[cfg(windows)]
mod windows_job;

pub use state::RecordingManager;
