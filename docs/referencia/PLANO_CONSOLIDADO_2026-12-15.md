# Plano consolidado — Calmon Studio IA 4.0 (single-user)

**Data:** 2026-12-15 · Substitui a leitura dispersa dos planos por fase para decisões de produto.

## Decisões finais

| Tema | Decisão | ADR |
|---|---|---|
| Shell desktop | **Tauri 2 + Rust** é o alvo do 4.0; Electron permanece como referência até a aprovação final | 006 |
| Produto | **Single-user** (um dono por instalação) | 015 |
| Login | **Modo local padrão**, sem conta; contas só no modo servidor/online | 016 |
| Banco local | **SQLite** (mantido); PostgreSQL apenas no futuro hub online, com pgvector | 008 + decisão de 2026-12-15 |
| Backend | Express agora, **Axum por domínio** com contratos preservados | 008 |
| Worker de IA | **Python opcional**; núcleo embutido e perfil IA sob demanda | 007 |
| Duplicatas de rotas | Consolidar a fonte canônica antes de migrar cada grupo | 009–013 |
| Orquestração | Especialista ativo é primário; maestro só em pedido multi-agente explícito | análise 2026-12-15 |

## Arquitetura alvo

```
Tauri 2 (shell Rust) ──► API Axum (src-rust)  ──► SQLite local (dono único por fase)
        │                     ▲
        │                     └── Express (rotas ainda não migradas, proxy)
        ├── WebView2/WebKitGTK (React 19)
        └── Worker Python sob demanda (RAG/voz/embeddings, opcional)
```

## Fonte de verdade

- **Backend (convergência para Rust):** [ADR-017](./ADR-017-BACKEND-RUST.md) — grupos restantes e fatias do runtime de IA (3a/3b prontas em 2026-12-17; próxima: 3c aprovações/undo/auditoria).
- **Frontend:** [PLANO_FRONTEND_V4](./PLANO_FRONTEND_V4.md).
- **Fase 4 (estado e reaberturas parciais):** [FASE4_ENCERRAMENTO](../arquivo/FASE4_ENCERRAMENTO.md).
- **Este documento:** decisões de produto e ordem das fases.

## Estado por fase

| Fase | Status |
|---|---|
| 0 Auditoria + P0/P1 | ✅ (rotação externa de chaves pendente) |
| 1 Baseline | ✅ Electron e Tauri (debug/release) |
| 2 Shell Tauri | ✅ essencial; validação visual e driver de UI pendentes |
| 3 Rust core | ✅ comandos nativos, guards, capabilities |
| 4 Axum | 🟢 encerrada com adiamentos documentados; grupos restantes seguem o ADR-017 |
| 5 SQLite/SQLx | 🟡 G1–G9 aprovadas; G10 (72 h + remoção do Node) pendente |
| 6 Python | 🟡 lazy loading + 56 testes; perfil completo não validado |
| 7 Frontend | 🟡 otimizações feitas; redesign não iniciado |
| 8 Empacotamento | 🟡 instalador Tauri gerado; updater e runtime Python pendentes |
| 9 Auditoria final | ⏳ |

## Caminho para "finalizar como single-user"

1. **Modo local na UI** (em execução): botão principal sem conta, esconder gestão de usuários.
2. **Consolidar o dono local**: perfil único, companion no mesmo dono, sem RBAC exposto.
3. **Limpeza de atrito**: telas de conta/usuários condicionadas ao modo servidor.
4. **Validação**: login local, fluxo do assistente, companion, testes.
5. **Empacotamento final**: instalador Tauri + updater assinado.

## Fase futura — Arquitetura & higiene (pós-migração, pré-auditoria final)

Executar de forma incremental, com a suíte como rede de segurança:

- **A. Higiene do repositório:** arquivos órfãos, lockfile obsoleto, dependências não usadas, `.gitignore` completo.
- **B. Fronteiras de arquitetura:** `server/` não importa `src/`; contratos compartilhados em camada própria; `strict` e lint no servidor.
- **C. Quebra de monólitos:** `serverState`, `ChatMaster`, `AssistantHudView`, `SettingsView` — um módulo por vez, com testes.
- **D. Consolidação de duplicatas:** decidir e aplicar os ADR-009 a ADR-013 antes de migrar essas superfícies.
- **E. Convenções e ferramentas:** nomes consistentes, docs sincronizados, `knip`, `madge`/`dependency-cruiser`, `jscpd`, `size-limit`.

**Critério:** nenhuma mudança de comportamento; cada etapa em PR pequeno com testes verdes.

## Critério de pronto

- App abre e entra sem conta no modo local.
- Nenhuma tela exige usuário/senha no modo local.
- Sessão HTTP continua exigida (segurança local preservada).
- Companion e cofre funcionam no mesmo dono.
- Testes verdes e instalador gerado.
