use std::net::SocketAddr;
use std::sync::Arc;

use calmon_api::{build_app, state::AppState};
use calmon_storage::ReadOnlyDb;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_max_level(tracing::Level::INFO)
        .init();

    let port: u16 = std::env::var("CALMON_AXUM_PORT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(4310);

    let mut state = AppState::from_env();

    // O launcher Tauri ativa a flag para migrar bancos existentes. Em dev/manual,
    // um banco ausente é inicializado na primeira execução; bancos existentes só
    // migram com opt-in. O fluxo usa lease e backup verificado antes de escrever.
    let db_path = calmon_storage::database_path_from_env();
    let auto_migrate = std::env::var("CALMON_SQLITE_AUTO_MIGRATE").as_deref() == Ok("1");
    if auto_migrate || !db_path.exists() {
        let data_dir = std::env::var_os("SQLITE_DATA_DIR")
            .map(std::path::PathBuf::from)
            .or_else(|| db_path.parent().map(std::path::Path::to_path_buf))
            .unwrap_or_else(|| std::path::PathBuf::from("."));
        let backups_dir = std::env::var_os("CALMON_SQLITE_BACKUPS_DIR")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| data_dir.join("backups").join("sqlite"));
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
            .min(i64::MAX as u128) as i64;
        let migration_path = db_path.clone();
        let report = tokio::task::spawn_blocking(move || {
            calmon_storage::migrate_product_database_at_path(&migration_path, &backups_dir, now_ms)
        })
        .await??;
        tracing::info!(
            path = %db_path.display(),
            baseline_versions = ?report.baseline_versions,
            applied_versions = ?report.migration.applied_versions,
            current_version = report.migration.current_version,
            workspace_databases_migrated = report.workspace_databases_migrated.len(),
            backup = ?report.backup.as_ref().map(|backup| backup.path.display().to_string()),
            "Migrações SQLite do banco principal concluídas"
        );
    }

    match ReadOnlyDb::connect_from_env().await {
        Ok(storage) => {
            tracing::info!(
                path = %storage.path().display(),
                "SQLite aberto em modo somente leitura"
            );
            state = state.with_storage(Arc::new(storage));
        }
        Err(err) => {
            // O processo continua de pé: rotas que exigem sessão responderão
            // 503 até o banco existir.
            tracing::warn!(error = %err, "SQLite indisponível para autenticação");
        }
    }

    // Blueprints versionados (idempotente): garante os 44 agentes em
    // `agents_list` e os pacotes em `agent_cores`, sem sobrescrever dados.
    if db_path.is_file() {
        let seed_path = db_path.clone();
        match tokio::task::spawn_blocking(move || {
            calmon_api::routes::agents::seed_agent_blueprints(&seed_path)
        })
        .await
        {
            Ok(Ok(added)) if added > 0 => {
                tracing::info!(added, "Agentes de blueprint semeados");
            }
            Ok(Ok(_)) => {}
            Ok(Err(error)) => {
                tracing::warn!(error = %error, "Falha ao semear os agentes de blueprint");
            }
            Err(error) => {
                tracing::warn!(error = %error, "Falha ao semear os agentes de blueprint");
            }
        }
    }

    // Skills dos estúdios (idempotente): libera as ferramentas do Estúdio
    // para os agentes e orienta a publicar a mídia gerada no chat.
    if db_path.is_file() {
        let seed_path = db_path.clone();
        match tokio::task::spawn_blocking(move || -> Result<usize, calmon_storage::StorageError> {
            let repo = calmon_storage::SkillsRepository::writable(&seed_path)?;
            let mut skills_state = repo.load_skills_state()?;
            let now = repo.now_iso()?;
            repo.ensure_studio_skills_sync(&mut skills_state, &now)
        })
        .await
        {
            Ok(Ok(added)) if added > 0 => {
                tracing::info!(added, "Skills dos estúdios semeadas");
            }
            Ok(Ok(_)) => {}
            Ok(Err(error)) => {
                tracing::warn!(error = %error, "Falha ao semear as skills dos estúdios");
            }
            Err(error) => {
                tracing::warn!(error = %error, "Falha ao semear as skills dos estúdios");
            }
        }
    }

    // Semeia identidade/perfil padrão e o workspace inicial em banco limpo
    // (idempotente; não altera dados existentes).
    if db_path.is_file() {
        let seed_path = db_path.clone();
        match tokio::task::spawn_blocking(move || -> Result<(), String> {
            let repo = calmon_storage::BrainRepository::writable(&seed_path)
                .map_err(|error| error.to_string())?;
            repo.ensure_default_identity_and_profile()
                .map_err(|error| error.to_string())?;
            let workspaces_dir = seed_path
                .parent()
                .unwrap_or_else(|| std::path::Path::new("."))
                .join("workspaces");
            let registry = calmon_storage::WorkspaceRegistry::open(&seed_path, workspaces_dir)
                .map_err(|error| error.to_string())?;
            registry
                .ensure_default_workspace()
                .map_err(|error| error.to_string())?;
            Ok(())
        })
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                tracing::warn!(error = %error, "Falha ao semear o Cérebro padrão");
            }
            Err(error) => {
                tracing::warn!(error = %error, "Falha ao semear o Cérebro padrão");
            }
        }
    }

    // Servidor Python como componente de primeira classe: o supervisor sobe
    // o worker quando habilitado (mesmo autostart do Node).
    state = state.with_python_supervisor(Arc::new(
        calmon_api::control_plane::python_supervisor::PythonSupervisor::from_env(),
    ));
    if let Some(supervisor) = state.python_supervisor.clone() {
        supervisor.autostart().await;
    }

    // Retoma automaticamente a projeção SQLite → Chroma após o Worker ficar pronto.
    calmon_api::routes::knowledge::autostart_rag_outbox(&state);

    // Daemon 24/7 do agendador: sobe só no processo dono das escritas do
    // Cérebro (o Express desliga o dele no mesmo cenário, em brainRouter.ts).
    calmon_api::routes::brain::autostart_scheduler_daemon(&state);
    // Timers persistidos usam o lease do domínio assistant e notificam via WS.
    calmon_api::routes::assistant::autostart_timer_daemon(&state);

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    tracing::info!(port, "calmon-api (Axum) ouvindo em 127.0.0.1");

    // ConnectInfo alimenta o X-Forwarded-For do frontdoor (o Express continua
    // vendo o IP real do cliente para rate limits e logs).
    axum::serve(
        listener,
        build_app(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;
    Ok(())
}
