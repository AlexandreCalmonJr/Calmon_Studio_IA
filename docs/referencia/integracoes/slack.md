# Slack

Conector para enviar mensagens e acompanhar canais do workspace.

## O que você precisa

- Permissão de administrador (ou de criação de apps) no workspace Slack.
- Um app Slack em [api.slack.com/apps](https://api.slack.com/apps).

## 1. Criar o app Slack

1. **Create New App → From scratch**, escolha o nome e o workspace.
2. **OAuth & Permissions**:
   - **Redirect URLs** → adicione exatamente:
     ```
     http://127.0.0.1:5174/api/v1/integrations/oauth/slack/callback
     ```
   - **Scopes → Bot Token Scopes**: adicione
     `channels:read`, `chat:write`, `users:read`.
3. **Basic Information → App Credentials**: copie **Client ID** e
   **Client Secret**.

## 2. Configurar no Calmon Studio

Loja → **Slack** → **Conectar** → **Configurar** → cole Client ID/Secret →
**Salvar credenciais**. Ou no ambiente:

```bash
SLACK_CLIENT_ID=...
SLACK_CLIENT_SECRET=...
```

## 3. Conectar

1. Clique **Conectar ao Slack**.
2. Na página do Slack, entre no workspace (e-mail/senha no site do Slack) e
   clique em **Allow**.
3. O callback grava o token e a tela detecta a conexão.

## Escopos pedidos

`channels:read`, `chat:write`, `users:read`.

## Problemas comuns

| Sintoma | Causa / solução |
|---|---|
| “Invalid redirect_uri” | A URL não está cadastrada (ou difere por porta/endereço). |
| `invalid_scope` | Adicione os três escopos em OAuth & Permissions. |
| Mensagem não chega | O app não foi instalado no canal: o bot precisa ser convidado (`/invite @seu-app`). |
| Botão desabilitado | Credenciais não configuradas na Loja/ambiente. |
