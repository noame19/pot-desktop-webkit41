use crate::error::Error;
use base64::{engine::general_purpose, Engine as _};
use serde_json::json;
use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

/// 正在播放的播放器进程。再次调用时会先杀掉上一个。
static PLAYER: Mutex<Option<Child>> = Mutex::new(None);

/// 候选播放器，按优先级排列。第一个能喂进数据的就是它。
const PLAYERS: [&str; 4] = ["pw-play", "paplay", "ffplay", "mpv"];

fn args_of(player: &str) -> Vec<String> {
    match player {
        // ffplay / mpv 从 stdin 读原始数据要显式指定格式和文件名
        "ffplay" => vec![
            "-nodisp".into(),
            "-autoexit".into(),
            "-loglevel".into(),
            "quiet".into(),
            "-i".into(),
            "pipe:0".into(),
        ],
        "mpv" => vec![
            "--no-video".into(),
            "--really-quiet".into(),
            "--demuxer-lavf-format=mp3".into(),
            "-".into(),
        ],
        _ => vec!["-".into()],
    }
}

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 播放一段音频（mp3 字节的 base64）。
///
/// 前端在 Linux 上用不了 WebKit 的 WebAudio（AudioContext 一直是 interrupted，
/// 时钟不前进，完全没声），所以只能交给系统播放器。这里用 Rust 直接起进程，
/// 音频从 stdin 乒乓进去，不落盘、不需要 shell 权限。
#[tauri::command]
pub fn play_audio(data: String) -> Result<String, Error> {
    let bytes = general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| Error::Error(Box::new(e)))?;
    if bytes.is_empty() {
        return Err(Error::Error(Box::new(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "empty audio",
        ))));
    }

    // 先停掉上一次的播放
    if let Ok(mut guard) = PLAYER.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    let mut tried = Vec::new();
    for player in PLAYERS {
        let mut command = Command::new(player);
        command
            .args(args_of(player))
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(e) => {
                tried.push(format!("{}: {}", player, e));
                continue;
            }
        };

        let written = match child.stdin.take() {
            Some(mut stdin) => stdin.write_all(&bytes).is_ok(),
            None => false,
        };
        if !written {
            let _ = child.kill();
            let _ = child.wait();
            tried.push(format!("{}: write failed", player));
            continue;
        }

        if let Ok(mut guard) = PLAYER.lock() {
            *guard = Some(child);
        }
        return Ok(player.to_string());
    }

    Err(Error::Error(Box::new(std::io::Error::new(
        std::io::ErrorKind::NotFound,
        format!(
            "no audio player available (install pipewire-utils or pulseaudio-utils): {}",
            tried.join("; ")
        ),
    ))))
}

/// 停止正在播放的音频
#[tauri::command]
pub fn stop_audio() {
    if let Ok(mut guard) = PLAYER.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// 简单探测：返回哪些系统播放器可用，方便前端和用户排查
#[tauri::command]
pub fn audio_players() -> serde_json::Value {
    let found: Vec<&str> = PLAYERS
        .iter()
        .copied()
        .filter(|name| {
            Command::new("sh")
                .args(["-c", &format!("command -v {}", name)])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
        })
        .collect();
    json!(found)
}
