# Calmon Studio

**Calmon Studio** é uma plataforma **Local-First** de IA e orquestração multi-agente com workspace estilo Manus, banco SQLite WAL embarcado, suporte a modelos locais via **Ollama** (incluindo a persona **Calmon IA**) e provedores em nuvem (**NVIDIA NIM, Google Gemini, OpenAI, Anthropic, DeepSeek, Groq, OpenRouter**).

Arquitetura-alvo: **desktop Tauri 2 (Wry) → frontend React + TypeScript → backend Rust/Axum → Python Worker** (somente para IA, RAG, embeddings, voz e processamento especializado). Aplicação single-user e local-first. Node.js existe apenas como ferramenta de build do frontend.

---

## Principais Recursos

- **Assistente de Setup & Modo Local/Híbrido:** Na inicialização, escolha entre modo **100% Local (Ollama)** ou **Híbrido (Nuvem + Local)**, importe chaves de API com descoberta automática de catálogo e receba recomendações do melhor modelo por agente e mídia.
- **Gestão de Cotas Multi-Chave:** Cadastre múltiplas chaves do mesmo provedor com limite diário de tokens persistido em SQLite e rotação automática em caso de rate limit (`429`) ou esgotamento.
- **Chat & Workspace Vivo:** Painel lateral com linha do tempo por etapa, checkpoints duráveis, retomada pós-queda, replay, renderização inline de mídia e visualização/download de artefatos.
- **Estúdio Criativo Multi-Provedor:** Geração de imagens, vídeos, áudio/TTS, documentos e apresentações sem exclusividade de provedor — compatível com **NVIDIA NIM**, **Google Gemini**, **OpenAI** e endpoints configurados.
- **Geração Real de Documentos:**
  - Planilhas **`.xlsx`** e **`.csv`**.
  - Apresentações **`.pptx`** e relatórios **`.pdf`**.
  - Documentos `.docx` ou Markdown, notebooks `.ipynb`, gráficos, dashboards HTML, imagens e animações.
- **Importador de Skills Multi-Skill:** Importe pacotes `SKILL.md` de repositórios GitHub simples ou multi-skill direto para seus agentes e Context Sets.
- **Segurança & Multi-Usuário:** Sessões persistentes em SQLite com cookies `HttpOnly`, cofre **AES-256-GCM**, proteção CSRF, RBAC (`admin`, `developer`, `auditor`), rate limiting e auditoria.
- **Ecossistema Extensível:** Pacotes modulares, supervisor MCP (`stdio` / HTTP), agendador persistente e conectores de canais.

---

## Para Testers — Como usar o `.exe` no Windows

1. Baixe **`Calmon-Studio-3.2.0-x64-Setup.exe`** (instalador) ou **`Calmon-Studio-3.2.0-x64-Portable.exe`** na aba **Releases** do repositório.
2. Abra o aplicativo (não precisa instalar Node.js, Docker ou Git).
3. Na tela inicial, clique em **"Criar conta pessoal"** para criar seu usuário local em segundos.
4. Para conversar com a IA, escolha uma das opções em **Modelos & Provedores**:
   - **Nuvem (mais rápido em PCs sem GPU):** cole uma chave gratuita do **Google Gemini** (Google AI Studio) ou OpenAI/Groq.
   - **100% Offline (Local):** instale o [Ollama](https://ollama.com) e baixe um modelo leve (`ollama pull llama3.2:3b`).

### Como reportar um bug
Caso encontre algum problema, acesse **Logs do Servidor** (ou `GET /api/v1/system/diagnostics-bundle`) para exportar o diagnóstico sanitizado (sem chaves de API ou senhas) e envie junto com a descrição do ocorrido.

---

## Modo Assistente (HUD)

Limites, voz e ferramentas do Modo Assistente seguem contratos fixos:

- **Rate limit:** 20 comandos/min e 10 streams/min por usuário, com 2 streams simultâneos. Acima disso a API responde `429` com `code: RATE_LIMITED` (ou `STREAM_LIMIT`) e o cabeçalho `Retry-After`. Ajuste com `ASSISTANT_CMD_LIMIT_PER_MIN`, `ASSISTANT_STREAM_LIMIT_PER_MIN` e `ASSISTANT_MAX_CONCURRENT_STREAMS`.
- **Dashboard de planilha:** o comando aceita até 50 linhas. Acima disso a resposta traz `truncated: true` e `inputRowCount` com o total recebido.
- **PIN do cofre:** cadastro aceita de 4 a 12 dígitos, só números. A verificação continua aceitando PIN antigo mais longo.
- **Companion mobile:** cada dispositivo recebe um token com validade de 90 dias (`COMPANION_TOKEN_TTL_DAYS`). Token vencido ou revogado deixa de autenticar na hora. O pareamento aceita 10 tentativas por minuto por IP.
- **Voz:** o HUD usa o modo Live por WebSocket quando o navegador permite e cai no Web Speech sozinho. O indicador mostra `Voz: Live` ou `Voz: Navegador`. A preferência fica em **Ajustes → Voz** (`calmon_live_voice_enabled`).
- **Ferramentas:** o Gemini executa ferramentas nativas. Para provedores externos (OpenAI-compatible e Anthropic), defina `ASSISTANT_EXTERNAL_TOOLS=1`. Sem isso, o provedor responde só texto e o HUD avisa que a ação não foi executada.
- **Métricas:** `GET /api/v1/assistant/metrics` (perfil `admin`) devolve contadores, latência p50/p95, `rate_limited` por rota, streams ativos e o mesmo dado em texto Prometheus.

---

## Desenvolvimento Local (Linux / macOS / Windows)

**Pré-requisitos:** Rust estável (`cargo`), Node.js `>= 22` (apenas build do frontend) e Python `3.11+` para o Worker.

```bash
# 1. Instalar dependências do frontend e ferramentas
npm install
npm ci --prefix frontend-server

# 2. Copiar variáveis de ambiente (opcional em dev)
cp .env.example .env

# 3. Rodar o backend Rust/Axum em 127.0.0.1:4310 (terminal 1)
npm run axum:dev

# 4. Rodar o frontend principal em 127.0.0.1:5174 (terminal 2)
npm run dev:frontend-server
```

Acesse `http://127.0.0.1:5174`. Para abrir o shell desktop com o backend Rust nativo:

```bash
npm run desktop:dev
```

### Scripts úteis

| Comando | Descrição |
|---|---|
| `npm run dev` | Abre o shell Tauri em modo desenvolvimento |
| `npm run dev:frontend-server` | Inicia o frontend Vite oficial (`frontend-server`) em `5174` |
| `npm run axum:dev` | Roda o `calmon-api` (Axum) diretamente |
| `npm run axum:test` | Roda os testes do workspace Rust |
| `npm run typecheck` | Verifica TypeScript do frontend oficial |
| `npm run lint` | Typecheck + lint de CSS, tokens de design e acessibilidade |
| `npm run build` | Compila o frontend React para `dist/` |
| `npm run test:python` | Executa os testes do Worker Python |
| `npm run desktop:dev` | Abre o shell Tauri com Axum como backend |
| `npm run desktop:win` | Gera instaladores NSIS e MSI (Windows) |
| `npm run desktop:linux` | Gera AppImage e DEB (Linux) |
| `npm run desktop:mac` | Gera DMG (macOS) |

---

## Criando o modelo local `Calmon IA` no Ollama

Com o Ollama instalado na sua máquina:

```bash
ollama pull llama3.2:3b
ollama create calmon-ia -f models/Modelfile.calmon-ia
```

O modelo `calmon-ia:latest` aparecerá automaticamente na lista de modelos locais do Calmon Studio.

---

## Arquitetura de Pastas

```text
├── src-tauri/              # Shell Desktop Tauri 2 (inicia somente calmon-api + Python Worker)
├── src-rust/               # Backend Rust/Axum (calmon-api, storage, services, contracts)
│   └── crates/
│       ├── calmon-api/     # Rotas HTTP, control plane, frontdoor, auth
│       ├── calmon-storage/ # SQLite, migrações, repositórios, writers/leases
│       ├── calmon-services/# Clientes de provedores, Python Worker, tool loop
│       └── calmon-contracts/
├── frontend-server/        # Frontend oficial (React + TypeScript + Tailwind v4)
├── services/
│   ├── python-worker/      # Worker Python (FastAPI) para IA, RAG, voz e artefatos
│   └── go-gateway/         # Gateway opcional
├── scripts/                # Ferramentas de build, lint e contratos
└── docs/                   # Documentação e auditorias
```

> **Escopo:** aplicativo somente desktop (Windows, Linux, macOS), empacotado exclusivamente com Tauri. O app mobile será um projeto separado. Node.js não é backend operacional; Express foi removido do runtime. `frontend-antigo/` é legado e não é o frontend oficial.
