# ADR-018 — Visão de sistema: capacidade, SO, mobile e o governador Calmon

**Status:** Proposto · 2026-12-21 · complementa o ADR-017 (backend Rust), o ADR-015 (single-user) e os ADR-005/006 (shell desktop)

## Contexto

O produto nasceu como aplicativo e quer virar sistema: um Modo Live estilo Jarvis que futuramente age no próprio SO, um aplicativo mobile real (substituindo o Capacitor), uma Central de Segurança que vai de SOC e resposta a incidentes até firewall, e a IA Calmon governando os módulos. O backend e o runtime privilegiado devem ser Rust.

O risco central é dar poder à IA sem uma fronteira. Um agente com acesso direto ao SO é um bypass de toda a arquitetura de segurança já construída (control plane, aprovação, auditoria, sandbox).

## Decisão

1. **IA não tem poder próprio.** Calmon (persona do módulo 2) **propõe** capacidades; o Control Plane (4c) **decide**; a Segurança (9a) **mostra e audita**. Nenhum agente executa fora dessa cadeia.
2. **Capacidade, não acesso.** Cada poder sobre o sistema é uma capacidade nomeada e tipada, declarada por módulo em `capabilities.json` (nome, escopo, risco, rota, schema de entrada), com referência a uma regra `RN-*`. O manifesto é a fonte única das ferramentas do Calmon, dos contratos de teste e da documentação.
3. **Níveis de risco.** 0 leitura livre · 1 escrita reversível (undo obrigatório) · 2 execução (sandbox + registro) · 3 privilegiado (aprovação humana) · 4 irreversível (dupla confirmação + backup).
4. **Runtime privilegiado é um módulo separado (11).** Um helper por SO, com IPC estreito, comandos assinados e allowlist; o app principal nunca roda como root/administrador. Firewall, serviços e processos privilegiados só existem lá.
5. **Central de Segurança evolui do 9a**, em cinco subdomínios: detecção (SOC), resposta a incidente, postura/hardening, rede/firewall e identidade. O 9a decide; o 11 aplica. Firewall próprio exige threat model, decisão de falha aberta/fechada e aprovação humana.
6. **Mobile real.** O Capacitor é aposentado; o mobile será companion do cérebro no desktop, com pareamento e sync no módulo 8. A escolha entre Tauri 2 mobile (recomendado) e nativo Kotlin acontece no início da fase mobile, não agora. No Android, "poder no SO" é sandbox: firewall só via `VpnService` ou root.
7. **Calmon não é módulo.** É a persona/governador do 2, limitado pelo 4c. Ele planeja sobre o registro de capacidades e é testável com cenários golden sem tocar no SO real.
8. **O mapa não renumera.** Hoje 14 módulos; o 11 Runtime do SO entra quando a fase começar; o mobile vira módulo próprio só se tiver cadência de release própria.
9. **Rust é o alvo** do backend e do runtime privilegiado; o Node permanece como toolchain do frontend e rotas restantes até a migração concluir.

## Consequências

- Cada módulo passa a ter `capabilities.json`; docs e contratos são gerados dele.
- Aprovação por nível de risco, dry-run, undo e sandbox por padrão.
- Fases: **F0** fichas e migração dos domínios de aplicação · **F1** capacidades + spike do Runtime do SO (só leitura) · **F2** Central de Segurança MVP · **F3** mobile real · **F4** governador Calmon. Cada fase só começa com a anterior em `paridade` nos contratos.
- Nenhum recurso novo de Capacitor; o app mobile atual fica congelado até a fase 3.
- O Calmon será testado com cenários golden antes de qualquer capacidade de risco ≥ 2.

## Fora de escopo

Implementar agora o Runtime do SO, o app mobile, o firewall ou o governador. Este ADR fixa a direção e as fronteiras; cada peça terá seu plano e seus módulos.
