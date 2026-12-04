use std::path::Path;

pub fn is_recording_supported() -> bool {
    cfg!(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64"),
        target_os = "macos"
    ))
}

pub fn build_stream_url(platform: &str, channel: &str) -> String {
    match platform {
        "twitch" => format!("https://twitch.tv/{channel}"),
        "kick" => format!("https://kick.com/{channel}"),
        "youtube" => format!("https://youtube.com/watch?v={channel}"),
        _ => unreachable!("platform must be validated before calling build_stream_url"),
    }
}

/// Builds the full argument list to pass to the Streamlink executable.
///
/// On Windows and macOS, the executable is `python3`/`python.exe` so we prefix
/// with `-m streamlink`. On Linux the executable is the AppImage `AppRun` which
/// IS the streamlink CLI, so no prefix is needed.
pub fn streamlink_args(url: &str, quality: &str, output: &Path) -> Vec<String> {
    let resolved_quality = match quality {
        "1080p" => "1080p60,1080p,1080p50,best",
        "720p" => "720p60,720p,720p50,best",
        "480p" => "480p,worst",
        "audio_only" => "audio_only,audio",
        _ => quality, // "best", "worst", etc.
    };

    #[cfg(target_os = "linux")]
    let prefix: &[&str] = &[];
    #[cfg(not(target_os = "linux"))]
    let prefix: &[&str] = &["-m", "streamlink"];

    let mut args: Vec<String> = prefix.iter().map(|s| s.to_string()).collect();
    args.extend([
        url.to_string(),
        resolved_quality.to_string(),
        "--output".to_string(),
        output.to_string_lossy().to_string(),
        "--force".to_string(),
        "--retry-streams".to_string(),
        "5".to_string(),
        "--retry-open".to_string(),
        "5".to_string(),
    ]);
    args
}

pub fn ffmpeg_remux_args(input: &Path, output: &Path) -> Vec<String> {
    vec![
        "-y".to_string(), // put -y at the beginning
        "-fflags".to_string(),
        "+genpts+discardcorrupt".to_string(),
        "-err_detect".to_string(),
        "ignore_err".to_string(),
        "-i".to_string(),
        input.to_string_lossy().to_string(),
        "-ignore_unknown".to_string(),
        "-c".to_string(),
        "copy".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-progress".to_string(),
        "pipe:1".to_string(),
        "-nostats".to_string(),
        output.to_string_lossy().to_string(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn should_build_correct_stream_url() {
        assert_eq!(
            build_stream_url("twitch", "gaules"),
            "https://twitch.tv/gaules"
        );
        assert_eq!(build_stream_url("kick", "xqc"), "https://kick.com/xqc");
        assert_eq!(
            build_stream_url("youtube", "lofigirl"),
            "https://youtube.com/watch?v=lofigirl"
        );
    }

    #[test]
    fn should_build_streamlink_args_with_resolved_quality() {
        let path = PathBuf::from("output.ts");

        let args = streamlink_args("https://twitch.tv/test", "1080p", &path);

        // On non-Linux platforms the first two args are the python module prefix.
        // On Linux the AppRun IS the CLI so args start directly with the URL.
        #[cfg(not(target_os = "linux"))]
        {
            assert_eq!(args[0], "-m");
            assert_eq!(args[1], "streamlink");
            assert_eq!(args[2], "https://twitch.tv/test");
            assert_eq!(args[3], "1080p60,1080p,1080p50,best");
            assert_eq!(args[4], "--output");
            assert_eq!(args[5], "output.ts");
        }
        #[cfg(target_os = "linux")]
        {
            assert_eq!(args[0], "https://twitch.tv/test");
            assert_eq!(args[1], "1080p60,1080p,1080p50,best");
            assert_eq!(args[2], "--output");
            assert_eq!(args[3], "output.ts");
        }

        assert!(args.contains(&"--force".to_string()));
    }

    #[test]
    fn should_build_ffmpeg_remux_args() {
        // Arrange
        let input = PathBuf::from("in.ts");
        let output = PathBuf::from("out.mp4");

        // Act
        let args = ffmpeg_remux_args(&input, &output);

        // Assert
        assert_eq!(args[0], "-y");
        assert!(args
            .windows(2)
            .any(|w| w == ["-fflags", "+genpts+discardcorrupt"]));
        assert!(args.windows(2).any(|w| w == ["-err_detect", "ignore_err"]));
        assert!(args.windows(2).any(|w| w == ["-i", "in.ts"]));
        assert!(args.contains(&"-ignore_unknown".to_string()));
        assert!(args.windows(2).any(|w| w == ["-c", "copy"]));
        assert!(args.windows(2).any(|w| w == ["-movflags", "+faststart"]));

        // Output must be the last argument
        assert_eq!(args.last().unwrap(), "out.mp4");
    }
}
