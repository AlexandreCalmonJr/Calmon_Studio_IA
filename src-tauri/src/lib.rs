mod commands;
mod platform;
mod runtime;
mod security;
mod state;

use tauri::{Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    // Deve ser o primeiro plugin: garante uma única instância do app.
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
      commands::window::show_main_window(app);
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

      // Tray, ciclo de vida das janelas e atalho global do Spotlight. Falhas
      // aqui degradam a experiência (ex.: atalho já em uso), mas não impedem
      // o app de abrir.
      if let Err(err) = commands::system::setup_tray(app.handle()) {
        log::error!("Tray indisponível: {err}");
      }
      commands::window::setup_window_lifecycle(app.handle());
      commands::window::register_spotlight_shortcut(app.handle());

      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      commands::backend::get_backend_endpoint,
      commands::files::open_allowed_app,
      commands::files::reveal_in_explorer,
      commands::files::open_validated_file,
      commands::maintenance::lock_workstation,
      commands::maintenance::read_clipboard_text,
      commands::maintenance::run_uac_update,
      commands::maintenance::run_winget_install,
      commands::media::media_key,
      commands::media::set_system_volume,
      commands::media::set_audio_ducking,
      commands::window::sync_spotlight_url,
      commands::window::is_main_window_hidden,
      commands::system::show_notification
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
        // Nada de `unregister_all` do atalho global aqui: o plugin enfileira a
        // operação no event loop e bloqueia esperando a resposta; como este
        // callback roda na thread principal, o app nunca terminaria de sair.
        // O SO libera o hotkey quando o processo encerra.
        if let Some(state) = app.try_state::<state::AppState>() {
          state.shutdown();
        }
      }
    });
}
