# ADR-016 — Modo local padrão; contas apenas no modo servidor

**Status:** Aceito · 2026-12-15 · complementa o ADR-015 (single-user)

## Contexto

O produto é single-user e local-first (ADR-015). Hoje a UI exige login por conta mesmo numa instalação local, o que é atrito desnecessário. O backend, porém, é um servidor HTTP em loopback alcançável por qualquer processo local, então a sessão autenticada continua necessária.

## Decisão

1. **Modo local é o padrão**: a UI oferece "Entrar no modo local", que obtém uma sessão via `/auth/local` (restrita a loopback, já existente). Sem senha, sem criação de conta.
2. **Modo servidor é opcional**: login por conta, gestão de usuários e RBAC ficam disponíveis quando existir um servidor/hub online (`CALMON_DEPLOYMENT_MODE=server`).
3. **A sessão HTTP nunca é removida**: o modo local troca o atrito de login, não a autenticação.
4. **Dados continuam locais primeiro**: uma futura sincronização com conta é aditiva, não substituta.
5. **Cofre e companion**: o PIN do cofre permanece independente; companion mobile pertence ao mesmo dono.

## Consequências

- UI: modo local como caminho principal; "Entrar com conta" secundário/condicionado; gestão de usuários escondida no modo local.
- Backend: flag de modo exposta publicamente (somente leitura) para a UI decidir o que mostrar; sem nova autenticação anônima.
- Código de contas/RBAC preservado para o modo servidor.
- Testes: sessão local em loopback, origens negadas fora de loopback, UI alternando modos, nenhuma regressão no login por conta.

## Fora de escopo

Implementar o hub online/sincronização de conta e remover o sistema de contas.
