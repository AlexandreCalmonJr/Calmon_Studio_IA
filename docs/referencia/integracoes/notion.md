# Notion

Conector para buscar e atualizar páginas e bases do workspace.

## O que você precisa

- Permissão para criar integrações no workspace.
- Uma integração pública (OAuth) em [notion.so/my-integrations](https://www.notion.so/my-integrations)
  (em workspaces novos: **Settings → Connections → Develop or manage integrations**).

## 1. Criar a integração

1. **New integration** → dê um nome → tipo **Public** (OAuth).
2. **Redirect URI**: adicione exatamente
   ```
   http://127.0.0.1:5174/api/v1/integrations/oauth/notion/callback
   ```
3. Em **Capabilities**, deixe leitura de conteúdo e envio/atualização conforme o uso.
4. Copie o **OAuth Client ID** e o **OAuth Client Secret**.

> O Notion não recebe escopos na URL: as permissões são as capabilities
> configuradas na integração e o acesso é concedido por página/workspace na tela
> de autorização.

## 2. Configurar no Calmon Studio

Loja → **Notion** → **Conectar** → **Configurar** → cole Client ID/Secret →
**Salvar credenciais**. Ou no ambiente:

```bash
NOTION_CLIENT_ID=...
NOTION_CLIENT_SECRET=...
```

## 3. Conectar

1. Clique **Conectar ao Notion**.
2. Entre na conta Notion (login no site do Notion), escolha as páginas que a
   integração pode acessar e confirme.
3. O callback grava o token e a tela detecta a conexão.

## Problemas comuns

| Sintoma | Causa / solução |
|---|---|
| “Redirect URI is not allowed” | A URI não está cadastrada igual na integração pública. |
| A integração não vê páginas | Durante a autorização, nenhuma página foi compartilhada; refaça e selecione as páginas. |
| Botão desabilitado | Credenciais não configuradas na Loja/ambiente. |
