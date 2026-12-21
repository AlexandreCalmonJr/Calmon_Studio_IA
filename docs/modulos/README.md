# Módulos do Calmon Studio IA

Mapa modular do sistema. Cada módulo tem uma pasta com **ficha-mãe**, **regras de negócio** e **subfichas por superfície técnica**. Este documento é o índice e registra as decisões que valem para todos.

**Atualizado:** 2026-12-21 · **Estado:** conceito acordado; os 14 módulos documentados (rascunho).

---

## Como ler

```text
docs/modulos/
├── README.md        ← este mapa (camadas, dependências, invariantes, decisões)
└── 01-nucleo/
    ├── README.md    ← ficha-mãe: propósito, fronteira, API, dados, eventos, dependências, pronto
    ├── regras.md    ← RN-* com ID, gatilho, saída, onde, prova, status
    ├── node.md      ← backend Express
    ├── rust.md      ← calmon-api / calmon-storage / calmon-services
    ├── dados.md     ← tabelas, repositórios, migrações, lease
    ├── frontend.md  ← features + services/api + shared
    ├── contratos.md ← scripts contract:*, OpenAPI, flags de convivência
    └── testes.md    ← gates e cobertura por contrato
```

Regras do formato:

1. **Subficha só existe se a superfície existir** (o Shell não tem `node.md` nem `dados.md`).
2. Toda subficha usa o **mesmo template de 6 campos**: Escopo · Dono/arquivos · Entradas/saídas · Depende de/é consumido por · Evidência de pronto · Status.
3. **Vocabulário de status fechado**: `rascunho`, `só Node`, `migrando x/y`, `paridade`, `Rust único`, `estável` — sempre com data.
4. **Números não são escritos à mão**: rotas, testes e cobertura vêm dos scripts de contrato (`contract:*`) e são citados com o nome do script.
5. Regra de negócio tem **ID estável** (`RN-<MÓDULO>-<n>`) e referencia o teste que a prova.

---

## Mapa em 5 camadas (14 módulos)

```text
L5  Entrega        10 · Shell & Entrega
L4  Borda          8 · Integrações & Dispositivos   9a · Segurança & Aprovações
                   9b · Observabilidade & Uso      9c · Automação & Manutenção
L3  Experiências   6 · Estúdios Criativos & Mídia   7 · Desenvolvimento & Workspace
L2  Interação      2 · Chat & Assistente            4a · Agentes & Skills
                   4b · Workflows & Execuções      4c · Control Plane
L1  Runtime de IA  3 · Cérebro & Conhecimento       5 · Modelos, Provedores & Voz
L0  Kernel         1 · Núcleo
```

Os números 1–10 são estáveis. Os filhos (`4a/4b/4c`, `9a/9b/9c`) existem para não renumerar nada quando um módulo grande se divide.

---

## Dependências permitidas

**Regra:** um módulo só importa módulos abaixo dele na lista, ou recebe por evento. Nada de import circular.

| Módulo | Pode depender de |
|---|---|
| 1 Núcleo | nada |
| 3 Cérebro & Conhecimento | 1 |
| 5 Modelos, Provedores & Voz | 1 |
| 2 Chat & Assistente | 1, 3, 5 |
| 4a Agentes & Skills | 1, 3, 5 |
| 4c Control Plane | 1 |
| 4b Workflows & Execuções | 1, 3, 5, 4a, 4c |
| 6 Estúdios Criativos & Mídia | 1, 3, 5 |
| 7 Desenvolvimento & Workspace | 1, 4a, 4b |
| 8 Integrações & Dispositivos | 1, 2, 4a, 4b |
| 9a Segurança & Aprovações | 1 (observa os demais por evento) |
| 9b Observabilidade & Uso | 1 (observa os demais por evento) |
| 9c Automação & Manutenção | 1 (dispara 4b por evento) |
| 10 Shell & Entrega | 1–9 pelas APIs públicas |

---

## Invariantes do sistema

1. **Contrato antes de código** — cada módulo expõe API pública (rotas + tipos em `calmon-contracts` / `src/shared/contracts`); ninguém importa arquivo interno de outro módulo.
2. **Posse de dados** — cada módulo é dono das suas tabelas e é o único que escreve nelas. Leitura cruzada passa por contrato ou evento.
3. **Evento para o que sobe** — aviso de baixo para cima usa o barramento de eventos, nunca chamada de volta.
4. **Pasta ≠ dono** — `liveTransport` em `server/control-plane/` é do módulo 2; `metricsStore` é do 9b.
5. **IA não tem poder próprio** — Calmon (persona do módulo 2) propõe capacidades; o 4c decide; o 9a audita. Nenhum agente executa fora da política.

---

## Eventos

Convenção: `dominio.entidade.acao` no passado, fato consumado, com chave de idempotência e sem segredo no payload (a redação é do Núcleo).

```text
núcleo.auth.session.created      modelos.provider.health.changed
núcleo.auth.session.revoked      cérebro.memory.indexed
núcleo.settings.changed          cérebro.rag.query.completed
núcleo.vault.key.updated         agentes.run.started / run.step.appended
chat.channel.message.received   agentes.run.artifact.created
chat.chat.message.appended      agentes.approval.requested
chat.chat.stream.delta          operações.notification.created
estúdios.artifact.created       operações.audit.appended
integrações.device.paired       operações.metrics.snapshot
```

O catálogo detalhado de cada produtor/consumidor fica na ficha-mãe do módulo.

---

## Decisões fechadas

| Data | Decisão |
|---|---|
| 2026-12-20 | O sistema tem 5 camadas e 14 módulos (10 pais + `4a/4b/4c/9a/9b/9c`). Mais de 14 só com mais de uma pessoa no projeto. |
| 2026-12-20 | Dependência só desce para o kernel ou passa por evento. |
| 2026-12-20 | Cada módulo é dono das suas tabelas; ninguém escreve na tabela do vizinho. |
| 2026-12-20 | `8` é dono do transporte WebSocket; `2` define o vocabulário dos eventos. |
| 2026-12-20 | `9c` é dono do tempo (agendador); `4b` é dono da execução. |
| 2026-12-20 | Aprovação: `4c` bloqueia e decide; `9a` mostra, notifica e audita. |
| 2026-12-20 | Calmon **não é módulo**: é a persona/governador do `2`, limitado pelo `4c`. |
| 2026-12-21 | Documentação modular em `docs/modulos/`: ficha-mãe + `regras.md` + subfichas por superfície. |

A visão de sistema (Runtime do SO, mobile sem Capacitor, Central de Segurança, governador Calmon) fica no `ADR-018-VISAO-SISTEMA.md`, a ser escrito em `docs/referencia/`.

---

## Aberto

- `app_tasks`: gerenciador de tarefas do produto ou operação (`9c`)?
- `agent_conversation_history`: histórico de conversa (`2`) ou trilha de execução (`4b`)?
- MCP: registro e log no `3`; invocação pela `4a` durante um run?
- Notebooks: índice no `3`; UI no `6`?
- `intelligenceRouter` e `ontologyRouter`: sem dono; proposta `3`.
- `systemRouter`: corte por prefixo entre `1` (settings/auth) e `9b` (logs/diagnóstico/métricas/health).
- GitHub: operações git no `7`; OAuth/pareamento de conta no `8`?
- Persistência própria do `4c` (aprovações, idempotência) ainda não existe.

---

## Roadmap

| Fase | Entrega | Saída |
|---|---|---|
| **F0** | Fichas dos módulos + migração Rust dos domínios de aplicação | contratos em `paridade` |
| **F1** | `capabilities.json` por módulo + registro no `4c` + spike do Runtime do SO (só leitura) | capacidade de leitura aprovada e auditada |
| **F2** | Central de Segurança MVP (detecção, aprovações, auditoria); firewall depois | SOC + aprovação funcionando |
| **F3** | Mobile real substituindo o Capacitor | app mobile pareado ao desktop |
| **F4** | Governador Calmon sobre o registro de capacidades | cenários golden verdes |
