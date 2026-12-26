# Figma

Conector para importar tokens de cor, tipografia e componentes para os agentes de
Design e Frontend. Usa **token pessoal** (não OAuth).

## 1. Gerar o token

1. Entre em [figma.com](https://www.figma.com) → **Settings → Security**.
2. Em **Personal access tokens**, gere um token com acesso de leitura.
3. Copie o valor (ele não aparece de novo).

## 2. Configurar no Calmon Studio

1. Loja & Integrações → Loja → **Figma** → `+` (conectar) → **Gerenciar**.
2. Em **Token / segredo**, cole o token.
3. Em **Destino / referência**, cole a URL do arquivo, por exemplo:
   `https://www.figma.com/design/<file-key>/<nome>`
4. Salve.

## 3. Sincronizar

Com o token e o arquivo definidos, use a sincronização do conector para trazer o
pack de design (cores, tipografia, componentes) e criar o context set
correspondente.

## Problemas comuns

| Sintoma | Causa / solução |
|---|---|
| 403 do Figma | Token sem acesso ao arquivo ou expirado. |
| “Arquivo inválido” | A URL não contém uma file key válida (`figma.com/design/<key>/...`). |
| Nada sincroniza | Token ou destino vazios na configuração do conector. |
