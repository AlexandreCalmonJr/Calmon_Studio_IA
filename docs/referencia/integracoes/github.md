# GitHub

Conector usado para ler repositórios, inspecionar código e importar packs
`SKILL.md`. Suporta OAuth (app próprio) ou token pessoal.

## O que você precisa

- Conta GitHub.
- Um **OAuth App** (Settings → Developer settings).

## 1. Criar o OAuth App

1. GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App**.
2. Preencha:
   - **Application name**: Calmon Studio (ou o que preferir);
   - **Homepage URL**: `http://127.0.0.1:5174`;
   - **Authorization callback URL**, exatamente:
     ```
     http://127.0.0.1:5174/api/v1/integrations/oauth/github/callback
     ```
3. Crie e depois **Generate a new client secret**.
4. Copie **Client ID** e **Client Secret**.

## 2. Configurar no Calmon Studio

Pela Loja: **GitHub → Conectar → Configurar → Credenciais OAuth → Salvar
credenciais**.

Ou por ambiente:

```bash
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
```

## 3. Conectar

1. Clique **Conectar ao GitHub**.
2. Na página do GitHub, entre com a conta e **Authorize**.
3. O callback grava o token no conector e a tela detecta sozinha.

## Escopo pedido

`repo` (repositórios públicos e privados).

## Alternativa sem OAuth: token pessoal

1. GitHub → **Settings → Developer settings → Personal access tokens**.
2. Gere um token com escopo de leitura de repositório.
3. Loja → GitHub → Configurar → **Token / segredo** → cole → Salvar.

## Problemas comuns

| Sintoma | Causa / solução |
|---|---|
| `redirect_uri_mismatch` / “callback URL” errada | A URL cadastrada difere do endereço usado para abrir o app. |
| Token deixa de funcionar | Token revogado/expirado: reconecte ou gere outro. |
| Repositório privado sem acesso | O token usado não tem o escopo `repo` ou não é da conta dona do repositório. |
