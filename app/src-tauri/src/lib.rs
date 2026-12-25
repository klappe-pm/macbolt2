//! The window. All logic is in bolt-core; the page can call exactly one command, `call`.

use serde_json::Value;

/// Runs one bolt-core command off the main thread. The page never gets a shell or the file system directly.
#[tauri::command]
async fn call(cmd: String, args: Option<Value>) -> Result<Value, String> {
    let args = args.unwrap_or(Value::Object(Default::default()));
    tauri::async_runtime::spawn_blocking(move || bolt_core::dispatch(&cmd, args).map_err(|e| format!("{e:#}")))
        .await
        .map_err(|e| format!("the command stopped unexpectedly: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![call])
        .build(tauri::generate_context!())
        .expect("error while starting MacBolt")
        .run(|_, event| {
            // Nothing MacBolt started to read something should go on without it.
            if let tauri::RunEvent::Exit = event {
                bolt_core::util::stop_running();
            }
        });
}
