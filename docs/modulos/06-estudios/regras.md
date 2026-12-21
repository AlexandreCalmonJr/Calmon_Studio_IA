# Estúdios · Regras de negócio

ID: `RN-EST-<n>`. Atualizado 2026-12-21.

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-EST-001 | Projeto de estúdio é escopado por dono | Abrir/salvar projeto de outro usuário → recusa | `studiosRouter`, repositórios de estúdio | `contract:sqlite:studios` | implementada · prova de contrato |
| RN-EST-002 | Documento do estúdio é versionado | Salvar documento → nova versão em `artifact_versions` | `artifactEngine.ts` | `contract:rust-writes:studios` | implementada · prova de contrato |
| RN-EST-003 | Documento é real, não placeholder | Gerar planilha → `.xlsx` com fórmulas reais; `.csv` 100% offline; `.pptx`/`.pdf` válidos | `spreadsheetServer.ts`, `pptxgenjs`/`jspdf` | `src/services/studios/*.test.ts` | implementada · testada |
| RN-EST-004 | Exportação binária é confinada e servida pelo backend | Download de artefato → proxy do Rust com o binário do storage, sem path do cliente | `artifactEngine.ts`, `artifact_storage` (Rust) | `contract:axum:studios` | implementada · prova de contrato |
| RN-EST-005 | Mídia não tem provedor exclusivo | Pedido de imagem/vídeo/áudio → escolhe provedor disponível entre NIM, Gemini, OpenAI e endpoint configurado | `mediaEngine.ts`, `hybridAiEngine` (5) | `mediaRouter.test.ts` | implementada · testada |
| RN-EST-006 | Só extensão registrada roda | Extensão de estúdio não instalada → recusa | `studioExtensionsRouter` | `contract:axum:studio-extensions` | implementada · prova de contrato |
| RN-EST-007 | Brand kit é aplicado ao artefato | Geração com brand kit → cores/tipografia do kit no documento | `brandKitsRouter`, `artifactEngine` | `contract:rust-writes:brand-kits` | implementada · prova de contrato |
| RN-EST-008 | Apresentação segue plano → slides → export | Gerar apresentação → plano, slides e arquivo final em sequência | `presentationsRouter` | `contract:rust-writes:presentations` | implementada · prova de contrato |
| RN-EST-009 | Upload de documento respeita o limite | Corpo acima de 8 MB nas rotas grandes → erro padronizado | `bodyLimits.ts` (Núcleo) | `bodyLimits.test.ts` | implementada · testada |
| RN-EST-010 | Estúdio não escreve na memória do Cérebro | Geração de documento → nenhuma escrita em `memory_*` | Separação de repositórios | `contract:sqlite:studios` | implementada · prova de contrato |

## Dívidas expostas

- A maioria das regras tem prova de contrato, não unitária; faltam testes de comportamento de geração nos estúdios de mídia.
