# Plano — absorver os pacotes e eliminar o modelo de "pacotes"

Decisão de produto (18/12/2026): o app deixa de vender/instalar pacotes modulares.
Tudo que é bom de cada pacote passa a fazer parte do Calmon Studio por padrão.

## O que absorver (do catálogo `MODULE_PACK_CATALOG`)

| Origem | Módulos | Agentes | Skills/Trilhas |
|---|---|---|---|
| Engenharia & Arquitetura | Backend Studio, Design Studio, Qualidade QA, Relatório ROI | Vetor (architect), Lia (qa) | C4/ADRs, contratos de dados, trade-offs, testes de contrato |
| Desenvolvimento Full-Stack | Code Studio, Projetos, Importar GitHub, Construtor de Apps | Dante (full-stack), Nina (review) | React/TS modular, APIs Node/SQLite, code review, refatoração |
| Segurança & Governança | Aprovações | Sentinela (security) | OWASP/threat modeling, guardrails & cofre, FinOps |
| Produtividade & Criativo | Estúdio Criativo, Escritório, Habilidades | Maya (creative) | Planilhas/relatórios, direção editorial |
| Voz, Mobile & Local | Hardware | Orion (infra local) | VRAM/Ollama, sync multi-cérebro |

MCP presets e workflows dos pacotes também passam a ser padrão.

## Fases

### Fase 1 — Desbloquear e semear (sem apagar nada)
- `CORE_ALWAYS_VISIBLE_TABS` passa a ser todas as rotas de `TAB_PATHS` (nada mais fica atrás de pacote).
- Semear todos os agentes e trilhas dos pacotes na inicialização (blueprints já existentes).
- UI: a Loja continua existindo, mas nenhum módulo aparece bloqueado.
- Aceite: `isTabUnlockedByPacks(tab, [])` verdadeiro para todas as rotas; testes atualizados; build e E2E verdes.

### Fase 2 — Aposentar a Loja e o Estúdio de Pacotes no frontend novo
- Remover as entradas Loja e Estúdio de Pacotes da navegação do `frontend-server`.
- `frontend-server` deixa de importar `lib/store`/`PackagesStudioPage`.
- Aceite: build verde, nenhuma tela órfã.

### Fase 3 — Backend Node
- Remover rotas de pacotes (`packsRouter`), estado `installed_pack_ids`/`custom_packs`,
  gating por `unlocked_tabs`, e a instalação de agentes por pacote (agora tudo é semeado).
- Migração SQLite: manter os dados existentes (não quebrar instalações).
- Atualizar `modulePackEngine` para um catálogo estático de "tudo que existe" (sem instalar/remover).

### Fase 4 — Rust
- Espelhar a remoção dos endpoints/estado de pacotes no `src-rust` (coordenação com a migração em andamento).

### Fase 5 — QA
- Bateria E2E completa, `knip`/`jscpd`, docs atualizados (`DESIGN_SYSTEM_CONTRACT`, `REDESIGN_IA_MAPEAMENTO`, este plano).

## Riscos
- Instalações existentes dependem de `installed_pack_ids`; a migração deve tratar tudo como "já instalado".
- Pacotes personalizados do usuário viram módulos/agentes normais; não perder conteúdo custom.
