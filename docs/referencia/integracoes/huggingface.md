# Hugging Face Hub

Conector para buscar modelos GGUF no hub, sincronizado com o Consultor de
Hardware & GPU. Usa **token pessoal** (não OAuth).

## 1. Gerar o token

1. Entre em [huggingface.co](https://huggingface.co) → **Settings → Access Tokens**.
2. **New token**, permissão de leitura (`read`) é suficiente para buscar modelos.
3. Copie o valor (começa com `hf_`).

## 2. Configurar no Calmon Studio

1. Loja & Integrações → Loja → **Hugging Face Hub** → `+` (conectar) → **Gerenciar**.
2. Em **Token / segredo**, cole o token.
3. Em **Destino / referência**, mantenha `https://huggingface.co/api/models`.
4. Salve.

> Modelos públicos funcionam mesmo sem token; o token aumenta o limite de
> requisições e libera repositórios restritos.

## Problemas comuns

| Sintoma | Causa / solução |
|---|---|
| 401 do Hub | Token inválido/revogado. |
| 429 (rate limit) | Sem token ou muitas requisições: configure o token. |
| Lista vazia | Endpoint de destino alterado: use `https://huggingface.co/api/models`. |
