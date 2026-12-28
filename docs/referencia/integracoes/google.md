# Google · Gmail · Google Drive · Google Calendar

Um único app OAuth do Google Cloud atende os quatro conectores; o escopo muda
por conector.

## O que você precisa

- Uma conta Google.
- Um projeto no [Google Cloud Console](https://console.cloud.google.com).
- Client ID/Secret do tipo **Web application**.

## 1. Criar o app OAuth

1. Abra o Console, crie (ou escolha) um projeto.
2. **APIs & Services → Library**: habilite as APIs que vai usar
   - **Gmail API** (conector Gmail)
   - **Google Drive API** (conector Google Drive)
   - **Google Calendar API** (conector Google Calendar)
3. **APIs & Services → OAuth consent screen**
   - User type **External** (para conta pessoal);
   - Preencha nome do app, e-mail de suporte e contato;
   - Em **Test users**, adicione a sua própria conta Google (em modo de teste
     só essas contas conseguem autorizar).
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**
   - Application type: **Web application**;
   - **Authorized redirect URIs**, exatamente:
     ```
     http://127.0.0.1:5174/api/v1/integrations/oauth/google/callback
     ```
   - Copie **Client ID** e **Client Secret**.

> Use sempre o mesmo endereço (127.0.0.1 x localhost) para abrir o app e no
> callback cadastrado; senão o Google responde `redirect_uri_mismatch`.

## 2. Configurar no Calmon Studio

**Pela Loja (recomendado):**

1. Loja & Integrações → Loja → **Gmail** (ou Google Drive, Calendar, Google) →
   **Conectar**.
2. No modal: **Configurar** → campo **Credenciais OAuth**.
3. Cole Client ID e Client Secret → **Salvar credenciais**.
   - Elas ficam só na memória do servidor desta instalação.

**Ou por ambiente:**

```bash
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
```

## 3. Conectar

1. No modal, clique **Conectar ao Google**.
2. Escolha a conta, entre com a senha **na página do Google**, autorize.
3. Se aparecer “Este app não foi verificado”: **Avançado → Acessar (não seguro)**
   (é o esperado em modo de teste).
4. O Google volta para o callback, o conector fica conectado e a tela detecta
   sozinha.

## Escopos pedidos

| Conector | Escopos |
|---|---|
| Google (padrão) | `openid email profile` |
| Gmail | `openid email profile` + `https://www.googleapis.com/auth/gmail.modify` |
| Google Drive | `openid email profile` + `https://www.googleapis.com/auth/drive` |
| Google Calendar | `openid email profile` + `https://www.googleapis.com/auth/calendar` |

## Problemas comuns

| Sintoma | Causa / solução |
|---|---|
| `redirect_uri_mismatch` | URI do callback não cadastrada igual (porta, 127.0.0.1, sem barra final). |
| “Acesso bloqueado” / erro 403 | Sua conta não está em **Test users** do consent screen. |
| `invalid_client` | Client ID não existe (ou foi apagado) no projeto. |
| Botão “Conectar” desabilitado | Credenciais ainda não configuradas na Loja (ou no ambiente). |
| Funciona e depois para | O access token do Google expira em ~1 h. O fluxo pede `access_type=offline` + `prompt=consent`, guarda o refresh token criptografado no SQLite e renova o access token sob demanda. Se o refresh token não foi salvo (ex.: consentimento antigo), clique **Conectar** de novo. Sem `KEYVAULT_MASTER_KEY`/`JWT_SECRET` estável o token não é decifrado após reiniciar — reconecte ou defina a chave. |
