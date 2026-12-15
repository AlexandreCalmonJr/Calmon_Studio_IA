# Fase 4 — Próximos domínios: inventário e classificação

**Data:** 2026-12-15 · **Escopo:** domínios ainda não migrados (single-user, modo local: ADR-015/016).
**Método:** contagem das declarações de rota em cada router Express + leitura de auth/dependências. Classes: **AGORA** = leitura pura (SQLite read-only, função pura ou estado do Node via header interno, como nos lotes anteriores); **FLAG** = escrita simples (`CALMON_RUST_WRITES`, lease/epoch da Fase 4); **BLOQUEADA** = IA/provedor, WebSocket/SSE, estado em memória mutável, SO, binário/multipart ou worker Python.

| Domínio | Rotas (arquivo) | Auth | Dependências | Agora | Flag | Bloqueadas | Motivo |
|---|---|---|---|---:|---:|---:|---|
| integrations | 15 (`integrationsRouter.ts`) | requireAuth 13; 2 callbacks OAuth públicos (state) | estado Node (connectors/contextSets/secrets), SQLite escrita, rede GitHub/Figma/Google, mapa OAuth em memória | 2 | 4 | 9 | Leituras de estado são triviais; o resto é rede externa ou escrita de estado. |
| security | 12 (`securityRouter.ts`) | requireAuth 12; requireRole em 4 | estado Node (matriz, vault, kill-switch, PII), SQLite escrita + auditoria, WS (Sentinela), disco (`package.json`), PIN do cofre | 5 | 3 | 4 | Status/matriz/sentinela-leitura são fáceis; o núcleo Sentinela escreve e emite WS. |
| voice | 22 (`voiceCompanionRouter.ts`) | requireAuth 21; `/companion/heartbeat` com auth própria | IA (converse/TTS/STT), provedores/cofre, estado Node, WS push/companion, SQLite de pareamento, ZIP binário | 7 | 3 | 12 | O pipeline de IA/áudio domina; catálogo, briefing e TTS-por-sentença são leves. |
| models | 26 (`modelsRouter.ts`) | requireAuth 26; requireRole admin em 3 | cofre de credenciais (SQLite + AES-GCM), probes HTTP de provedores, SSE (install HF), worker Python (hardware), estado Node | 4 | 0 | 22 | Cofre de credenciais só com contrato de segurança fechado (FASE4_FATIAMENTO, lote F). |
| studio-extensions | 28 (`studioExtensionsRouter.ts`) | requireAuth 28 | SQLite leitura/escrita via `studioExtRepo`; IA/embeddings em 2 escritas; base64 em 1; rede+cofre em 1 | 9 | 15 | 4 | Domínio mais próximo de fechar inteiro: CRUD SQLite isolado por owner. |
| assistant | 46 (`assistantRouter.ts` 39 + `assistantAutomationRoutes.ts` 7) | requireAuth; `requireAuthOrCompanion` em 6; 2 públicas (pair exchange, webhook); admin em metrics | SQLite (sessões, offline brain, automações, outbox, PIN), IA + SSE, WS, SO (winget/diagnostics/DPAPI), pareamento em memória | 20 | 12 | 14 | Metade é SQLite bem isolada; a outra é IA, SO, WS e pareamento. |
| control-plane | 41 (`controlPlaneRouter.ts`) | requireAuth 41 | estado em memória (live, proatividade, métricas, undo, approvals), execução de capabilities/MCP, persistência parcial | 8 | 0 | 33 | Quase tudo é estado volátil do processo; só manifestos e redação são puros. |
| chat | 21 (`chatRouter.ts`) | requireAuth 21 | IA + SSE, sandbox no SO, artefato binário, SQLite de sessões/runs/tarefas | 9 | 6 | 6 | O lado de leitura (sessões, busca, runs) é fácil; inferência/SSE/sandbox ficam. |
| agents | 32 (`agentsRouter.ts`) | requireAuth 32 | estado agents/skills/versões, SQLite (cores, referências, pacotes), IA + SSE, ZIP import/export, semeadura de pacotes | 9 | 15 | 8 | CRUD de pacotes/cores é a maior fatia; execução de agente e ZIP ficam. |
| auth | 24 (`authRouter.ts`) | 10 públicas (login/bootstrap/local); 14 requireAuth | users/sessions/profiles em memória, SQLite de sessões/credenciais, rate limit, WebAuthn/segurança local | 3 | 0 | 21 | O coração é o estado vivo de sessão/usuários do processo; só após contrato próprio. |
| brain | 51 (`brainRouter.ts`) | requireAuth 49; 2 públicas (`/health`, webhook de canal com segredo) | worker Python, lane queue em memória, MCP runtime, scheduler/canais, ZIP, sandbox SO, SQLite leitura/escrita | 12 | 13 | 26 | Bordas SQLite migram; o núcleo depende do worker Python e do runtime MCP. |
| intelligence | 3 (`intelligenceRouter.ts`) | requireAuth 3; admin em 1 | `serverState` (tasks, telemetria, projetos, ideFiles) + disco | 0 | 0 | 3 | Já analisado no plano: 100% dependente de estado do Node. |
| remote-control (restante) | 13 (`remoteControlRouter.ts`) | requireAuth + requireRole admin 13 | SO/PowerShell, WS, upload/binário, approvals, cache de módulo | 0 | 1 (WOL já migrada) | 12 | 12/13 dependem de SO/WS/binário/estado; só WOL saiu. |

## Resumo numérico

- **334 rotas** nos 13 domínios: **88 AGORA** (26%), **72 FLAG** (22%), **174 BLOQUEADAS** (52%).
- **160/334 (48%)** podem sair do Express sem novo contrato; o restante exige Fase 5 (dono do estado/SQLite), contrato de cofre ou ponte de SO/WS.
- Os bloqueios se concentram em: estado em memória do processo (`control-plane`, `auth`, `intelligence`, `remote-control`), IA/SSE (`chat`, `agents`, `voice`, `models`, `studio-extensions`), worker Python e runtime MCP (`brain`), cofre de credenciais (`models`) e SO/binário (`assistant`, `chat`, `brain`, `remote-control`).
- Não há domínio totalmente livre de bloqueio; `studio-extensions` é o único acima de 80% migrável.

## Ordem recomendada (valor por esforço)

1. **studio-extensions** (24/28) — maior fração migrável; CRUD SQLite isolado por owner, sem IA na maioria.
2. **agents** (24/32) — pacotes, cores e referências são CRUD SQLite com contrato claro; IA e ZIP ficam de fora.
3. **chat** (15/21) — sessões, busca, export e runs duráveis são leitura/escrita SQLite simples; inferência/SSE/sandbox ficam.
4. **assistant** (32/46) — maior volume absoluto; sessões, offline brain, notificações e automações são SQLite, separáveis do bloco IA/SO/WS.
5. **security** (8/12) — pequeno e rápido: status, matriz e leitura da Sentinela; fecha 2/3 do domínio sem IA.
6. **brain** (25/51) — bordas SQLite (perfis, MCP, scheduler, canais) saem, mas o núcleo exige worker Python; só depois dos cinco acima.
7. **voice** (10/22), **integrations** (6/15), **control-plane** (8/41) — ganho por esforço baixo: IA, rede externa e estado volátil dominam.
8. **models** (4/26), **auth** (3/24), **intelligence** (0/3), **remote-control restante** (0/12) — cofre, sessão e SO: só após contratos de segurança/estado (Fase 5).

**Regra single-user:** nenhum esforço em isolamento multi-tenant; RBAC e contas existentes são defesa em profundidade (ADR-015), não requisito de migração.
