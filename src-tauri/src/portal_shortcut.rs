//! Global shortcuts on Wayland, through `org.freedesktop.portal.GlobalShortcuts`.
//!
//! tao's global shortcut manager grabs X11 keys with XGrabKey. Under a native
//! Wayland session that grab never happens, so every shortcut pot tries to
//! register fails — which is exactly what happens on KDE Plasma. The supported
//! way is to ask the desktop for the shortcut through the portal: the compositor
//! owns the key binding, the user confirms it once in a dialog, and the binding
//! survives restarts because KGlobalAccel stores it per app id.
//!
//! Flow, all on one D-Bus connection (the portal ties the app id to a *peer*, so
//! every call must come from the same connection):
//!
//!   Register(app_id)   -> tell the portal who we are (must happen first)
//!   CreateSession      -> returns a session handle
//!   BindShortcuts      -> show the confirmation dialog once, bind the keys
//!   ConfigureShortcuts -> open System Settings on pot's shortcut page
//!
//! `Activated` signals are then forwarded to the same actions the X11 path used.
//!
//! `dbus::blocking::Connection` is not `Sync`, so it cannot live in a static.
//! One worker thread owns it and everything else talks to that thread over
//! channels.

use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use dbus::arg::{Iter, PropMap, ReadAll, RefArg, TypeMismatchError, Variant};
use dbus::blocking::Connection;
use dbus::channel::Token;
use dbus::message::MatchRule;
use dbus::{Message, Path};
use log::{info, warn};

const PORTAL_DEST: &str = "org.freedesktop.portal.Desktop";
const PORTAL_PATH: &str = "/org/freedesktop/portal/desktop";
const REGISTRY_IFACE: &str = "org.freedesktop.host.portal.Registry";
const SHORTCUTS_IFACE: &str = "org.freedesktop.portal.GlobalShortcuts";
const REQUEST_IFACE: &str = "org.freedesktop.portal.Request";

/// The four shortcuts pot knows about: portal id, default trigger, and the label
/// shown in the confirmation dialog (English, Chinese).
///
/// The ids are what KGlobalAccel stores, so they must stay stable across
/// releases — renaming one loses the user's binding.
const SHORTCUTS: [(&str, &str, &str, &str); 4] = [
    (
        "selection_translate",
        "LOGO+ALT+S",
        "Translate selection",
        "划词翻译",
    ),
    (
        "input_translate",
        "LOGO+ALT+I",
        "Translate input",
        "输入翻译",
    ),
    (
        "ocr_recognize",
        "LOGO+ALT+O",
        "Recognize text",
        "文字识别",
    ),
    (
        "ocr_translate",
        "LOGO+ALT+T",
        "Translate screenshot",
        "截图翻译",
    ),
];

/// The `Response` signal of a portal Request: `(u response, a{sv} results)`.
///
/// `dbus` runs `ReadAll` on the whole message, so a multi-argument signal needs
/// its own struct; reading a single `u` out of the iterator would trip over the
/// type check.
struct RequestResponse {
    status: u32,
    results: PropMap,
}

impl ReadAll for RequestResponse {
    fn read(i: &mut Iter) -> Result<Self, TypeMismatchError> {
        Ok(RequestResponse {
            status: i.read()?,
            results: i.read()?,
        })
    }
}

/// The `Activated` signal:
/// `(o session_handle, s shortcut_id, t timestamp, a{sv} options)`.
struct Activated {
    shortcut_id: String,
}

impl ReadAll for Activated {
    fn read(i: &mut Iter) -> Result<Self, TypeMismatchError> {
        let _session: Path = i.read()?;
        let shortcut_id: String = i.read()?;
        // Timestamp and options are not needed; `ReadAll` may leave the rest of
        // the message unread.
        Ok(Activated { shortcut_id })
    }
}

/// A subscription to one Request's `Response` signal.
struct Waiter {
    token: Token,
    rx: Receiver<RequestResponse>,
    path: String,
}

enum Command {
    Bind(Sender<Result<(), String>>),
    Configure(Sender<Result<(), String>>),
}

static COMMANDS: OnceLock<Mutex<Option<Sender<Command>>>> = OnceLock::new();

/// Is this a Wayland session? The portal is the only option there.
pub fn is_wayland() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var("XDG_SESSION_TYPE")
            .map(|v| v.eq_ignore_ascii_case("wayland"))
            .unwrap_or(false)
}

fn token(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    // A portal token has to be a valid object path element: [A-Za-z0-9_].
    format!("pot_{}_{}_{}", prefix, std::process::id(), nanos)
}

/// The app id the portal associates with pot.
///
/// It has to resolve to `<id>.desktop`, and the portal validates that before it
/// accepts the registration, so this is deliberately the desktop file's base
/// name and not the tauri bundle identifier. `pot.desktop` ships in every
/// release, including upgrades from older packages, which keeps the portal
/// registration working even before the new file name is installed.
fn app_id() -> String {
    "pot".to_string()
}

/// Label for the dialog, in the UI language when we have it.
fn description(en: &str, zh: &str) -> String {
    let lang = crate::config::get("app_language")
        .and_then(|v| v.as_str().map(|s| s.to_string()))
        .unwrap_or_default();
    if lang.to_lowercase().starts_with("zh") {
        zh.to_string()
    } else {
        en.to_string()
    }
}

/// Subscribe to the `Response` signal of our own request object.
///
/// This has to happen *before* the method call: a signal that arrives while no
/// match is installed is simply dropped, and the request would then stall until
/// the timeout.
fn watch_response(
    conn: &Connection,
    sender: &str,
    handle_token: &str,
) -> Result<Waiter, String> {
    let path = format!("{}/request/{}/{}", PORTAL_PATH, sender, handle_token);

    let (tx, rx) = mpsc::channel();
    let mut rule = MatchRule::new_signal(REQUEST_IFACE, "Response");
    rule.path = Some(Path::from(path.clone()));

    let tx = Mutex::new(tx);
    let token = conn
        .add_match(
            rule,
            move |response: RequestResponse, _conn: &Connection, _msg: &Message| {
                if let Ok(tx) = tx.lock() {
                    let _ = tx.send(response);
                }
                true
            },
        )
        .map_err(|e| format!("Add D-Bus match failed: {e}"))?;

    Ok(Waiter { token, rx, path })
}

/// Block until the request finishes and return its status.
///
/// Status 0 is success, 1 means the user cancelled, 2 is a failure.
fn wait_response(conn: &Connection, waiter: Waiter, timeout: Duration) -> Result<RequestResponse, String> {
    let deadline = SystemTime::now() + timeout;
    let result = loop {
        match waiter.rx.try_recv() {
            Ok(response) => break Ok(response),
            Err(mpsc::TryRecvError::Disconnected) => {
                break Err("D-Bus signal channel closed".to_string())
            }
            Err(mpsc::TryRecvError::Empty) => {}
        }
        if SystemTime::now() > deadline {
            break Err(format!(
                "Timed out waiting for the desktop on {}",
                waiter.path
            ));
        }
        // Drives the callback installed above.
        if let Err(e) = conn.process(Duration::from_millis(100)) {
            break Err(format!("D-Bus connection error: {e}"));
        }
    };

    let _ = conn.remove_match(waiter.token);
    result
}

/// Everything the worker thread owns.
struct Worker {
    conn: Connection,
    /// D-Bus unique name without the leading ':' and with '.' replaced by '_'.
    /// The portal builds request and session object paths out of it.
    sender: String,
    session: Path<'static>,
}

impl Worker {
    fn connect(app_id: &str) -> Result<Self, String> {
        let conn =
            Connection::new_session().map_err(|e| format!("Connect to session bus failed: {e}"))?;

        let sender = conn
            .unique_name()
            .to_string()
            .trim_start_matches(':')
            .replace('.', "_");

        // Register the app id before anything else: the portal attaches an id to
        // the connection on first use and refuses later attempts. Without it the
        // shortcut session is rejected outright ("An app id is required"),
        // because pot is started from a terminal or an autostart unit, so the
        // portal cannot map the process to a desktop file by itself.
        let reg = conn.with_proxy(PORTAL_DEST, PORTAL_PATH, Duration::from_secs(5));
        let options: PropMap = HashMap::new();
        match reg.method_call::<(), _, _, _>(REGISTRY_IFACE, "Register", (app_id, options)) {
            Ok(()) => info!("Registered app id with the portal: {}", app_id),
            Err(e) => {
                // A repeated call (portal restart, second invocation) fails but
                // leaves the previous id in place, so this is not fatal.
                warn!("Portal app id registration failed: {}", e);
            }
        }

        // --- CreateSession --------------------------------------------------
        let handle_token = token("create");
        let mut options: PropMap = HashMap::new();
        options.insert(
            "handle_token".to_string(),
            Variant(Box::new(handle_token.clone())),
        );
        // The portal prefers this token for the session object path, and falls
        // back to a generated one when it is taken — so the handle still has to
        // be read out of the response.
        options.insert(
            "session_handle_token".to_string(),
            Variant(Box::new(token("session"))),
        );

        let waiter = watch_response(&conn, &sender, &handle_token)?;
        let proxy = conn.with_proxy(PORTAL_DEST, PORTAL_PATH, Duration::from_secs(30));
        proxy
            .method_call::<(), _, _, _>(SHORTCUTS_IFACE, "CreateSession", (options,))
            .map_err(|e| format!("CreateSession failed: {e}"))?;

        let response = wait_response(&conn, waiter, Duration::from_secs(15))?;
        if response.status != 0 {
            return Err(format!(
                "The desktop refused the shortcut session (status {})",
                response.status
            ));
        }
        let session = response
            .results
            .get("session_handle")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "The desktop returned no session handle".to_string())?;
        let session = Path::from(session.to_string());
        info!("GlobalShortcuts session: {}", session);

        Ok(Worker {
            conn,
            sender,
            session,
        })
    }

    fn bind(&self) -> Result<(), String> {
        let mut list: Vec<(String, PropMap)> = Vec::new();
        for (id, preferred, en, zh) in SHORTCUTS.iter() {
            let mut props: PropMap = HashMap::new();
            props.insert(
                "description".to_string(),
                Variant(Box::new(description(en, zh))),
            );
            props.insert(
                "preferred_trigger".to_string(),
                Variant(Box::new(preferred.to_string())),
            );
            list.push((id.to_string(), props));
        }

        let handle_token = token("bind");
        let mut options: PropMap = HashMap::new();
        options.insert(
            "handle_token".to_string(),
            Variant(Box::new(handle_token.clone())),
        );

        let waiter = watch_response(&self.conn, &self.sender, &handle_token)?;
        let proxy = self
            .conn
            .with_proxy(PORTAL_DEST, PORTAL_PATH, Duration::from_secs(120));
        // BindShortcuts may be called once per session. KDE only shows the
        // confirmation dialog when it sees a shortcut id it has not bound
        // before, so a restart with unchanged ids stays silent.
        proxy
            .method_call::<(), _, _, _>(
                SHORTCUTS_IFACE,
                "BindShortcuts",
                (self.session.clone(), list, String::new(), options),
            )
            .map_err(|e| format!("BindShortcuts failed: {e}"))?;

        // The user may take a while in the dialog, so allow a long wait.
        let response = wait_response(&self.conn, waiter, Duration::from_secs(180))?;
        match response.status {
            0 => Ok(()),
            1 => Err("The shortcut dialog was cancelled".to_string()),
            status => Err(format!("Binding shortcuts failed (status {status})")),
        }
    }

    fn configure(&self) -> Result<(), String> {
        let options: PropMap = HashMap::new();
        let proxy = self
            .conn
            .with_proxy(PORTAL_DEST, PORTAL_PATH, Duration::from_secs(15));
        proxy
            .method_call::<(), _, _, _>(
                SHORTCUTS_IFACE,
                "ConfigureShortcuts",
                (self.session.clone(), String::new(), options),
            )
            .map_err(|e| format!("ConfigureShortcuts failed: {e}"))
    }
}

/// Subscribe to `Activated`, then serve commands until the channel closes.
///
/// Signals and commands share one loop, so no second listener thread is needed:
/// each iteration drains pending signals through `process` and then handles at
/// most one queued command.
fn run_worker(worker: Worker, app: tauri::AppHandle, rx: Receiver<Command>) {
    let mut rule = MatchRule::new_signal(SHORTCUTS_IFACE, "Activated");
    // The signal is emitted on the portal object, not on the session: the
    // session handle is its first *argument*. Matching on the session path here
    // silently drops every activation.
    rule.path = Some(Path::from(PORTAL_PATH));

    let app_handle = app.clone();
    if let Err(e) = worker.conn.add_match(
        rule,
        move |activated: Activated, _conn: &Connection, _msg: &Message| {
            let shortcut_id = activated.shortcut_id;
            info!("Global shortcut activated: {}", shortcut_id);

            let handle = app_handle.clone();
            // Windows have to be created on the main thread.
            let _ = handle.run_on_main_thread(move || match shortcut_id.as_str() {
                "selection_translate" => crate::window::selection_translate(),
                "input_translate" => crate::window::input_translate(),
                "ocr_recognize" => crate::window::ocr_recognize(),
                "ocr_translate" => crate::window::ocr_translate(),
                other => warn!("Unknown shortcut id: {}", other),
            });
            true
        },
    ) {
        warn!("Failed to subscribe to shortcut signals: {}", e);
    }

    info!("Listening for portal shortcut activations");
    loop {
        let _ = worker.conn.process(Duration::from_millis(200));
        match rx.recv_timeout(Duration::from_millis(1)) {
            Ok(Command::Bind(reply)) => {
                let _ = reply.send(worker.bind());
            }
            Ok(Command::Configure(reply)) => {
                let _ = reply.send(worker.configure());
            }
            Err(_) => {}
        }
    }
}

/// Register and bind in the background, then start listening.
///
/// Returns immediately: on first run the desktop shows a confirmation dialog,
/// which must not block start-up.
pub fn start(app: tauri::AppHandle) -> Result<(), String> {
    let (tx, rx) = mpsc::channel::<Command>();
    let commands = COMMANDS.get_or_init(|| Mutex::new(None));
    if let Ok(mut slot) = commands.lock() {
        *slot = Some(tx);
    }

    thread::spawn(move || {
        let app_id = app_id();
        let worker = match Worker::connect(&app_id) {
            Ok(worker) => worker,
            Err(e) => {
                warn!("Wayland global shortcuts unavailable: {}", e);
                return;
            }
        };
        match worker.bind() {
            Ok(()) => info!("Global shortcuts bound through the desktop portal"),
            Err(e) => warn!("Binding global shortcuts failed: {}", e),
        }
        run_worker(worker, app, rx);
    });

    Ok(())
}

fn command_sender() -> Result<Sender<Command>, String> {
    COMMANDS
        .get()
        .and_then(|m| m.lock().ok().and_then(|g| g.clone()))
        .ok_or_else(|| "Shortcuts are not running".to_string())
}

/// Ask the desktop to re-read its bindings, e.g. after the user edited them.
pub fn rebind() -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    command_sender()?
        .send(Command::Bind(tx))
        .map_err(|_| "Shortcut worker stopped".to_string())?;
    rx.recv_timeout(Duration::from_secs(200))
        .map_err(|_| "Shortcut worker did not answer".to_string())?
}

/// Open System Settings on pot's shortcut page, where the user can rebind.
pub fn configure() -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    command_sender()?
        .send(Command::Configure(tx))
        .map_err(|_| "Shortcut worker stopped".to_string())?;
    rx.recv_timeout(Duration::from_secs(20))
        .map_err(|_| "Shortcut worker did not answer".to_string())?
}

/// The shortcuts this build registers, as `(id, description)`, for display.
pub fn shortcut_list() -> Vec<(String, String)> {
    SHORTCUTS
        .iter()
        .map(|(id, _, en, zh)| (id.to_string(), description(en, zh)))
        .collect()
}
