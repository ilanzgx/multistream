use super::error::RecordingError;
use std::{
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

struct Media {
    streams: Vec<String>,
    seconds: f64,
}

fn parse(report: &str) -> Option<Media> {
    let mut seconds = None;
    let mut streams = vec![];
    for line in report.lines().map(str::trim) {
        if line == "Stream mapping:" {
            break;
        }
        if let Some(time) = line.strip_prefix("Duration: ") {
            let mut fields = time
                .split(',')
                .next()?
                .split(':')
                .map(|s| s.parse::<f64>().ok());
            seconds = Some(fields.next()?? * 3600. + fields.next()?? * 60. + fields.next()??);
        }
        if line.starts_with("Stream #0:") {
            let (_, format) = line.split_once(": ")?;
            if format.starts_with("Data: timed_id3") {
                continue;
            }
            if !format.starts_with("Video: ") && !format.starts_with("Audio: ") {
                return None;
            }
            // TS bitrate and estimated fps vary with the sampling window. Keep nominal tbr.
            let signature = format
                .split(", ")
                .filter(|s| !s.ends_with(" kb/s") && !s.ends_with(" fps"))
                .collect::<Vec<_>>()
                .join(", ");
            streams.push(signature);
        }
    }
    let seconds = seconds?;
    (seconds > 0. && seconds.is_finite() && !streams.is_empty())
        .then_some(Media { streams, seconds })
}

pub(crate) async fn report(exe: &Path, path: &Path, tail: bool) -> Option<String> {
    let mut cmd = tokio::process::Command::new(exe);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.args(["-nostdin", "-hide_banner"]);
    if tail {
        cmd.args(["-nostats", "-threads", "2", "-sseof", "-3"]);
    }
    cmd.arg("-i").arg(path);
    if tail {
        cmd.args(["-t", "3.5", "-an", "-f", "null", "-"]);
    }
    let output = tokio::time::timeout(Duration::from_secs(10), cmd.kill_on_drop(true).output())
        .await
        .ok()?
        .ok()?;
    Some(String::from_utf8_lossy(&output.stderr).into_owned())
}

async fn probe(exe: &Path, path: &Path) -> Option<Media> {
    parse(&report(exe, path, false).await?)
}

pub(super) async fn guard_truncated_tail(
    exe: &Path,
    last: &Path,
    join: Option<&Join>,
    args: &mut Vec<String>,
) {
    // A complete 188-byte TS packet can still end halfway through an H.264 frame.
    let Some(log) = report(exe, last, true).await else {
        return;
    };
    let Some(end) = tail_limit(&log, join.map(|j| j.seconds)) else {
        return;
    };
    args.splice(
        args.len() - 1..args.len() - 1,
        ["-t".to_string(), format!("{end:.3}")],
    );
}

fn tail_limit(log: &str, total: Option<f64>) -> Option<f64> {
    if !log.contains("error while decoding MB") {
        return None;
    }
    let media = parse(log)?;
    (media.seconds >= 1.0).then(|| total.unwrap_or(media.seconds) - 0.25)
}

fn track_types(streams: &[String]) -> Vec<Vec<&str>> {
    let mut types = streams
        .iter()
        .map(|s| s.split_whitespace().take(2).collect::<Vec<_>>())
        .collect::<Vec<_>>();
    types.sort_unstable();
    types
}

pub(super) struct Join {
    pub manifest: tempfile::NamedTempFile,
    seconds: f64,
    streams: Vec<String>,
}

fn incompatible() -> RecordingError {
    RecordingError::SpawnFailed("Cannot verify recording continuity".into())
}

impl Join {
    pub fn args(&self, output: &Path) -> Vec<String> {
        let mut args = super::utils::ffmpeg_remux_args(self.manifest.path(), output);
        args.splice(
            1..1,
            ["-xerror", "-f", "concat", "-safe", "1"].map(String::from),
        );
        args
    }
    pub async fn prepare(exe: &Path, parts: &[PathBuf]) -> Result<Self, RecordingError> {
        let dir = parts[0].parent().ok_or_else(incompatible)?;
        let mut manifest = tempfile::NamedTempFile::new_in(dir).map_err(|_| incompatible())?;
        let mut streams = vec![];
        let mut seconds = 0.;
        for part in parts {
            let name = part
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(incompatible)?;
            if part.parent() != Some(dir)
                || !name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
            {
                return Err(incompatible());
            }
            let media = probe(exe, part).await.ok_or_else(|| {
                RecordingError::SpawnFailed("Cannot read segment media parameters".into())
            })?;
            if !streams.is_empty() && streams != media.streams {
                return Err(RecordingError::SpawnFailed(
                    "Different audio or video parameters".into(),
                ));
            }
            streams = media.streams;
            seconds += media.seconds;
            writeln!(manifest, "file {name}").map_err(|_| incompatible())?;
        }
        Ok(Self {
            manifest,
            seconds,
            streams,
        })
    }

    pub async fn validate(&self, exe: &Path, path: &Path) -> Result<(), RecordingError> {
        let output = probe(exe, path).await.ok_or_else(incompatible)?;
        if (output.seconds - self.seconds).abs() > 0.5
            || track_types(&self.streams) != track_types(&output.streams)
        {
            return Err(incompatible());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn only_limits_damaged_tails_and_accounts_for_previous_segments() {
        // Arrange
        let clean = "Duration: 00:00:12.00, start: 1.0
Stream #0:1: Video: h264 (High), yuv420p, 1920x1080
Stream mapping:
 Stream #0:1 -> #0:0 (h264 (native) -> wrapped_avframe (native))";
        let damaged = format!("{clean}\n[h264] error while decoding MB 14 64, bytestream -13");
        // Act
        let limits = [
            tail_limit(clean, None),
            tail_limit(&damaged, None),
            tail_limit(&damaged, Some(30.0)),
        ];
        // Assert
        assert_eq!(limits, [None, Some(11.75), Some(29.75)]);
    }

    #[test]
    fn accepts_live_metadata_and_reordered_output_but_rejects_resolution_changes() {
        // Arrange
        let ts = "Duration: 00:00:18.00, start: 1.0
Stream #0:0[0x100]: Audio: aac (LC), 48000 Hz, stereo, fltp, 52 kb/s
Stream #0:1[0x101]: Video: h264 (High), yuv420p, 1920x1080, 60 fps, 60 tbr, 90k tbn
Stream #0:2[0x102]: Data: timed_id3 (ID3)";
        // Act
        let first = parse(ts).unwrap();
        let next = parse(
            &ts.replace("52 kb/s", "162 kb/s")
                .replace("60 fps", "59.96 fps"),
        )
        .unwrap();
        let changed = parse(&ts.replace("1920x1080", "1280x720")).unwrap();
        let mut output = first.streams.clone();
        output.reverse();
        // Assert
        assert_eq!(first.streams.len(), 2);
        assert_eq!(first.streams, next.streams);
        assert_ne!(first.streams, changed.streams);
        assert_eq!(track_types(&first.streams), track_types(&output));
    }

    #[tokio::test]
    async fn joins_matching_streams_in_order_and_keeps_sources_on_failure() {
        // Arrange
        let exe = Path::new("ffmpeg");
        if Command::new(exe).arg("-version").output().is_err() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let paths = ["one.ts", "two.ts", "three.ts"].map(|name| dir.path().join(name));
        for (file, color) in
            paths
                .iter()
                .zip(["red:s=160x120", "blue:s=160x120", "green:s=320x240"])
        {
            let out = Command::new(exe)
                .args([
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("color=c={color}:r=25"),
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440:sample_rate=48000",
                    "-t",
                    "2",
                    "-c:v",
                    "mpeg2video",
                    "-c:a",
                    "aac",
                ])
                .arg(file)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
        let output = dir.path().join("result.mp4");
        // Act
        let join = Join::prepare(exe, &paths[..2]).await.unwrap();
        let result = Command::new(exe).args(join.args(&output)).output().unwrap();
        let changed = Join::prepare(exe, &paths[1..]).await;
        let failure = Command::new(exe)
            .args(join.args(dir.path()))
            .output()
            .unwrap();
        // Assert
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        join.validate(exe, &output).await.unwrap();
        assert!(changed.is_err());
        assert!(!failure.status.success());
        assert!(paths.iter().all(|p| p.exists()));
        if let Ok(probe) = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-show_packets",
                "-show_entries",
                "packet=stream_index,pts_time",
                "-of",
                "json",
            ])
            .arg(&output)
            .output()
        {
            let report: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
            let mut tracks = [Vec::new(), Vec::new()];
            for packet in report["packets"].as_array().unwrap() {
                let index = packet["stream_index"].as_u64().unwrap() as usize;
                tracks[index].push(packet["pts_time"].as_str().unwrap().parse::<f64>().unwrap());
            }
            for track in &mut tracks {
                track.sort_by(f64::total_cmp);
                assert!(track.windows(2).all(|pair| pair[1] - pair[0] < 0.1));
                assert!(track.iter().any(|t| (t - 2.0).abs() < 0.05));
            }
            assert!((tracks[0].last().unwrap() - tracks[1].last().unwrap()).abs() < 0.1);
        }
        for (time, channel) in [("1", 0), ("3", 2)] {
            let pixel = Command::new(exe)
                .args(["-v", "error", "-ss", time, "-i"])
                .arg(&output)
                .args([
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=1:1",
                    "-pix_fmt",
                    "rgb24",
                    "-f",
                    "rawvideo",
                    "-",
                ])
                .output()
                .unwrap();
            assert!(pixel.stdout[channel] > 200);
        }
    }
}
