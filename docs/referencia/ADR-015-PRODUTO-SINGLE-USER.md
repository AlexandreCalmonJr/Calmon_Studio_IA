# ADR-015 — O produto é single-user

**Status:** Aceito · 2026-12-15

## Contexto

O aplicativo é local-first, roda na máquina do dono e o produto será usado por um único usuário. Hoje o código ainda implementa multi-conta (`admin`, `developer`, `auditor`, registro pessoal) e companion mobile, herdados de uma fase anterior.

## Decisão

O produto é **single-user**: um dono por instalação. Contas e papéis existentes são legado interno de desenvolvimento, não um recurso de produto. O companion mobile pertence ao mesmo dono.

## Consequências

- Isolamento multi-tenant deixa de ser requisito de produto; permanece como **defesa em profundidade** (não investir mais nele além do que já existe).
- RBAC pode ser simplificado em uma fase futura; não é prioridade agora.
- O que continua relevante: autenticação local (outros processos na máquina alcançam a porta), proteção do cofre, token do companion vinculado ao dono.
- Documentos de análise que tratam isolamento entre usuários como P1 devem ser lidos com esta decisão em mente.

## Fora de escopo

Remover contas/papéis do código agora. É uma simplificação ampla, posterior.
