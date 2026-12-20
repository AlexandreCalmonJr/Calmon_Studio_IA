# Lacunas Backend → Frontend novo (`frontend-server/`) — 19/12/2026

> Auditoria focada em **domínios de API que o backend expõe e o frontend novo
> ainda não referencia**. Complementa `MAPA_FRONTEND_NOVO.md` e
> `GAPS_FRONTEND_BACKEND_2026-12-07.md` (esta última cobre o frontend antigo).

## 1. Método

- Extração dos caminhos declarados nos routers (`server/**`: `router.get|post|…('/rota')`).
- Extração de literais de caminho usados em `frontend-server/src/**`.
- Cruzamento pelo primeiro segmento (`/voice`, `/tasks`, …).

Limitações da heurística (confirmadas manualmente):

- `brainRouter` é montado em `/brain`: `/schema`, `/lanes`, `/python`, `/mcp` e
  `/backup` aparecem como domínios soltos no cruzamento bruto, mas **são
  consumidos** via `/brain/*`.
- Literais de rota de tela (ex.: `/settings` da navegação) contam como
  cobertura de API; os casos relevantes foram conferidos à mão.
- Routers aninhados (`router.use('/remote')`) e paths montados por template
  escapam do cruzamento automático.

## 2. Domínios do backend cobertos pelo frontend novo (22)

`/agents`, `/approvals`, `/architecture`, `/assistant`, `/auth`, `/brain`,
`/chat`, `/control-plane`, `/knowledge`, `/models`, `/office`, `/packs`,
`/prompts`, `/security`, `/system`, `/tasks`, `/usage`, `/user`, `/voice`,
`/workspace`, além do canal WS `/ws` (`live.*`) e das rotas `/settings` e
`/skills`.

## 3. Lacunas reais por prioridade

### P1 — páginas do novo frontend ainda são mock (backend pronto)

| Domínio | Rotas | Onde no novo | Valor |
|---|---:|---|---|
| `/workflows` | 6 | Fluxos (`FlowsPage`) | Criar/executar/histórico de fluxos |
| `/scheduler` | 7 | Agendador | Jobs, execuções e configuração |
| `/media` | 7 | Estúdio de Mídias/Vídeo | Geração real de mídia |
| `/notebooks` | 11 | Knowledge Studio | Pastas, entregáveis e notebook |
| `/integrations` | 12 | Integrações | O painel existe, mas chama `/system/webhooks` e `/packs`; os 12 endpoints de `/integrations` não são usados |
| `/maestro` | 3 | (sem tela) | Roteamento/playbooks do assistente |
| `/intelligence` | 3 | (sem tela) | Registry de inteligência/agentes |
| `/coding`, `/ide` | 6 + 4 | Arquivos/IDE | Sessões de código e IDE além do workspace |

### P2 — control plane, assistente e dispositivos

`/remote` (13), `/companion` (6), `/memory` (6), `/channels` (5),
`/assistants` (5), `/profiles` (5), `/artifacts` (4), `/devices` (4),
`/offline-brain` (5), `/studio-projects` (8), `/spreadsheets` (4),
`/quality-studio` (4), `/design-studio` (3), `/studios` (3), `/domains` (3),
`/github` (3), `/agent-routes` (3), `/workspaces` (3), `/push` (3),
`/apps` (4), `/admin` (5), `/hardware` (2), `/infra` (2), `/learning` (2),
`/android-app` (2), `/sync` (2), `/mobile` (1), `/audit` (1), `/identity` (1),
`/tools` (1), `/backend-studio` (4), `/mock-server` (3).

Muitas dessas são **entradas** externas (mobile, remote host, webhooks), não
consumo do frontend web: avaliar caso a caso antes de portar UI.

### P3 — rotas avulsas relevantes

- `/voice/local-models` e `/voice/tts/sentences` (o Modo Live usa `/voice/tts`).
- `/agent-routes` (rotas de modelo por agente).
- `/schema`, `/info`, `/health`, `/export`, `/import`, `/bundle` quando não
  cobertos por um prefixo maior.

## 4. Ordem sugerida

1. `/workflows` + `/scheduler` (Fluxos e Agendador saem do mock).
2. `/media` (Estúdio de Mídias real).
3. `/notebooks` (Knowledge Studio).
4. `/integrations` (o painel de Integrações passa a listar/conectar de verdade).
5. `/maestro` + `/intelligence` (telemetria de roteamento no AI Studio).
6. Dispositivos/mobile (`/companion`, `/devices`, `/remote`) por último,
   junto com a decisão sobre o shell mobile.
