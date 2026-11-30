use crate::config::{get, set};
use crate::window::{input_translate, ocr_recognize, ocr_translate, selection_translate};
use crate::APP;
use log::{info, warn};
use tauri::{AppHandle, GlobalShortcutManager};

fn register<F>(app_handle: &AppHandle, name: &str, handler: F, key: &str) -> Result<(), String>
where
    F: Fn() + Send + 'static,
{
    let hotkey = {
        if key.is_empty() {
            match get(name) {
                Some(v) => v.as_str().unwrap().to_string(),
                None => {
                    set(name, "");
                    String::new()
                }
            }
        } else {
            key.to_string()
        }
    };

    if !hotkey.is_empty() {
        match app_handle
            .global_shortcut_manager()
            .register(hotkey.as_str(), handler)
        {
            Ok(()) => {
                info!("Registered global shortcut: {} for {}", hotkey, name);
            }
            Err(e) => {
                warn!("Failed to register global shortcut: {} {:?}", hotkey, e);
                return Err(e.to_string());
            }
        };
    }
    Ok(())
}

/// Do the key bindings belong to the desktop instead of to us?
///
/// On Wayland they do: tao grabs X11 keys, and a native Wayland session never
/// delivers those grabs, so every shortcut would fail to register. The portal
/// path hands ownership to the compositor, which is the only supported way.
pub fn uses_portal() -> bool {
    #[cfg(target_os = "linux")]
    {
        crate::portal_shortcut::is_wayland()
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// Register all four shortcuts (or hand the job to the desktop).
pub fn register_shortcut(shortcut: &str) -> Result<(), String> {
    let app_handle = APP.get().unwrap();

    if uses_portal() {
        #[cfg(target_os = "linux")]
        {
            // The portal binds all four at once; there is no per-shortcut call.
            return if shortcut == "all" {
                crate::portal_shortcut::start(app_handle.clone())
            } else {
                Ok(())
            };
        }
    }

    match shortcut {
        "hotkey_selection_translate" => register(
            app_handle,
            "hotkey_selection_translate",
            selection_translate,
            "",
        )?,
        "hotkey_input_translate" => {
            register(app_handle, "hotkey_input_translate", input_translate, "")?
        }
        "hotkey_ocr_recognize" => register(app_handle, "hotkey_ocr_recognize", ocr_recognize, "")?,
        "hotkey_ocr_translate" => register(app_handle, "hotkey_ocr_translate", ocr_translate, "")?,
        "all" => {
            register(
                app_handle,
                "hotkey_selection_translate",
                selection_translate,
                "",
            )?;
            register(app_handle, "hotkey_input_translate", input_translate, "")?;
            register(app_handle, "hotkey_ocr_recognize", ocr_recognize, "")?;
            register(app_handle, "hotkey_ocr_translate", ocr_translate, "")?;
        }
        _ => {}
    }
    Ok(())
}

#[tauri::command]
pub fn register_shortcut_by_frontend(name: &str, shortcut: &str) -> Result<(), String> {
    let app_handle = APP.get().unwrap();

    if uses_portal() {
        // The desktop owns the binding. Storing the key only sets the trigger we
        // propose the next time the desktop asks, so all we do is remember it and
        // ask the desktop to re-read.
        set(name, shortcut);
        #[cfg(target_os = "linux")]
        {
            return crate::portal_shortcut::rebind();
        }
        #[cfg(not(target_os = "linux"))]
        {
            return Ok(());
        }
    }

    match name {
        "hotkey_selection_translate" => register(
            app_handle,
            "hotkey_selection_translate",
            selection_translate,
            shortcut,
        )?,
        "hotkey_input_translate" => register(
            app_handle,
            "hotkey_input_translate",
            input_translate,
            shortcut,
        )?,
        "hotkey_ocr_recognize" => {
            register(app_handle, "hotkey_ocr_recognize", ocr_recognize, shortcut)?
        }
        "hotkey_ocr_translate" => {
            register(app_handle, "hotkey_ocr_translate", ocr_translate, shortcut)?
        }
        _ => {}
    }
    Ok(())
}

/// True when the desktop owns the key bindings (Wayland with the portal).
#[tauri::command]
pub fn is_portal_shortcuts() -> bool {
    uses_portal()
}

/// Open the desktop's own shortcut settings for pot.
#[tauri::command]
pub fn portal_shortcut_configure() -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        return crate::portal_shortcut::configure();
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err("Not supported on this platform".to_string())
    }
}

/// The shortcuts this build asks the desktop for, as `(id, label)`.
#[tauri::command]
pub fn portal_shortcut_list() -> Vec<(String, String)> {
    #[cfg(target_os = "linux")]
    {
        return crate::portal_shortcut::shortcut_list();
    }
    #[cfg(not(target_os = "linux"))]
    {
        Vec::new()
    }
}
