# Fase 4 — Fatiamento por domínio inteiro

**Decisão:** cada subagente migra um domínio completo por vez, com um único script de contrato cobrindo todas as rotas do domínio. Não portar uma rota isolada quando o domínio pode ser fechado.

## Regras por lote

1. Enumerar TODAS as rotas do domínio (método + caminho + auth + estado/banco).
2. Migrar todas ou registrar explicitamente cada adiada com motivo (ex.: escrita no SQLite antes da Fase 5).
3. Um script de contrato por domínio, comparando Express (proxy off/on) × Axum para cada rota: sucesso, 401, 403 e erros relevantes.
4. Nunca escrever no SQLite em Rust; estado do Node via headers internos do proxy quando inevitável.
5. Gate: `cargo test` + contrato PASS + typecheck.
6. Atualizar o plano com o que foi migrado/adiado.

## Lotes propostos (ordem)

| Lote | Domínio | Rotas | Prontidão | Observação |
|---|---|---:|---|---|
| A | `skills` | 8 | média | CRUD simples de estado; bom primeiro lote fechado |
| B | `notebooks` | 11 | média | Persistência; pode exigir adiamento de escritas |
| C | `media` | 11 | média | Arquivos/IA; medir o que é puro |
| D | `workflows` | 9 | média | Estado + WS |
| E | `workspace` | 21 | alta | Muitas dependências de estado; exigirá a Fase 5 |
| F | `models` | 26 | alta | Cofre de credenciais: só com contrato de segurança fechado |
| G | `agents`, `chat`, `assistant`, `control-plane`, `brain`, `auth`, `security` | ~250 | muito alta | Últimos; exigem Fase 5 e consolidação de duplicatas |

## Critério de sucesso do fatiamento

- Um domínio sai do Express por completo (ou com lista explícita e justificada de adiadas).
- O contrato do domínio cobre 100% das rotas enumeradas.
- Nenhum processo residual; nenhuma regra de negócio duplicada sem dono definido.
