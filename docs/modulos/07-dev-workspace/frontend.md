# Desenvolvimento & Workspace · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | IDE, gestor de arquivos, Git/GitHub e projetos. |
| **Dono / arquivos** | `src/features/coding/` (IDE com abas, editor, preview, terminal sandbox); `src/features/files/`; `src/features/git/`; `src/features/github/`; `src/features/workspace/`; `src/services/api/{workspace,coding,githubImporter,androidApp,appBuilder}.ts`. |
| **Entradas/saídas** | Abrir projeto, editar arquivo, rodar terminal, ver diff, commitar, importar repositório. |
| **Depende de / é consumido por** | API do 7 / consumido pelo 10 Shell. |
| **Evidência de pronto** | `npm run typecheck`; `npm run lint:a11y`; E2E da IDE. |
| **Status** | `estável` no legado; port para o frontend 4.0 pendente · 2026-12-21 |

## Notas

- O terminal da IDE é o sandbox do servidor; o cliente não executa comando local.
- O editor mostra checkpoint/diff antes de aplicar.
