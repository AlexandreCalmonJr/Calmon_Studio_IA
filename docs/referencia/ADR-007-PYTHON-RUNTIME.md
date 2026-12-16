# ADR-007 — Empacotamento do runtime Python

**Status:** Aceito · 2026-12-15

## Contexto

O worker Python (`services/python-worker`) é opcional e hoje depende de um venv com dependências instaladas (`npm run sidecar:install`). O instalador desktop não embute Python nem deps, e a resolução atual do venv usa `appRoot/.venv` — caminho que, no app empacotado, cai em `resources` (possivelmente somente leitura). Sem o worker, RAG vetorial real, embeddings locais, TTS/STT locais e extração de fatos ficam indisponíveis, mas o app continua funcionando.

O plano exige: usuário final não instala Node/Python para funcionalidades básicas; modelos gigantes fora do instalador.

## Decisão

1. **Núcleo embutido:** o instalador inclui um runtime Python mínimo + dependências do perfil core (`requirements-core.txt`) para as funcionalidades básicas que dependem do worker.
2. **Perfil IA sob demanda:** dependências pesadas (torch, sentence-transformers, Kokoro, faster-whisper, ChromaDB completo) são instaladas na primeira execução, com consentimento, verificação de integridade e progresso visível.
3. **Local de instalação:** `%LOCALAPPDATA%\Calmon Studio\python` (Windows) e `$XDG_DATA_HOME/calmon-studio/python` (Linux) — nunca em `Program Files` ou dentro do bundle.
4. **Modelos** continuam fora do instalador (já previsto no Prompt 8).
5. **Degradação graciosa:** sem perfil IA, a UI informa disponibilidade (via `/health` lazy) e o app permanece funcional.
6. O supervisor deve resolver o venv primeiro em `CALMON_PYTHON_HOME`/userData, com fallback para `PYTHON_BIN` e PATH.

> **Nota de implementação (2026-12-15):** `resolvePythonBinary` (`server/python_sidecar/pythonSidecarSupervisor.ts`) aplica a precedência `CALMON_PYTHON_HOME` (venv do usuário; `Scripts/python.exe` no Windows e `bin/python3` no POSIX) → `PYTHON_BIN` → `.venv` do `appRoot` (fallback de desenvolvimento) → `python`/`python3` do `PATH`. Caminhos são normalizados (`~` expandido, sempre absolutos) e, se nada existir, a resolução falha com erro explícito; o supervisor registra o erro e mantém a degradação graciosa.

> **Nota de implementação (2026-12-16) — runtime empacotado:** `scripts/desktop/prepare-sidecar.mjs` baixa o python-build-standalone **3.12.16+20261215** (Windows x64, `install_only`, asset com tamanho e sha256 pinados) para `src-tauri/resources/python/` (gitignored; o passo é idempotente via marcador em `src-tauri/target/python-runtime-cache/`). `tauri.conf.json` mapeia `resources/python` → `python`, então o runtime chega em `resource_dir()/python`. Em produção, `runtime::python` (shell Rust) injeta `CALMON_PYTHON_HOME=<resource_dir>/python` no processo Node **apenas** quando o usuário não definiu `CALMON_PYTHON_HOME` nem `PYTHON_BIN`; a precedência final é `CALMON_PYTHON_HOME` (usuário) → `PYTHON_BIN` (usuário) → runtime empacotado → `.venv` do appRoot → `PATH`. O env do usuário nunca é sobrescrito (um valor inválido não cai para o empacotado: é o fallback do supervisor Node que decide). Dependências continuam fora do instalador: o runtime empacotado é só o interpretador; o perfil core é instalado por `npm run sidecar:install` (venv do usuário) e o perfil IA sob demanda segue pendente. Como o runtime empacotado precede o `.venv` do `appRoot`, um usuário com dependências em venv deve apontar `CALMON_PYTHON_HOME` para esse venv (o runtime empacotado não tem dependências). Sem o runtime empacotado (plataforma não suportada, `CALMON_SKIP_PYTHON_RUNTIME=1` ou falha de download) o comportamento anterior é preservado com degradação graciosa. Overrides úteis: `CALMON_PYTHON_RUNTIME_ARCHIVE` (tar.gz local), `CALMON_PYTHON_RUNTIME_URL`, `CALMON_PYTHON_RUNTIME_SHA256`/`_SIZE`.

## Consequências

- Instalador maior pelo runtime core; atualização do Python precisa preservar o venv instalado do usuário.
- Primeira execução do perfil IA exige rede; modo offline continua com o core.
- `scripts/sidecar-install.mjs` passa a ter destinos por perfil (core no pacote, full em userData).
- Testes de empacotamento (Windows/Linux) e de permissões de diretório entram na Fase 8.

## Pendências

- Definir a lista exata do perfil core.
- **Versão do runtime embutido:** validado em 2026-12-16 que Python 3.15 não tem wheel de `onnxruntime` (bloqueia chromadb/kokoro/faster-whisper). O runtime empacotado deve ser 3.12 ou 3.13.
- Escolher entre distribuição oficial do Python e runtime embutido (ex.: python-build-standalone).
- Política de atualização/rollback do venv do usuário.
