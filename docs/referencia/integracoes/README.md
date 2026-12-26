# Integrações · tutoriais de conexão

Como conectar cada aplicativo ao Calmon Studio pela **Loja & Integrações**.
O que a UI mostra: Loja → plugin → **Conectar** (modal) → página do provedor.

## Regra geral (vale para todas)

- **Quem recebe a senha é o provedor.** No fluxo OAuth você entra com a sua
  conta no site do Google/GitHub/Slack/Notion/Microsoft; o Calmon Studio só
  recebe o token de acesso. O usuário comum não precisa mexer com token.
- **O endereço do callback segue o endereço que você usa para abrir o app.**
  Em desenvolvimento (`http://127.0.0.1:5174`):
  `http://127.0.0.1:5174/api/v1/integrations/oauth/<provedor>/callback`
  A própria tela de credenciais da Loja mostra a URI do conector aberto.
- **Onde ficam as credenciais:** você cola Client ID/Secret na Loja
  (memória do servidor, nunca persistidas) ou define as variáveis de ambiente
  abaixo. O token obtido é guardado no servidor local e nunca é devolvido pela
  API.
- **Token x OAuth:** Gmail, Drive, Calendar, Google, GitHub, Slack, Notion e
  Outlook usam OAuth. Figma e Hugging Face usam token pessoal colado na
  configuração do conector.

## Índice

| Tutorial | Conector(es) | Mecanismo | Variáveis de ambiente |
|---|---|---|---|
| [google.md](./google.md) | Google, Gmail, Google Drive, Google Calendar | OAuth | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| [github.md](./github.md) | GitHub | OAuth | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` |
| [slack.md](./slack.md) | Slack | OAuth | `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` |
| [notion.md](./notion.md) | Notion | OAuth | `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` |
| [microsoft-outlook.md](./microsoft-outlook.md) | Outlook | OAuth | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` |
| [figma.md](./figma.md) | Figma | Token pessoal | — |
| [huggingface.md](./huggingface.md) | Hugging Face Hub | Token pessoal | — |

## Onde fica no código

- Rotas e fluxo OAuth: `server/routes/integrationsRouter.ts`
- Catálogo padrão dos conectores: `server/state/serverState.ts`
- Equivalente Rust das rotas de dados: `src-rust/crates/calmon-api/src/routes/integrations.rs`
  (no modo frontdoor o Axum serializa o estado do Node; OAuth continua no Node)
- Lib do frontend: `frontend-server/src/lib/integrationsStore.ts`
- Tela: `frontend-server/src/components/StorePage.tsx`
