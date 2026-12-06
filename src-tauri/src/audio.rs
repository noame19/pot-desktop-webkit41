use crate::error::Error;
use base64::{engine::general_purpose, Engine as _};
use log::{debug, info, warn};
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 正在播放的播放器进程。再次调用 play_audio 或 stop_audio 时会先杀掉上一个。
static PLAYER: Mutex<Option<Child>> = Mutex::new(None);

/// 当前“有资格继续播”的那一轮编号。stop_audio 或新一轮播放会把它改掉，
/// 旧的一轮看到编号变了就自己退出，不会把新一轮的播放器误杀或误清。
static ACTIVE: AtomicU64 = AtomicU64::new(0);
/// 每轮播放取一个唯一编号，从 1 开始（0 表示“没有任何一轮在播”）
static EPOCH_SRC: AtomicU64 = AtomicU64::new(1);

/// 临时文件序号，避免同名冲突
static SEQ: AtomicU64 = AtomicU64::new(0);

/// 单段音频最长播放时间（秒）。防止某个播放器卡死把后续朗读全堵住。
const MAX_PLAY_SECONDS: u64 = 300;

/// 候选播放器，按优先级排列。
///
/// 为什么 ffplay 排第一：pw-play 用的是 libsndfile，`man pw-cat` 明确写了
/// 从管道读数据时“有些格式 libsndfile 无法识别”，mp3 就是其中之一，实测会报
/// `sndfile: failed to open audio file "-": Format not recognised` 后直接退出
/// （exit 1），一个字都不出。ffplay 走 libavformat，拿普通文件路径时最稳。
///
/// 为什么不放 mpv：实测这台机器上 mpv 播完后进程不退出（timeout 等着不放），
/// 而 play_audio 会等播完才返回，那样会把整个朗读卡死。
const PLAYERS: [&str; 3] = ["ffplay", "pw-play", "paplay"];

fn args_of(player: &str, file: &str) -> Vec<String> {
    match player {
        "ffplay" => vec![
            "-nodisp".into(),
            "-autoexit".into(),
            "-loglevel".into(),
            "error".into(),
            "-i".into(),
            file.to_string(),
        ],
        // pw-play / paplay 需要扩展名来猜格式，所以必须落盘成 .mp3
        _ => vec![file.to_string()],
    }
}

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 粗略判断一段字节是不是音频容器/帧。
///
/// 用途：百度 TTS 对空文本、纯标点会返回 200 的 HTML 错误页或 0 字节，
/// 以前这些东西被原样丢给播放器，播放器认不出就静默退出，用户什么都看不到。
/// 现在提前拦下来，把原因说清楚。
fn looks_like_audio(bytes: &[u8]) -> bool {
    if bytes.len() < 4 {
        return false;
    }
    // ID3v2 标签 / MPEG 帧同步（11 位全 1）
    if bytes.starts_with(b"ID3") {
        return true;
    }
    if bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0 {
        return true;
    }
    // 其它容器格式
    if bytes.starts_with(b"OggS") {
        return true;
    }
    if bytes.starts_with(b"RIFF") {
        return true;
    }
    if bytes.starts_with(b"fLaC") {
        return true;
    }
    bytes.starts_with(b"FORM")
}

/// 停掉当前正在播放的进程
fn stop_current() {
    // 锁中毒也要拿到里面的 Child，不然进程就没人收了
    let mut guard = PLAYER.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(mut child) = guard.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// 开启新的一轮播放：抢一个编号，并把正在响的那一段停掉。
///
/// 旧的一轮（还在 await 里）从 ACTIVE 读到编号变了，就会自己退出，
/// 既不会继续播下一段，也不会把属于新一轮的播放器进程误清掉。
fn begin_epoch() -> u64 {
    let epoch = EPOCH_SRC.fetch_add(1, Ordering::Relaxed);
    ACTIVE.store(epoch, Ordering::SeqCst);
    stop_current();
    epoch
}

fn epoch_alive(epoch: u64) -> bool {
    ACTIVE.load(Ordering::SeqCst) == epoch
}

fn temp_path(suffix: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
        "pot-tts-{}-{}.{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed),
        suffix
    ))
}

/// 清扫本进程遗留的临时文件（进程被强杀、panic 时留下的）。
/// 只删自己的，按 pid 前缀匹配，不碰别的程序和别的实例。
/// `min_age_secs` 用来留余地：正在播的那份刚写出来，不能动。
fn sweep_temp_files(min_age_secs: u64) {
    let dir = std::env::temp_dir();
    let prefix = format!("pot-tts-{}-", std::process::id());
    let entries = match fs::read_dir(&dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with(&prefix) {
            continue;
        }
        let old_enough = entry
            .metadata()
            .and_then(|m| m.modified())
            .map(|t| t.elapsed().map(|e| e.as_secs() >= min_age_secs).unwrap_or(false))
            .unwrap_or(false);
        if old_enough && fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    if removed > 0 {
        debug!("[audio] swept {} stale temp files", removed);
    }
}

/// 读掉播放器写到 stderr 的内容并写进日志。
/// 以前这里是 Stdio::null()，播放器报什么错全被吞掉，排查无从下手。
fn drain_stderr(err_path: &Path) {
    let text = fs::read_to_string(err_path).unwrap_or_default();
    let text = text.trim();
    if !text.is_empty() {
        warn!("[audio] player stderr: {}", text);
    }
}

/// 阻塞等当前播放结束（或被打断 / 超时）。
/// None 表示被打断（序号变了或被人停掉）。
fn wait_current(epoch: u64) -> Option<ExitStatus> {
    let started = Instant::now();
    loop {
        // 别的一轮接管了：不要再等，也不要把它的进程清掉
        if !epoch_alive(epoch) {
            return None;
        }
        let state = {
            let mut guard = PLAYER.lock().unwrap_or_else(|e| e.into_inner());
            match guard.as_mut() {
                Some(child) => match child.try_wait() {
                    Ok(Some(status)) => Some(Some(status)),
                    Ok(None) => None,
                    Err(e) => {
                        warn!("[audio] try_wait failed: {}", e);
                        Some(None)
                    }
                },
                // 被 stop_audio 拿走了
                None => Some(None),
            }
        };
        match state {
            // 进程还在跑
            None => {}
            Some(status) => {
                // 清记录时再查一次序号：从上面读到状态到现在，可能已经被新一轮
                // 接管并把它的播放器放进去了，不能把别人的进程抹掉。
                if epoch_alive(epoch) {
                    let mut guard = PLAYER.lock().unwrap_or_else(|e| e.into_inner());
                    *guard = None;
                }
                return status;
            }
        }
        if started.elapsed() > Duration::from_secs(MAX_PLAY_SECONDS) {
            warn!("[audio] playback exceeded {}s, killing", MAX_PLAY_SECONDS);
            stop_current();
            return None;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}

/// 播放一段音频（mp3 字节的 base64），播完才返回。
///
/// 前端在 Linux 上用不了 WebKit 的 WebAudio（AudioContext 一直是 interrupted，
/// 时钟不前进，完全没声），所以只能交给系统播放器。
///
/// 三个关键点：
/// 1. 先落盘成 .mp3 再播。播放器拿到普通文件路径才能正常 seek / 识别格式；
///    从 stdin 管道喂 mp3 对 libsndfile 是不保证支持的。
/// 2. 阻塞到播放结束才返回。否则前端连着调两次，第二次一进来就把第一段杀掉，
///    长文本连播永远只能听到第一句的开头。
/// 3. stderr 落文件并写进日志，播放器失败时能看见真实原因。
#[tauri::command]
pub async fn play_audio(data: String) -> Result<String, Error> {
    // 播放是阻塞动作（要等播完），放到阻塞线程池里跑，别把 UI 线程卡住。
    // 闭包返回值必须是 Send，所以内部先转成字符串错误，回到这里有 Error 再包一层。
    let joined = tauri::async_runtime::spawn_blocking(move || {
        play_blocking(data).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| {
        Error::Error(Box::new(std::io::Error::new(
            std::io::ErrorKind::Other,
            format!("audio task failed: {}", e),
        )))
    })?;

    joined.map_err(|msg| {
        Error::Error(Box::new(std::io::Error::new(
            std::io::ErrorKind::Other,
            msg,
        )))
    })
}

fn play_blocking(data: String) -> Result<String, Error> {
    let bytes = general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| Error::Error(Box::new(e)))?;

    if bytes.is_empty() {
        warn!("[audio] empty payload, nothing to play");
        return Err(Error::Error(Box::new(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "没有拿到音频数据（文本可能为空或该语言不支持）",
        ))));
    }
    // 拿到的不是音频（百度对空文本/纯标点会回 200 的 HTML 页或 0 字节），
    // 直接拦下来说清楚，不再硬塞给播放器让它静默退出
    if !looks_like_audio(&bytes) {
        warn!(
            "[audio] payload is not audio ({} bytes, head={:02x?})",
            bytes.len(),
            &bytes[..bytes.len().min(16)]
        );
        return Err(Error::Error(Box::new(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!(
                "拿到的不是音频（{} 字节）。文本可能只有标点/符号，或被接口拦截",
                bytes.len()
            ),
        ))));
    }

    // 先停掉上一次的播放，并抢占本轮编号
    let epoch = begin_epoch();

    // 上一次如果异常退出，临时文件会留在 /tmp，顺手清一下（只清 2 分钟前的）
    sweep_temp_files(120);

    let audio_path = temp_path("mp3");
    if let Err(e) = fs::write(&audio_path, &bytes) {
        return Err(Error::Error(Box::new(e)));
    }
    let file = audio_path.to_string_lossy().to_string();

    let mut tried = Vec::new();
    let result = try_players(&bytes, &file, epoch, &mut tried);

    let _ = fs::remove_file(&audio_path);
    result
}

fn try_players(
    bytes: &[u8],
    file: &str,
    epoch: u64,
    tried: &mut Vec<String>,
) -> Result<String, Error> {
    for player in PLAYERS {
        // 已被新一轮或 stop_audio 接管，不再尝试后面的播放器
        if !epoch_alive(epoch) {
            return Ok(String::new());
        }
        let err_path = temp_path("err");

        let mut command = Command::new(player);
        command
            .args(args_of(player, file))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(match fs::File::create(&err_path) {
                Ok(f) => Stdio::from(f),
                Err(_) => Stdio::null(),
            });
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let child = match command.spawn() {
            Ok(child) => child,
            Err(e) => {
                // 播放器不存在，换下一个
                debug!("[audio] {} unavailable: {}", player, e);
                tried.push(format!("{}: {}", player, e));
                let _ = fs::remove_file(&err_path);
                continue;
            }
        };

        // 先把进程登记到全局，再等它播完。登记前再确认一次本轮仍然有效：
        // 期间可能已经被新一轮或 stop_audio 接管，那就不该再把进程放进去。
        // 注意：这个锁只在这里和 wait_current 里短暂持有，不嵌套，不会死锁。
        let mut child = child;
        {
            let mut guard = PLAYER.lock().unwrap_or_else(|e| e.into_inner());
            if !epoch_alive(epoch) {
                drop(guard);
                let _ = child.kill();
                let _ = child.wait();
                return Ok(String::new());
            }
            *guard = Some(child);
        }

        let status = wait_current(epoch);
        drain_stderr(&err_path);
        let _ = fs::remove_file(&err_path);

        // 被接管或被打断：直接结束，不要把情况当成播放器失败
        if !epoch_alive(epoch) {
            return Ok(String::new());
        }

        match status {
            Some(s) if s.success() => {
                info!("[audio] played {} bytes via {}", bytes.len(), player);
                return Ok(player.to_string());
            }
            Some(s) => {
                tried.push(format!("{}: exited with {:?}", player, s.code()));
                warn!(
                    "[audio] {} failed on {} bytes (code {:?})",
                    player,
                    bytes.len(),
                    s.code()
                );
                // 失败就试下一个播放器
            }
            None => {
                // 被 stop_audio 打断，不算失败
                debug!("[audio] playback stopped by user");
                return Ok(player.to_string());
            }
        }
    }

    Err(Error::Error(Box::new(std::io::Error::new(
        std::io::ErrorKind::NotFound,
        format!(
            "没有可用的音频播放器（请安装 ffmpeg 或 pipewire-utils / pulseaudio-utils）: {}",
            tried.join("; ")
        ),
    ))))
}

/// 停止正在播放的音频
#[tauri::command]
pub fn stop_audio() {
    // 把 ACTIVE 换成一个不可能再被取到的值（0 = 没有任何一轮在播），
    // 正在 await 里的那一轮看到编号变了就会退出，不会接着播下一段。
    ACTIVE.store(0, Ordering::SeqCst);
    stop_current();
}

/// 退出前收拾干净：停掉正在响的播放器，删掉本进程的临时文件。
/// 不收拾的话，用户听了一半直接退出，播放器进程会继续响下去。
pub fn shutdown() {
    ACTIVE.store(0, Ordering::SeqCst);
    stop_current();
    // 退出时不再有东西在读，全部清掉
    sweep_temp_files(0);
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
