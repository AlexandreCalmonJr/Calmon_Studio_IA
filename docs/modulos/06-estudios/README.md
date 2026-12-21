# 6 · Estúdios Criativos & Mídia

**Camada:** L3 (Experiências) · **Status:** rascunho acordado · **Depende de:** 1 Núcleo, 3 Cérebro, 5 Modelos & Voz · **É usado por:** 8 Integrações (entrega), 9b (uso).
**Atualizado:** 2026-12-21

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Produzir bens concretos para o usuário: imagem, vídeo, áudio, apresentações, documentos, planilhas, escritório e brand kits. |
| **Fronteira** | Não conversa, não orquestra agente, não indexa memória genérica e não presta modelo. Gera e entrega artefato. |
| **API pública** | `studiosRouter`, `studioExtensionsRouter`, `mediaRouter`, `presentationsRouter`, `brandKitsRouter`; `artifactEngine`; no Rust `studios.rs`, `studio_extensions.rs`, `media.rs`, `presentations.rs`, `brand_kits.rs`. |
| **Dados** | `studio_projects`, `studio_project_documents`, `studio_project_chunks`, `artifact_versions`. Detalhe em [`dados.md`](./dados.md). |
| **Eventos** | Publica `studio.project.saved`, `artifact.created`. Consome `model.catalog.updated`, `provider.health.changed`. |
| **Dependências** | 1, 3, 5. |
| **Pronto** | Contratos `studios`, `studio-extensions`, `media`, `presentations`, `brand-kits` fechados; binários (ZIP/XLSX/PDF/PPTX/PNG) com paridade Node × Rust; E2E de geração e download. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras (RN-EST-*) | rascunho |
| [`node.md`](./node.md) | Express: studios, media, presentations, brand kits | rascunho |
| [`rust.md`](./rust.md) | Rotas e storage dos estúdios | rascunho |
| [`dados.md`](./dados.md) | 4 tabelas | rascunho |
| [`frontend.md`](./frontend.md) | features studios/studio/office | rascunho |
| [`contratos.md`](./contratos.md) | `contract:*` de estúdios e mídia | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

## Decisões

- Artefato de estúdio (`artifact_versions`) é do 6; artefato de run (`run_artifacts`) é do 4b. Não se misturam.
- O 6 pede geração ao 5; não fala com provedor direto.
- O construtor de apps usa o sandbox do 7 para executar; o 6 só desenha/gera.

## Aberto

- `studio_project_chunks` é índice RAG do estúdio: fica no 6 (documento) com o motor de busca do 3, ou migra para o 3? Decidido: 6 é dono; o 3 empresta o motor.
