# Outlook (Microsoft)

Conector para e-mails, agenda e arquivos da conta Microsoft.

## O que você precisa

- Conta Microsoft (pessoal, escolar ou corporativa).
- Um registro de app no [portal Microsoft Entra](https://entra.microsoft.com)
  (**App registrations**).

## 1. Registrar o app

1. **Entra ID → App registrations → New registration**.
2. Nome livre e **Supported account types**:
   - escolha a opção que inclui **contas pessoais da Microsoft** (multi-tenant
     + personal accounts) se for uma conta @outlook/@hotmail.
3. **Redirect URI**: tipo **Web**, exatamente
   ```
   http://127.0.0.1:5174/api/v1/integrations/oauth/microsoft/callback
   ```
4. **Certificates & secrets → New client secret**: crie e copie o **Value**
   (o segredo só aparece uma vez).
5. Copie o **Application (client) ID**.
6. **API permissions → Microsoft Graph → Delegated permissions**: adicione
   `User.Read`, `Mail.Read`, `Calendars.Read`, `Files.Read`.

## 2. Configurar no Calmon Studio

Loja → **Outlook** → **Conectar** → **Configurar** → cole Client ID/Secret →
**Salvar credenciais**. Ou no ambiente:

```bash
MICROSOFT_CLIENT_ID=...
MICROSOFT_CLIENT_SECRET=...
```

## 3. Conectar

1. Clique **Conectar ao Microsoft**.
2. Entre com a conta Microsoft (senha no site da Microsoft) e aceite as permissões.
3. O callback grava o token e a tela detecta a conexão.

## Escopos pedidos

`offline_access openid email profile User.Read Mail.Read Calendars.Read Files.Read`

O callback guarda o access token e o refresh token criptografados no SQLite; o
access token da Microsoft expira em ~1 h e é renovado pelo refresh token sob
demanda. Para o token sobreviver a reinícios use um `KEYVAULT_MASTER_KEY` (ou
`JWT_SECRET`) estável no ambiente.

## Problemas comuns

| Sintoma | Causa / solução |
|---|---|
| `AADSTS50011` (redirect uri) | A URI não está registrada igual no app registration. |
| `AADSTS7000215` (secret inválido) | Foi copiado o “Secret ID” em vez do **Value** do segredo, ou ele expirou. |
| “Need admin approval” | Tenant corporativo exige consentimento do administrador. |
| Botão desabilitado | Credenciais não configuradas na Loja/ambiente. |
