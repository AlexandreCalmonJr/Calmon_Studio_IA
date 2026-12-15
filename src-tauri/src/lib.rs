mod commands;
mod runtime;
mod state;

use tauri::{Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    // Deve ser o primeiro plugin: garante uma única instância do app.
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
      if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
      }
    }))
    .plugin(tauri_plugin_notification::init())
    .plugin(tauri_plugin_global_shortcut::Builder::new().build())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_opener::init())
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      // Estado do backend local + inicialização assíncrona (dev: Express já
      // rodando; produção: sidecar Node com porta efêmera e readiness).
      app.manage(state::AppState::default());
      let handle = app.handle().clone();
      tauri::async_runtime::spawn(async move {
        commands::backend::initialize_backend(handle).await;
      });

      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      commands::backend::get_backend_endpoint
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
        if let Some(state) = app.try_state::<state::AppState>() {
          state.shutdown();
        }
      }
    });
}
