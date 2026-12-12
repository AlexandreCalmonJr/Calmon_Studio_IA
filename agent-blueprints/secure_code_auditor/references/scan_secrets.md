# Referência — Procurar Segredo no Código

> **Quando carregar:** o usuário quer conferir se chave, token ou senha está no repositório.
> **Não carregar:** para implementar varredura automática no pipeline; use `secret_scanner.md`.

## Índice
1. Onde segredo se esconde
2. Padrões a procurar
3. O que não é segredo
4. Registro do achado
5. Ação após encontrar
6. Exemplo de varredura
7. Checklist de validação

## 1. Onde segredo se esconde
- Código e arquivo de configuração.
- Histórico do Git, mesmo após remoção.
- Arquivo de exemplo, teste e semente.
- Notebook e script solto.
- Arquivo de build e log.
- Comentário que adia a troca de chave para depois (“depois movo para o ambiente”).

## 2. Padrões a procurar
- `API_KEY`, `SECRET`, `PASSWORD`, `TOKEN` seguidos de valor.
- Chave longa aleatória com 32 caracteres ou mais.
- Chave privada (`BEGIN PRIVATE KEY`).
- String de conexão com usuário e senha.
- Token de serviço de nuvem e de banco.
- Endereço de webhook completo com segredo na URL.

Prefira varredura automática a olho. Olho perde arquivo.

## 3. O que não é segredo
- Nome de variável vazia: `API_KEY=`.
- Valor de exemplo óbvio: `sua-chave-aqui`.
- Chave pública de assinatura.
- Identificador de recurso público.
- Hash de senha com sal.

Marque como falso positivo, com motivo, e siga.

## 4. Registro do achado
Arquivo e linha, tipo de segredo, se está no histórico e gravidade.

Não copie o segredo no relatório. Mostre os 4 primeiros caracteres e o tamanho.

Nunca cole segredo em chat, ticket ou captura de tela.

## 5. Ação após encontrar
1. Revogar ou trocar a credencial primeiro.
2. Remover do código e usar variável de ambiente.
3. Limpar o histórico do Git, se necessário.
4. Conferir uso indevido nos registros do serviço.
5. Adicionar regra de varredura no pipeline.

Trocar a chave antes de limpar o histórico. Chave exposta já deve ser considerada vazada.

## 6. Exemplo de varredura
**Achados**

| Arquivo | O que | Gravidade |
|---|---|---|
| `src/config.ts:12` | chave de API de pagamento em texto | crítico |
| `.env.example:4` | token real copiado no exemplo | alto |
| `scripts/seed.ts:31` | senha de banco de teste fixa | médio |
| `README.md:88` | `sk_live_...` em exemplo de uso | crítico |

**Fora do código atual:** a chave de pagamento aparece em 3 commits antigos.

**Ação:** revogar as duas chaves críticas, mover para variável de ambiente, limpar histórico, adicionar varredura com bloqueio de commit.

**Verificação de uso:** 0 requisição com a chave antiga nas últimas 24 horas.

## Checklist de validação
- [ ] Código, configuração, teste e histórico verificados.
- [ ] Padrões de chave e conexão procurados.
- [ ] Falso positivo marcado com motivo.
- [ ] Relatório sem o valor do segredo.
- [ ] Credencial revogada antes da limpeza.
