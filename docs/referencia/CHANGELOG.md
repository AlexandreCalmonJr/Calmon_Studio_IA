# Changelog — Calmon Studio

## Correções E2E (2026-12-06)

### Confiabilidade
- **Cache semântico:** correspondência agora exige sobreposição de palavras de conteúdo (além da similaridade de trigramas) e ignora prefixos instrucionais ("em uma frase", "explique"). Perguntas diferentes com o mesmo prefixo deixam de devolver a resposta de outra pergunta.
- **Roteamento de provedor:** o chat "Automático" deixa de falhar com `GEMINI_API_KEY não configurada` quando o agente aponta para Gemini sem chave; usa o provedor padrão do cofre/ambiente. Chave fornecida apenas por variável de ambiente passa a ser reconhecida.
- **Default NVIDIA:** alterado para `nvidia/nemotron-3.5-lightning-30b-a3b` (o anterior pendurava).
- **Modelo ao salvar chave:** smoke test curto do `default_model`; modelos descontinuados são recusados (422 `model_not_supported`) e instabilidade vira aviso, sem bloquear a chave. Modelos EOL conhecidos ficam ocultos do inventário.
- **Roteamento:** perguntas gerais usam o Maestro em vez do primeiro agente da lista (reconhece `calmon_master` e o alias persistido `jarvis_master`); "pesquise"/"arquitetura" não são mais confundidos com pedido de UI. Golden set com 42 frases reais protege o classificador.

### Estúdio Criativo
- **Planilhas com IA:** timeout curto (12 s) sem retry e fallback automático para o modelo pronto; o usuário sempre recebe um `.xlsx`.
- **Imagem/vídeo:** inventário de modelos passa a expor `capabilities`; seletores só listam modelos compatíveis. Requisições inválidas retornam 422 com códigos acionáveis (`model_not_image_capable`, `image_provider_missing`, `provider_timeout`, `content_blocked`).
- **UX:** aviso e CTA "Configurar chave" quando não há provedor de imagem/vídeo; timeouts do cliente ajustados ao servidor.

### Produto
- **Erros do chat:** mensagens técnicas (nomes de variáveis/chaves) não aparecem mais na bolha; detalhe fica em log e no run durável.
- **Login:** cards de perfil duplicados ("Shot User") são deduplicados por nome + perfil.
- **HUD:** contador de aprovações pendentes não sobrepõe mais o card de sistema; superfícies escuras do Assistente agora seguem o tema claro via tokens.
- **Repositório:** `.jarvis-brain/` (WAL/SHM) adicionado ao `.gitignore`.

### Testes
- Novos: `offlineBrainEngine.test.ts`, `providerVaultHelpers.test.ts`, `modelRouting.test.ts`, `modelCapabilities.test.ts`, `spreadsheetServer.test.ts`, `mediaRouter.test.ts`, `agentFallback.test.ts`.
- `npm run test:server`: 253/253 · `npm run typecheck`: limpo.

## v3.2.0 (2026-11-27)

### Novidades
- **Fim do PWA & App Mobile Android Nativo (Capacitor):**
  - Removido `vite-plugin-pwa`, `manifest.json` e `src/shared/pwa/`; fila offline migrada para `src/shared/network/`.
  - Projeto Android nativo (`android/`) com todas as 28 rotas do Calmon Studio, `ForegroundService`, Widget na tela inicial (`CalmonRemoteWidget`) e recebimento `ACTION_SEND`.
  - Ponte C++/NDK (`calmon_native_llm`) compilada via CMake para validação de modelos `.gguf` offline e configuração de Keystore Release.
- **Controle Remoto Estilo KDE Connect & Executor Admin:**
  - Trackpad WebSocket `/ws` com scroll de 2 dedos e Worker Win32 persistente via `stdin`.
  - **Screen Peek** ("Ver Tela do PC"), **Wake-on-LAN** (UDP porta 9), **Ring My Phone** ("Tocar Celular"), **Modo Apresentação** (Slides), **Sensor de Bateria** e **Descoberta LAN (UDP 41234)**.
  - Ações Administrativas Nível 2 protegidas por **Biometria Nativa** no Android e auditoria.
- **Sincronização Total Desktop ⇄ Mobile & Fallback de IA:**
  - `GET/POST /api/v1/sync/delta` sincronizando agentes, sessões de chat, skills e mídias; fallback automático para a IA do Desktop quando não houver modelo local no celular.
- **Auto-Updater Multi-Plataforma & Desktop Spotlight:**
  - `electron-updater` + `latest*.yml` (Windows/Linux/macOS), `checkAppUpdate`/`downloadAndInstallApk` (Android) e `UpdateBanner` global.
  - Atalho global **`Ctrl + Shift + Space`** com mini-janela flutuante *Always-on-Top*, Modo Tray turbinado e notificações nativas.
- **IA Avançada, Banco, Segurança & Documentação:**
  - Daemon pós-conversa do Hermes (`hermesDaemon.ts`), helper de *git worktree* (`worktreeAgentLoop.ts`), suporte `.calmonrules`/`CLAUDE.md` e bloco colapsável `<think>`.
  - Rate Limiting em rotas remotas/voz, `schema_migrations` versionado no SQLite, `PageShell.tsx`, `useVoiceCapture.ts`, `docs/` técnicos e tutoriais no `LearningCenterView`.
