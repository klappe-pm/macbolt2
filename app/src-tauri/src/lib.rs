//! The window. All logic is in bolt-core; the page can call two commands: `call` (any core command) and `notify`.
//!
//! Closing the window hides it and the process stays, so its caches are warm for the next visit. The Dock icon,
//! or the key combination saved as `shortcut` in settings.json, brings the window back; Quit in the app menu
//! (Cmd+Q) ends the process.

use serde_json::Value;
use tauri::Manager;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

/// The label of the one window, as `tauri.conf.json` names it.
const MAIN: &str = "main";

/// Runs one bolt-core command off the main thread. The page never gets a shell or the file system directly.
#[tauri::command]
async fn call(cmd: String, args: Option<Value>) -> Result<Value, String> {
    let args = args.unwrap_or(Value::Object(Default::default()));
    tauri::async_runtime::spawn_blocking(move || bolt_core::dispatch(&cmd, args).map_err(|e| format!("{e:#}")))
        .await
        .map_err(|e| format!("the command stopped unexpectedly: {e}"))?
}

/// Shows a macOS notification. The page calls it as `invoke("notify", { title, body })`. On the desktop no
/// permission is asked for; the plugin hands the notification to the system in the background, so `Ok` means
/// it was accepted, not that it was seen.
#[tauri::command]
fn notify(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| format!("could not show the notification: {e}"))
}

/// Whether an exit request should go ahead. The runtime asks with no code when the last window was destroyed,
/// which MacBolt does not want to end on: the process keeps its caches. A code comes from `AppHandle::exit` or
/// `restart` (the updater), which go ahead. Quit in the app menu (Cmd+Q) ends the app without asking.
fn should_exit(code: Option<i32>) -> bool {
    code.is_some()
}

/// What the window-state plugin remembers: size, position, maximised and fullscreen, but not whether the window
/// was visible. Quitting while the window is hidden must not start the next launch hidden.
fn remembered_state() -> StateFlags {
    StateFlags::all() & !StateFlags::VISIBLE
}

/// The `shortcut` setting as the shortcut plugin spells it: "option+space" becomes "Alt+Space". `None` for an
/// empty setting, for a double-tap such as "==" (only MacBolt for Mac watches typed keys), and for a key with
/// no modifier, which would take that key away from every other app.
fn combo(setting: &str) -> Option<String> {
    let parts: Vec<String> = setting.split('+').map(|p| p.trim().to_lowercase()).filter(|p| !p.is_empty()).collect();
    if parts.len() < 2 {
        return None;
    }
    let (key, mods) = parts.split_last()?;
    let mut out: Vec<String> = Vec::new();
    for m in mods {
        out.push(
            match m.as_str() {
                "option" | "opt" | "alt" | "⌥" => "Alt",
                "cmd" | "command" | "super" | "meta" | "⌘" => "Super",
                "ctrl" | "control" | "⌃" => "Control",
                "shift" | "⇧" => "Shift",
                _ => return None,
            }
            .to_string(),
        );
    }
    let key = match key.as_str() {
        "space" | "␣" => "Space".to_string(),
        "enter" | "return" | "↩" => "Enter".to_string(),
        "esc" | "escape" | "⎋" => "Escape".to_string(),
        "tab" | "⇥" => "Tab".to_string(),
        "up" | "down" | "left" | "right" => format!("Arrow{}{}", key[..1].to_uppercase(), &key[1..]),
        k if k.len() == 1 && k.chars().all(|c| c.is_ascii_alphanumeric()) => k.to_uppercase(),
        k if k.starts_with('f') && k[1..].parse::<u8>().map(|n| (1..=24).contains(&n)).unwrap_or(false) => k.to_uppercase(),
        _ => return None,
    };
    out.push(key);
    Some(out.join("+"))
}

/// The shortcut setting right now, read from the settings file MacBolt shares with MacBolt for Mac.
fn wanted_shortcut() -> String {
    bolt_core::util::settings().get("shortcut").and_then(|v| v.as_str()).unwrap_or("").trim().to_string()
}

/// Registers the saved shortcut, replacing whatever was registered before. Says what went wrong on stderr; a
/// shortcut the system refuses (another app holds it) must not stop MacBolt from starting.
fn apply_shortcut(app: &tauri::AppHandle, setting: &str) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let Some(spelled) = combo(setting) else {
        if !setting.is_empty() {
            eprintln!("MacBolt 2 uses a key combination such as option+space as its shortcut; {setting:?} is left to MacBolt for Mac");
        }
        return;
    };
    if let Err(e) = gs.register(spelled.as_str()) {
        eprintln!("The shortcut {setting:?} ({spelled}) could not be registered: {e}");
    }
}

/// Re-reads the shortcut setting every few seconds, so a change saved in Settings (or by MacBolt for Mac)
/// takes effect without a restart.
fn watch_shortcut(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut current = wanted_shortcut();
        loop {
            std::thread::sleep(std::time::Duration::from_secs(5));
            let now = wanted_shortcut();
            if now != current {
                current = now;
                apply_shortcut(&app, &current);
            }
        }
    });
}

/// The shortcut brings the window forward, or hides it when it is already in front.
fn toggle_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let in_front = window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
        if in_front {
            let _ = window.hide();
            return;
        }
    }
    show_main(app);
}

/// Shows the main window and brings it forward.
fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(remembered_state()).build())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        toggle_main(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
            apply_shortcut(&handle, &wanted_shortcut());
            watch_shortcut(handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![call, notify])
        .on_window_event(|window, event| {
            // Closing the main window hides it; the process stays so the next visit is quick.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN {
                    api.prevent_close();
                    let _ = window.hide();
                    // Quit is rare now, so keep the size and place on disk here as well, not only at exit.
                    let _ = window.app_handle().save_window_state(remembered_state());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while starting MacBolt")
        .run(|app, event| match event {
            // The Dock icon, or opening the app again, brings the window back.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => show_main(app),
            // The runtime asks to exit when the last window is gone. MacBolt keeps running; only Quit ends it.
            tauri::RunEvent::ExitRequested { code, api, .. } => {
                if !should_exit(code) {
                    api.prevent_exit();
                }
            }
            // Nothing MacBolt started to read something should go on without it.
            tauri::RunEvent::Exit => bolt_core::util::stop_running(),
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_window_going_does_not_end_the_process() {
        assert!(!should_exit(None));
    }

    #[test]
    fn a_programmatic_exit_or_restart_ends_the_process() {
        assert!(should_exit(Some(0)));
        assert!(should_exit(Some(tauri::RESTART_EXIT_CODE)));
    }

    #[test]
    fn the_shortcut_setting_is_spelled_for_the_system_or_left_alone() {
        assert_eq!(combo("option+space").as_deref(), Some("Alt+Space"));
        assert_eq!(combo("Cmd+Shift+b").as_deref(), Some("Super+Shift+B"));
        assert_eq!(combo("ctrl + f12").as_deref(), Some("Control+F12"));
        assert_eq!(combo("⌥+⌘+up").as_deref(), Some("Alt+Super+ArrowUp"));
        assert_eq!(combo("=="), None, "a double-tap is for MacBolt for Mac");
        assert_eq!(combo(""), None);
        assert_eq!(combo("space"), None, "a bare key would be taken from every app");
        assert_eq!(combo("option+"), None);
        assert_eq!(combo("hyper+space"), None);
    }

    #[test]
    fn the_window_state_remembers_size_and_place_but_not_visibility() {
        let flags = remembered_state();
        assert!(flags.contains(StateFlags::SIZE));
        assert!(flags.contains(StateFlags::POSITION));
        assert!(flags.contains(StateFlags::MAXIMIZED));
        assert!(!flags.contains(StateFlags::VISIBLE));
    }
}
