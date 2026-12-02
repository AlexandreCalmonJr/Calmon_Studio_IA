# Guia de Instalação & Execução — Calmon Studio

## 1. Desktop (Windows, Linux e macOS)
- **Windows:** execute `Calmon-Studio-3.1.0-x64-Setup.exe` (instalador) ou `Calmon-Studio-3.1.0-x64-Portable.exe` (portátil).
- O aplicativo inicia minimizável na **Bandeja do Sistema (Tray)**, com atalho global **`Ctrl + Shift + Space`** e auto-updater conectado às Releases do GitHub.

## 2. Mobile Android (`.apk`)
- Instale `android/app/build/outputs/apk/debug/app-debug.apk` no seu celular Android.
- **Pareamento no Wi-Fi (LAN):**
  1. No PC, inicie com `JARVIS_ALLOW_LAN=1` para liberar o acesso na rede local.
  2. No celular, abra a aba **Controle** (`/remote`) e toque em **Buscar no Wi-Fi** (descoberta UDP porta `41234`) ou informe `http://<IP-DO-PC>:3000`.
- **Acesso fora de casa:** use **Tailscale** apontando para a URL segura do seu PC.

## 3. Python Worker / Sidecar Opcional (`:8001`)
- O aplicativo funciona sem Python instalado; quando disponível localmente em `services/python-worker`, habilita `/hardware/scan`, `/voice/transcribe` (`faster-whisper`), `/code/symbols`, RAG (`/rag/query`) **e o sidecar de voz/embeddings** (`/tts`, `/embeddings`):

### Rodar Node + Python com um único comando (recomendado)
- `npm run dev` (ou `npm start`) agora **sobe o Node e o Python juntos**:
  1. se já houver um sidecar saudável em `PYTHON_SIDECAR_URL`, ele é **reutilizado** (não duplica processo);
  2. caso contrário, o Node inicia `python -m uvicorn` usando o `.venv` do projeto quando existir (`PYTHON_BIN` sobrescreve);
  3. em caso de queda, reinicia com backoff (1s → 2s → 5s → 10s, até 3 tentativas);
  4. ao encerrar o Node (`Ctrl+C`), o Python também é encerrado.
- Antes do primeiro uso, instale as dependências Python:
  ```cmd
  npm run sidecar:install
  ```
- Desativar o autostart: `CALMON_ENABLE_PYTHON_WORKER=0`.
- Status em tempo real: `GET /api/v1/system/sidecar` (também aparece em `/api/v1/system/health/details` e em `/api/v1/voice/engines`).
- Controle pela interface: **Configurações → Modelos & Provedores → Provedores & API Keys → “Python Worker / Sidecar”** com botões **Iniciar / Parar / Atualizar** (perfil admin ou developer).
- O desktop (Electron) também inicia o worker automaticamente.

### Rodar o Python separadamente (opcional)
  ```cmd
  cd services/python-worker
  uvicorn app.main:app --host 127.0.0.1 --port 8001
  ```
- Alternativa leve (sem LangChain/Chroma), com os mesmos endpoints de voz/embeddings:
  ```cmd
  npm run sidecar:python
  ```
- Motores locais são opcionais e detectados em `/health`:
  - **Embeddings:** `sentence-transformers/all-MiniLM-L6-v2` (fallback determinístico de 384 dimensões se ausente).
  - **TTS:** `kokoro-onnx` (`KOKORO_ONNX_MODEL` + `KOKORO_VOICES_BIN`) ou **Piper** (`PIPER_BIN_PATH` + `PIPER_MODEL_PATH`).
- Sem modelos locais, o servidor usa **Edge Neural TTS** e o frontend cai para a **voz nativa do sistema** — o assistente nunca fica mudo.

