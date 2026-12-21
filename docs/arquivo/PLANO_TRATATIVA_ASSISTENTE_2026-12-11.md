# Plano de tratativa completo — Auditoria do Modo Assistente

> **Data:** 11/12/2026
> **Base:** [AUDITORIA_MODO_ASSISTENTE_2026-12-11.md](./AUDITORIA_MODO_ASSISTENTE_2026-12-11.md)
> **Versão auditada:** `calmon-dashboard@3.2.0` (commit `3b4fa97`)
> **Escopo:** plano de execução completo para os 8 achados prioritários (F1–F8), com mudanças por arquivo, contratos, testes, migrações, rollout, rollback e critérios de aceite.
> **Natureza:** plano executado. Os PRs 00–14 e os eventos/métricas de §17 estão no código. Veja o status real em [§26](#26-status-de-execução).

---

## Índice

1. [Sumário executivo](#1-sumário-executivo)
2. [Contexto, escopo e exclusões](#2-contexto-escopo-e-exclusões)
3. [Baseline e pré-requisitos](#3-baseline-e-pré-requisitos)
4. [Mapa dos achados com evidências](#4-mapa-dos-achados-com-evidências)
5. [Decisões de arquitetura (ADRs)](#5-decisões-de-arquitetura-adrs)
6. [Épico F2 — Rate limit](#6-épico-f2--rate-limit-em-assistantcommand-e-commandstream)
7. [Épico F8 — Limites alinhados](#7-épico-f8--limites-alinhados-entre-ui-schema-e-rota)
8. [Épico F1 — Contrato de intenções](#8-épico-f1--contrato-único-de-intenções)
9. [Épico F5 — Dependência do Electron](#9-épico-f5--sinalizar-dependência-do-electron)
10. [Épico F7 — Tokens de companion](#10-épico-f7--persistência-e-revogação-de-tokens-de-companion)
11. [Épico F4 — Air-gapped vs. ação sensível](#11-épico-f4--separar-sem-rede-de-ação-sensível)
12. [Épico F3 — Live no HUD](#12-épico-f3--live-por-websocket-no-hud)
13. [Épico F6 — Tool-calling multi-provedor](#13-épico-f6--tool-calling-multi-provedor)
14. [Plano de PRs](#14-plano-de-prs)
15. [Cronograma e paralelização](#15-cronograma-e-paralelização)
16. [Estratégia de testes](#16-estratégia-de-testes)
17. [Observabilidade e métricas](#17-observabilidade-e-métricas)
18. [Segurança e privacidade — checklist](#18-segurança-e-privacidade--checklist)
19. [Migrações e compatibilidade](#19-migrações-e-compatibilidade)
20. [Rollout e rollback](#20-rollout-e-rollback)
21. [Riscos e mitigações](#21-riscos-e-mitigações)
22. [Definition of Ready / Done](#22-definition-of-ready--done)
23. [Decisões abertas](#23-decisões-abertas)
24. [Anexos](#24-anexos)
25. [Conclusão](#25-conclusão)

---

## 1. Sumário executivo

### 1.1 Objetivo

Eliminar ou mitigar os oito achados da auditoria do Modo Assistente, preservando o comportamento atual dos caminhos de fallback e sem introduzir regressões de segurança.

### 1.2 Resultado esperado

| Achado | Situação atual | Situação alvo |
| --- | --- | --- |
| F1 | 90 catálogo / 94 detector / 94 handlers, com divergências | 96 / 96 / 98, contrato testado no CI, 0 divergências não documentadas |
| F2 | Comandos e streams sem limite | 20 comandos/min e 10 streams/min por usuário, 2 streams simultâneos |
| F8 | 50/500 linhas, PIN 4–12/4–32 | Limites únicos, schema e UI alinhados, truncamento explícito |
| F5 | Ação desktop pode parecer concluída no navegador | Aviso claro “somente no app desktop”, sem falso sucesso |
| F7 | Tokens de companion voláteis | Persistidos no SQLite, revogação por dispositivo, lista sem token |
| F4 | “Air-gapped” mistura rede e ações poderosas | Duas listas semânticas + confirmação obrigatória |
| F3 | Live WS só no Companion | HUD usa Live quando disponível, com fallback Web Speech |
| F6 | Tools só no Gemini | Matriz publicada; paridade opcional em OpenAI/Anthropic |

### 1.3 Estratégia

- **Onda 0 (P0):** F2 + F8 + F1. Fecha custo/abuso e impede piora da divergência.
- **Onda 1 (P1):** F5 + F7 + F4. Corrige “verdade” de UX, persistência e política.
- **Onda 2 (P2):** F3. Melhora a experiência de voz sem quebrar fallback.
- **Onda 3 (P3):** F6. Transparência primeiro; paridade de provedores só com demanda.

### 1.4 Esforço total

| Onda | Esforço | Janela sugerida |
| --- | --- | --- |
| 0 | 3–5 dias-dev | Semana 1 |
| 1 | 4–6 dias-dev | Semanas 2–3 |
| 2 | 5–8 dias-dev | Semanas 4–5 |
| 3 | 2 + 8–12 dias-dev | Semana 6 (fase A) e depois (fase B) |
| **Total** | **14–31 dias-dev** | **6–9 semanas** |

> A faixa superior inclui F6-B. Sem F6-B, o total fica em **14–19 dias-dev**.

---

## 2. Contexto, escopo e exclusões

### 2.1 O que está no escopo

- Rotas `/assistant/command` e `/assistant/command/stream`.
- Schema e UI de limites (rows/PIN).
- Catálogo JSON, detector e executor de intenções.
- HUD: ações de desktop, Live voice, limites, avisos.
- Companion: persistência/revogação de tokens.
- Política de air-gapped e confirmação de ações sensíveis.
- Tool-calling no caminho LLM.
- Testes, documentação, métricas e migrações relacionadas.

### 2.2 O que está fora do escopo

- Refatoração visual ampla do HUD.
- Speech-to-speech full-duplex (o Live atual é entrada de áudio + texto/TTS).
- Substituição do Web Speech por outro provedor de STT.
- Redesenho do Control Plane ou do sistema de aprovação.
- Migração de banco para PostgreSQL.
- Correções dos achados C1/C2/C3 (backlog derivado, §24.3).

### 2.3 Premissas

1. O produto continua local-first; air-gapped não pode fazer chamadas externas.
2. O app desktop (Electron) é o único executor de ações de sistema.
3. O HUD pode rodar no navegador; toda ação dependente de Electron deve degradar com mensagem clara.
4. O catálogo JSON continua sendo a especificação de produto; detector e executor devem concordar com ele.
5. Não há prazo externo rígido; a ordem é por risco.

---

## 3. Baseline e pré-requisitos

### 3.1 Comandos de baseline

```bash
npm ci                     # se node_modules estiver inconsistente
npm rebuild esbuild         # se o erro de plataforma aparecer
npm run typecheck
npm run typecheck:server
npm run test:server
npm run test:services
npm run test:e2e -- assistant-hud.spec.ts
```

### 3.2 Problema conhecido do ambiente

Durante a auditoria, `npx tsx` falhou com:

```
You installed esbuild for another platform than the one you're currently using.
Specifically: "@esbuild/linux-x64" is present but this platform needs "@esbuild/win32-x64".
```

Isso indica `node_modules` copiado de Linux/WSL para Windows. **Não é um achado do produto**, mas bloqueia a validação local. Ação: `npm ci` ou `npm rebuild esbuild` antes de começar.

### 3.3 Baseline de referência

Antes de qualquer PR, registrar:

- contagem de intenções por fonte (script do §4.2);
- resposta de `/assistant/command` sem `sessionId` e com `sessionId`;
- comportamento do HUD no navegador e no Electron;
- logs de `/assistant/command/stream` (eventos `token`, `final`, `error`);
- tempo de resposta do LLM (p50/p95) para comparar depois do rate limit.

### 3.4 Pré-requisito de cobertura: testes `.tsx` do assistente

Os scripts `test`, `test:unit` e `test:services` usam o glob
`src/services/assistant/__tests__/*.test.ts`, que **não inclui** os arquivos
`.test.tsx` (`hudView.test.tsx` e `calmonCore.test.tsx`). Como F3 e F5 alteram
justamente o HUD, incluir o padrão antes de começar:

```json
"test:services": "tsx --test ... src/services/assistant/__tests__/*.test.ts src/services/assistant/__tests__/*.test.tsx ..."
```

Validar com:

```bash
npx tsx --test src/services/assistant/__tests__/*.test.tsx
```

Sem isso, os testes de HUD podem passar despercebidos no CI.

---

## 4. Mapa dos achados com evidências

### 4.1 Tabela de evidências

| ID | Evidência no código | Consequência |
| --- | --- | --- |
| F1 | `src/services/assistant/intents/*.json` (90), `intentDetector.ts` (94), `assistantIntents/index.ts` (94) | Help/UI prometem capacidades inexistentes; novas regras podem ficar órfãs |
| F2 | `server/routes/assistantRouter.ts` — `POST /assistant/command` e `/command/stream` só têm `requireAuthOrCompanion` | Custo de LLM e SSE sem teto |
| F8 | `routeSchemas.ts` — `rows.max(500)`, `pin.min(4).max(32)`; HUD corta 50 e fala “4–12 dígitos” | Inconsistência de contrato e UX |
| F5 | `AssistantHudView.tsx` — executa `bridge?.openAllowedApp?.()` sem checar existência | Ação “executa” no vazio no navegador |
| F7 | `companionPairingEngine.ts` — `persistentDeviceTokens` é `Map` | Tokens perdidos no restart; revogação frágil |
| F4 | `assistantIntents/index.ts` — `AIR_GAPPED_SAFE_INTENTS` inclui `execute_command`/`run_script` | Semântica de “sem rede” confundida com “baixo risco” |
| F3 | `useLiveAssistantSession` usado só em `VoiceLiveHudModal.tsx` | HUD principal não usa VAD/barge-in/streaming |
| F6 | `assistantLlm.ts` — `geminiToolCapable` | Ollama/provedor externo não recebem tools |

### 4.2 Script de evidência (reproduzível)

```js
// scripts/audit-assistant-intents.mjs (proposto)
import fs from 'node:fs';
import path from 'node:path';

const files = ['assistantIntents.json', 'additionalAssistantIntents.json', 'specializedAssistantIntents.json'];
const catalog = new Set();
for (const f of files) {
  const json = JSON.parse(fs.readFileSync(path.join('src/services/assistant/intents', f), 'utf8'));
  const top = Object.keys(json)[0];
  for (const category of json[top]) for (const intent of category.intents) catalog.add(intent.name);
}
const detector = fs.readFileSync('src/services/assistant/intents/intentDetector.ts', 'utf8');
const rules = new Set([...detector.matchAll(/name:\s*'([a-z0-9_]+)'/g)].map((m) => m[1]));
const handlers = new Set(
  [...fs.readFileSync('server/routes/assistantIntents/index.ts', 'utf8').matchAll(/\.\.\.(\w+_HANDLERS)/g)]
    .flatMap(() => []) // o script real importa o mapa; aqui é só ilustração
);
console.log({ catalog: catalog.size, rules: rules.size });
```

> O script real deve importar o mapa `ASSISTANT_INTENT_HANDLERS` via `tsx`, não fazer regex no `index.ts`.

---

## 5. Decisões de arquitetura (ADRs)

### ADR-01 — Rate limit por identidade, não por IP

**Decisão:** usar `userId` autenticado; para companion, hash do `device_token`; fallback IP.
**Motivo:** vários usuários atrás do mesmo NAT não devem compartilhar bucket; tokens não podem aparecer em logs/chaves.
**Consequência:** novo helper no `rateLimiter.ts`; testes com chaves distintas.

### ADR-02 — Limites canônicos do produto

**Decisão:** 50 linhas para dashboard/comando; PIN de 4–12 dígitos no **cadastro**; verificação aceita legado de 4–32.
**Motivo:** alinhar UI e schema sem invalidar PINs antigos.
**Consequência:** dois schemas de PIN (`set` e `verify`) e constante compartilhada de rows.

### ADR-03 — Catálogo é a fonte de verdade

**Decisão:** toda intenção detectável e executável deve existir no catálogo, exceto `fallback`/`unknown` (internos).
**Motivo:** eliminar divergência e permitir help/UI gerados.
**Consequência:** adicionar `mcp_*`/`studio_status` ao catálogo; adicionar handlers de `greeting`/`farewell`; teste de contrato.

### ADR-04 — Air-gapped separa “rede” de “impacto”

**Decisão:** `NETWORK_FREE_INTENTS` define o que não faz chamada externa; `SENSITIVE_LOCAL_INTENTS` exige confirmação/UI.
**Motivo:** “local” não significa “inofensivo”.
**Consequência:** `toggle_privacy_mode` só via UI; `execute_command`/`run_script` sempre em `pending_actions`; `manage_memory` com confirmação.

### ADR-05 — Live é preferencial, Web Speech é fallback

**Decisão:** HUD tenta `live.start`; em falha, usa o caminho atual sem mudar a UX.
**Motivo:** não bloquear usuários sem WebSocket/mic permissão.
**Consequência:** flag `calmon_live_voice_enabled` e indicador de transporte.

### ADR-06 — Tool-calling é capability do provedor

**Decisão:** declarar `providerSupportsTools(provider)`; só habilitar quando verdadeiro.
**Motivo:** não prometer tools onde não existem.
**Consequência:** F6-A (transparência) antes de F6-B (implementação).

---

## 6. Épico F2 — Rate limit em `/assistant/command` e `/command/stream`

### 6.1 Ficha

| Campo | Valor |
| --- | --- |
| Prioridade | P0 |
| Esforço | 1–2 dias-dev |
| Dependências | nenhuma |
| Arquivos | `server/security/rateLimiter.ts`, `server/routes/assistantRouter.ts`, testes |
| Risco | baixo |

### 6.2 Problema

As duas rotas conversacionais exigem autenticação, mas não têm limite. Um cliente autenticado pode:

- gerar custo de LLM sem teto;
- abrir vários SSE simultâneos e segurar conexões;
- causar pressão de memória/CPU no servidor.

### 6.3 Design

#### 6.3.1 Novo helper no rate limiter

```ts
// server/security/rateLimiter.ts
export function expressRateLimitWithKey(
  route: string,
  resolveKey: (req: any) => string,
  limit: number,
  windowMs = 60_000,
) {
  return (req: any, res: any, next: () => void) => {
    const key = resolveKey(req) || getClientIp(req);
    const result = serverRateLimit(route, key, limit, windowMs);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
      res.status(429).json({
        detail: `Limite de requisições atingido. Tente novamente em ${Math.ceil(result.retryAfterMs / 1000)}s.`,
        code: 'RATE_LIMITED',
        retryAfterMs: result.retryAfterMs,
      });
      return;
    }
    next();
  };
}
```

#### 6.3.2 Chave do assistente

```ts
// server/routes/assistantRouter.ts (helper local)
import crypto from 'node:crypto';
import { getClientIp, RATE_LIMITS, serverRateLimit } from '../security/rateLimiter.ts';
import { getOwnerUserId } from '../state/serverState.ts';

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
}

function assistantRateKey(req: Request): string {
  const userId = getOwnerUserId(req);
  if (userId) return `user:${userId}`;
  const device = String(req.headers['x-companion-device-token'] || '').trim();
  if (device) return `companion:${hashToken(device)}`;
  return `ip:${getClientIp(req)}`;
}
```

#### 6.3.3 Limites

```ts
// server/security/rateLimiter.ts
export const RATE_LIMITS = {
  // ...
  assistantCommand: { limit: 20, windowMs: 60_000 },
  assistantStream: { limit: 10, windowMs: 60_000 },
} as const;
```

Configuráveis por env, com clamp:

```ts
function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(raw)));
}
```

- `ASSISTANT_CMD_LIMIT_PER_MIN` (default 20, min 1, max 120)
- `ASSISTANT_STREAM_LIMIT_PER_MIN` (default 10, min 1, max 60)
- `ASSISTANT_MAX_CONCURRENT_STREAMS` (default 2, min 1, max 8)

#### 6.3.4 Streams simultâneos

```ts
const activeStreams = new Map<string, number>();

function acquireStreamSlot(key: string, max: number): boolean {
  const current = activeStreams.get(key) || 0;
  if (current >= max) return false;
  activeStreams.set(key, current + 1);
  return true;
}

function releaseStreamSlot(key: string): void {
  const current = activeStreams.get(key) || 0;
  if (current <= 1) activeStreams.delete(key);
  else activeStreams.set(key, current - 1);
}
```

No handler SSE:

```ts
const key = assistantRateKey(req);
if (!acquireStreamSlot(key, maxConcurrent)) {
  res.status(429).json({ detail: 'Muitos streams simultâneos.', code: 'STREAM_LIMIT' });
  return;
}
let released = false;
const release = () => { if (!released) { released = true; releaseStreamSlot(key); } };
req.on('close', release);
res.on('close', release);
try { /* pipeline */ } finally { release(); }
```

#### 6.3.5 Ordem dos middlewares

```
requireAuthOrCompanion → rate limit → parseBody → handler
```

O rate limit deve rodar **antes** do parse para não gastar CPU com payload inválido repetido.

### 6.4 Testes

| Arquivo | Caso |
| --- | --- |
| `server/security/rateLimiter.test.ts` | `expressRateLimitWithKey` usa a chave resolvida; 429 inclui `Retry-After` e `code` |
| `server/security/rateLimiter.test.ts` | buckets independentes por usuário; janela expira |
| `server/routes/assistantRateLimit.test.ts` | 21ª chamada em 60 s → 429; 20 primeiras → 200 |
| `server/routes/assistantRateLimit.test.ts` | 3º stream simultâneo → 429; fechar o 1º libera slot |
| `server/routes/assistantRateLimit.test.ts` | companion usa hash, não token cru |
| `server/routes/assistantRateLimit.test.ts` | `ASSISTANT_CMD_LIMIT_PER_MIN=1` altera o limite |

### 6.5 Critérios de aceite (Gherkin)

```gherkin
Cenário: limite por usuário
  Dado um usuário autenticado
  Quando ele envia 21 comandos em menos de 60 segundos
  Então a 21ª resposta é 429 com code RATE_LIMITED
  E as 20 primeiras foram processadas

Cenário: buckets independentes
  Dado dois usuários distintos
  Quando cada um envia 20 comandos
  Então nenhum recebe 429

Cenário: streams simultâneos
  Dado um usuário com 2 streams abertos
  Quando ele abre o 3º
  Então recebe 429 com code STREAM_LIMIT
  E ao fechar um dos dois, o próximo é aceito

Cenário: token de companion não vaza
  Dado um companion autenticado
  Quando o limite é aplicado
  Então os logs mostram apenas o hash, nunca o token completo
```

### 6.6 Rollout e rollback

- **Rollout:** env vars com defaults seguros; sem migração.
- **Rollback:** remover os middlewares ou setar limites altos por env; sem impacto em dados.
- **Monitoramento:** contar 429 por rota/usuário; alertar se > 5% das requisições.

### 6.7 Riscos

| Risco | Mitigação |
| --- | --- |
| Limite baixo atrapalha uso legítimo | default 20/min; env configurável; medir p95 |
| Stream “preso” não libera slot | `req.on('close')` + `res.on('close')` + flag idempotente |
| Muitos buckets em memória | limpeza já existente a cada 5 min; chaves curtas/hash |

---

## 7. Épico F8 — Limites alinhados entre UI, schema e rota

### 7.1 Ficha

| Campo | Valor |
| --- | --- |
| Prioridade | P0 |
| Esforço | 0,5–1 dia-dev |
| Dependências | nenhuma |
| Arquivos | `src/shared/assistant/limits.ts` (novo), `routeSchemas.ts`, `assistantRouter.ts`, `AssistantHudView.tsx`, testes |
| Risco | baixo/médio (compatibilidade de PIN) |

### 7.2 Problema

| Ponto | UI | Schema | Rota |
| --- | --- | --- | --- |
| Rows do dashboard | 50 | 500 | aceita sem teto explícito; XLSX até 100 |
| PIN | “4–12 dígitos” | 4–32 caracteres quaisquer | — |
| Truncamento | silencioso | — | não informa |

### 7.3 Design

#### 7.3.1 Constantes

```ts
// src/shared/assistant/limits.ts (novo)
export const ASSISTANT_MAX_COMMAND_ROWS = 50;
export const ASSISTANT_MAX_DASHBOARD_ROWS = 50;
export const ASSISTANT_MAX_DASHBOARD_INPUT_ROWS = 500;
export const ASSISTANT_PIN_MIN = 4;
export const ASSISTANT_PIN_MAX = 12;
export const ASSISTANT_PIN_PATTERN = /^\d{4,12}$/;
export const ASSISTANT_PIN_LEGACY_MAX = 32;
```

> `meta.ts` já importa `src/services/...` no servidor, então o caminho compartilhado é viável. Validar com `npm run typecheck:server`; se houver restrição de `rootDir`, mover para `server/security/assistantLimits.ts` e espelhar no cliente com teste de igualdade.

#### 7.3.2 Schemas

```ts
// server/security/routeSchemas.ts
export const AssistantCommandSchema = z.object({
  // ...
  rows: z.array(/* ... */).max(ASSISTANT_MAX_COMMAND_ROWS).optional(),
}).strict();

export const AssistantPinSetSchema = z.object({
  pin: z.string().trim().regex(ASSISTANT_PIN_PATTERN, 'Use de 4 a 12 dígitos.'),
}).strict();

// Verificação aceita PIN legado para não invalidar cadastros antigos.
export const AssistantPinVerifySchema = z.object({
  pin: z.string().trim().min(ASSISTANT_PIN_MIN).max(ASSISTANT_PIN_LEGACY_MAX),
}).strict();
```

#### 7.3.3 Rota do dashboard

```ts
const incomingRows = Array.isArray(body.rows) ? body.rows : [];
const accepted = incomingRows.slice(0, ASSISTANT_MAX_DASHBOARD_INPUT_ROWS);
const rows = accepted.slice(0, ASSISTANT_MAX_DASHBOARD_ROWS);
const truncated = accepted.length > rows.length;
// XLSX: limite de leitura passa a ser ASSISTANT_MAX_DASHBOARD_ROWS
res.json({ dashboard, truncated, inputRowCount: incomingRows.length });
```

#### 7.3.4 HUD

- Usar `ASSISTANT_MAX_COMMAND_ROWS` no `slice`.
- PIN:
  - `inputMode="numeric"`, `pattern="[0-9]*"`, `maxLength={ASSISTANT_PIN_MAX}`.
  - Filtrar `value.replace(/\D/g, '')` no `onChange`.
  - Botão de submit desabilitado quando `pinInput.length < 4`.
  - Texto: “Use de 4 a 12 dígitos numéricos.”
- Exibir “Dashboard truncado para 50 linhas” quando `truncated`.

### 7.4 Testes

| Arquivo | Caso |
| --- | --- |
| `server/security/routeSchemas.test.ts` (novo) | PIN `1234` e `123456789012` ok; `123` e letras → 400 |
| `server/security/routeSchemas.test.ts` | `rows` com 51 itens → 400 no comando |
| `server/routes/assistantDashboard.test.ts` (novo) | 60 rows → 50 + `truncated: true` |
| `src/services/assistant/__tests__/hudView.test.tsx` | input de PIN filtra letras e limita 12 |
| `src/services/assistant/__tests__/hudView.test.tsx` | anexo CSV com 60 linhas envia 50 |

### 7.5 Critérios de aceite

```gherkin
Cenário: PIN canônico
  Dado que o usuário configura um PIN
  Quando digita 13 dígitos
  Então o campo limita a 12
  E o servidor rejeita com mensagem "Use de 4 a 12 dígitos."

Cenário: PIN legado
  Dado um usuário com PIN antigo de 16 caracteres
  Quando verifica o PIN
  Então a verificação continua funcionando

Cenário: dashboard truncado
  Dado um CSV com 60 linhas
  Quando o HUD envia o anexo
  Então o dashboard tem 50 linhas
  E a UI informa que houve truncamento
```

### 7.6 Rollback

- Reverter schemas para os valores antigos; o truncamento explícito pode permanecer (não quebra contrato).
- PIN: manter `Verify` legado mesmo se `Set` for revertido.

---

## 8. Épico F1 — Contrato único de intenções

### 8.1 Ficha

| Campo | Valor |
| --- | --- |
| Prioridade | P0 |
| Esforço | 2–3 dias-dev |
| Dependências | nenhuma |
| Arquivos | catálogo JSON, `intentDetector.ts`, `meta.ts`, `assistantIntents/index.ts`, novo teste + script |
| Risco | médio (ordem de regras e falso positivo) |

### 8.2 Problema

Três fontes evoluem separadas. Exceções atuais:

| Divergência | Itens |
| --- | --- |
| Catálogo sem regra | `fallback`, `unknown` |
| Catálogo sem handler | `greeting`, `farewell` |
| Regra sem catálogo | `mcp_call_tool`, `mcp_add_server`, `mcp_approve`, `mcp_list_tools`, `mcp_status`, `studio_status` |
| Handler sem regra | `fallback`, `unknown` |

### 8.3 Design

#### 8.3.1 Fonte de verdade pretendida

```
Catálogo JSON (96)
   ├── detector (96)  → toda intenção de produto tem regra
   └── executor (98)  → catálogo + fallback + unknown
```

`fallback` e `unknown` são **internos**: existem no executor, mas não no catálogo nem no detector.

#### 8.3.2 Passo 1 — Teste de contrato

```ts
// server/routes/assistantIntentContract.test.ts (novo)
import test from 'node:test';
import assert from 'node:assert/strict';
import { DETECTABLE_INTENT_NAMES } from '../../src/services/assistant/intents/intentDetector.ts';
import { ASSISTANT_INTENT_HANDLERS } from './assistantIntents/index.ts';
import additional from '../../src/services/assistant/intents/additionalAssistantIntents.json' with { type: 'json' };
import assistant from '../../src/services/assistant/intents/assistantIntents.json' with { type: 'json' };
import specialized from '../../src/services/assistant/intents/specializedAssistantIntents.json' with { type: 'json' };

const INTERNAL = new Set(['fallback', 'unknown']);

function catalogNames(): string[] {
  const categories = [
    ...additional.additional_assistant_intents,
    ...assistant.assistant_intents,
    ...specialized.specialized_assistant_intents,
  ];
  return categories.flatMap((c) => c.intents.map((i) => i.name));
}

test('catálogo, detector e executor estão em sincronia', () => {
  const catalog = new Set(catalogNames());
  const detected = new Set(DETECTABLE_INTENT_NAMES);
  const handled = new Set(Object.keys(ASSISTANT_INTENT_HANDLERS));

  assert.deepEqual([...catalog].filter((n) => !detected.has(n)), [], 'catálogo sem regra');
  assert.deepEqual([...catalog].filter((n) => !handled.has(n)), [], 'catálogo sem handler');
  assert.deepEqual([...detected].filter((n) => !catalog.has(n)), [], 'regra sem catálogo');
  assert.deepEqual(
    [...handled].filter((n) => !detected.has(n) && !INTERNAL.has(n)),
    [],
    'handler órfão'
  );
  assert.equal(new Set(catalogNames()).size, catalogNames().length, 'nome duplicado no catálogo');
});
```

> O teste usa `with { type: 'json' }`; se o runtime não suportar, importar via `fs.readFileSync`/`JSON.parse`, como o script de auditoria.

#### 8.3.3 Passo 2 — Fechar lacunas

**(a) `greeting` e `farewell`**

Adicionar regras no detector (perto do fim, antes de fallback):

```ts
{ name: 'greeting', patterns: [/^(oi|ola|e ai|eai|bom dia|boa tarde|hey|alo)\b/], confidence: 0.92 },
{ name: 'farewell', patterns: [/^(tchau|ate logo|ate mais|falou|adeus|boa noite)\b/], confidence: 0.9 },
```

Cuidados:

- “boa noite” é ambíguo (saudação vs. despedida). Regra: se a mensagem tiver só “boa noite”, tratar como `farewell`; se tiver “boa noite, tudo bem?”, tratar como `greeting`. Testar os dois.
- Não capturar “bom dia” dentro de pedidos (“bom dia, qual a previsão?”) — a regra de clima deve vir antes, ou usar `excludes` para verbos de pedido.

Handlers em `meta.ts`:

```ts
export const greeting: IntentHandler = (ctx) => ok(
  `Olá! Sou ${ctx.assistantName || 'seu assistente'}. Posso ajudar com tarefas, agenda, finanças, estudos e mais.`,
  { card: card('observacoes', 'Olá!', 'Assistente', 'Como posso ajudar hoje?', 'Assistente pessoal') }
);

export const farewell: IntentHandler = () => ok('Até logo! Se precisar, é só chamar.');
```

Adicionar ao `META_HANDLERS` e remover de `NON_INTERCEPTED_INTENTS`.

**(b) `mcp_*` e `studio_status`**

Adicionar ao `specializedAssistantIntents.json` (ou novo `connectorsAssistantIntents.json`) com `description`, `slots` e `examples`, por exemplo:

```json
{
  "category": "Conectores e Ferramentas",
  "intents": [
    {
      "name": "mcp_list_tools",
      "description": "Listar ferramentas disponíveis em servidores MCP conectados.",
      "slots": ["server"],
      "examples": ["Quais ferramentas MCP eu tenho?", "Lista as tools do servidor MCP."]
    },
    {
      "name": "studio_status",
      "description": "Consultar o estado do Studio e do Control Plane.",
      "slots": [],
      "examples": ["Como está o Studio?", "Qual o status do Control Plane?"]
    }
  ]
}
```

> Se o produto não quiser expor MCP no catálogo de voz, a alternativa é remover essas regras do detector e tratar como tool interna. Nesse caso, o teste precisa de uma lista `TOOL_ONLY_INTENTS`. **Decisão recomendada:** expor, porque já existem handlers e respostas em linguagem natural.

#### 8.3.4 Passo 3 — Script de auditoria

`scripts/audit-assistant-intents.mjs`:

- lê os três JSON;
- importa `DETECTABLE_INTENT_NAMES` e `ASSISTANT_INTENT_HANDLERS` via `tsx` (ou replica a extração de nomes);
- imprime tabela por categoria, contagens e diff;
- `process.exitCode = 1` se houver divergência não documentada;
- flags `--json` e `--strict`.

`package.json`:

```json
"audit:assistant": "tsx scripts/audit-assistant-intents.mjs",
"audit:assistant:strict": "tsx scripts/audit-assistant-intents.mjs --strict"
```

#### 8.3.5 Passo 4 — Help derivado do catálogo

- `listCapabilitiesText()` já conta `ALL_INTENTS`; após a mudança, passa a refletir 96.
- Opcional: gerar a lista por categoria a partir de `INTENT_CATEGORIES` para o handler `help`, evitando texto manual.

### 8.4 Testes

| Arquivo | Caso |
| --- | --- |
| `server/routes/assistantIntentContract.test.ts` | igualdade catálogo × detector × executor |
| `server/routes/assistantIntentContract.test.ts` | nomes duplicados, exemplos vazios, slots inválidos |
| `src/services/assistant/__tests__/intentDetector.test.ts` (novo) | “oi”, “bom dia”, “tchau”, “boa noite” isolado, “boa noite, tudo bem?” |
| `src/services/assistant/__tests__/intentDetector.test.ts` | “bom dia, qual a previsão?” continua `get_weather` |
| `server/routes/assistantIntents/meta.test.ts` (novo) | `greeting`/`farewell` retornam card/resposta |
| `scripts/audit-assistant-intents.mjs` | execução local e em CI |

### 8.5 Critérios de aceite

```gherkin
Cenário: contrato no CI
  Dado que alguém adiciona uma regra sem handler
  Quando o CI roda npm test
  Então o teste de contrato falha apontando a intenção

Cenário: saudação local
  Dado o modo air-gapped sem LLM
  Quando o usuário diz "bom dia"
  Então recebe uma saudação determinística
  E nenhuma chamada externa é feita

Cenário: auditoria
  Quando rodo npm run audit:assistant
  Então vejo 96 intenções de catálogo, 96 regras e 98 handlers
  E zero divergências não documentadas
```

### 8.6 Riscos

| Risco | Mitigação |
| --- | --- |
| “Boa noite” classificado errado | testes de ambiguidade; regra explícita |
| `greeting` sequestra pedidos | `excludes` para verbos de ação; ordem de regras |
| Teste importa dependências pesadas | testar o mapa exportado; rodar em `server/routes/*.test.ts` |
| Catálogo cresce sem critério | revisão de produto + exemplos obrigatórios |

---

## 9. Épico F5 — Sinalizar dependência do Electron

### 9.1 Ficha

| Campo | Valor |
| --- | --- |
| Prioridade | P1 |
| Esforço | 1–2 dias-dev |
| Dependências | nenhuma |
| Arquivos | `automationOutbox.ts`, `AssistantHudView.tsx`, `assistantHudEngine.ts`, testes |
| Risco | baixo |

### 9.2 Problema

No navegador, `bridge` é `undefined`; o código usa `bridge?.openAllowedApp?.()` e segue como se tivesse executado. O usuário vê “SPEAKING” e um card, sem saber que nada aconteceu.

### 9.3 Design

#### 9.3.1 Helper de bridge

```ts
// src/services/assistant/automation/desktopBridge.ts (novo) ou em automationOutbox.ts
export interface CalmonDesktopBridge {
  lockWorkstation?: () => Promise<unknown>;
  openAllowedApp?: (app: string) => Promise<unknown>;
  setSystemVolume?: (direction: string) => Promise<unknown>;
  sendMediaKey?: (key: string) => Promise<unknown>;
  runWingetInstall?: (pkg: string) => Promise<unknown>;
  runUacUpdate?: (action: string) => Promise<unknown>;
  // ...
}

export function getDesktopBridge(): CalmonDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { calmonDesktop?: CalmonDesktopBridge }).calmonDesktop ?? null;
}

export function isDesktopBridgeAvailable(): boolean {
  return getDesktopBridge() !== null;
}
```

#### 9.3.2 HUD — execução direta

```ts
const bridge = getDesktopBridge();
if (!bridge) {
  const message = 'Esta ação precisa do app desktop. Abra o Calmon Studio no PC para executar.';
  setLiveAssistantCaption(message);
  setCardStage((prev) => stageCardToCenter(prev, {
    ...result.card!,
    badge: 'Somente desktop',
    summary: `${result.card?.summary || ''}\n${message}`.trim(),
  }));
  setCoreState('IDLE');
  return;
}
// executa normalmente
```

`MultimodalHudCard` já tem `badge` e `summary`; não é necessário mudar o tipo.

#### 9.3.3 HUD — aprovação

No fluxo de “Autorizar”:

```ts
if (pendingElectronAction && !isDesktopBridgeAvailable()) {
  setPendingElectronAction(null);
  setLiveAssistantCaption('Ação aprovada. Ela será executada quando o app desktop estiver aberto.');
  return;
}
```

O backend já registra a aprovação; a execução fica pendente na outbox.

#### 9.3.4 Outbox

```ts
export interface DrainResult {
  executed: number;
  failed: number;
  desktopUnavailable: boolean;
}

export async function drainAutomationOutbox(): Promise<DrainResult> {
  const bridge = getCalmonDesktopBridge();
  if (!bridge) return { executed: 0, failed: 0, desktopUnavailable: true };
  // ...
}
```

No HUD:

```ts
const result = await drainAutomationOutbox();
if (result.desktopUnavailable) {
  setLiveAssistantCaption('Há ações aguardando o app desktop para serem executadas.');
}
```

### 9.4 Testes

| Arquivo | Caso |
| --- | --- |
| `src/services/assistant/__tests__/automationOutbox.test.ts` | sem bridge → `desktopUnavailable: true`, nenhum ack |
| `src/services/assistant/__tests__/automationOutbox.test.ts` | com bridge → executa e ack |
| `src/services/assistant/__tests__/hudView.test.tsx` | `electronAction` sem bridge → badge “Somente desktop” e caption |
| `src/services/assistant/__tests__/hudView.test.tsx` | aprovação sem bridge → mensagem de adiamento |
| `src/services/assistant/__tests__/hudView.test.tsx` | com bridge mockada → chama `openAllowedApp`/`setSystemVolume` |

### 9.5 Critérios de aceite

```gherkin
Cenário: navegador sem Electron
  Dado que window.calmonDesktop não existe
  Quando o assistente responde com electronAction
  Então o card mostra "Somente desktop"
  E nenhuma ação é reportada como concluída

Cenário: app desktop
  Dado que window.calmonDesktop existe
  Quando o assistente responde com electronAction
  Então a ação é executada como hoje
```

### 9.6 Rollback

- Reverter o helper e as mensagens; a outbox pode manter o retorno antigo (`{executed, failed}`) por compatibilidade.

---

## 10. Épico F7 — Persistência e revogação de tokens de companion

### 10.1 Ficha

| Campo | Valor |
| --- | --- |
| Prioridade | P1 |
| Esforço | 1–2 dias-dev |
| Dependências | nenhuma |
| Arquivos | `server/mobile/companionPairingEngine.ts`, `server/routes/assistantRouter.ts`, testes |
| Risco | médio (migração) |

### 10.2 Problema

- `persistentDeviceTokens` é `Map`; restart perde os tokens.
- `verifyPersistentDeviceToken` só consulta o Map.
- O middleware tem fallback SQLite duplicado.
- Não há endpoint de revogação por dispositivo.

### 10.3 Design

#### 10.3.1 Store injetável

```ts
// server/mobile/companionPairingEngine.ts
export interface CompanionDeviceRecord {
  deviceId: string;
  deviceName: string;
  pairedAt: string;
  lastUsedAt?: string;
}

export interface CompanionTokenStore {
  upsert(token: string, record: CompanionDeviceRecord): void;
  get(token: string): CompanionDeviceRecord | null;
  remove(token: string): boolean;
  removeByDeviceId(deviceId: string): boolean;
  list(): CompanionDeviceRecord[];
}

export function createMemoryCompanionTokenStore(): CompanionTokenStore { /* Map */ }
```

#### 10.3.2 Engine com store

```ts
export function createCompanionPairingEngine(store: CompanionTokenStore) {
  return {
    createTicket,
    exchange(pairingToken, deviceName, nowMs) { /* grava no store */ },
    verify(deviceToken) { return store.get(deviceToken) !== null; },
    listDevices() { return store.list(); },
    revokeByDeviceId(deviceId) { return store.removeByDeviceId(deviceId); },
  };
}
```

Manter as funções antigas como wrappers usando um store em memória, para não quebrar testes/imports existentes.

#### 10.3.3 Adapter SQLite

```ts
// server/mobile/sqliteCompanionTokenStore.ts (novo)
export function createSqliteCompanionTokenStore(db: DatabaseSync): CompanionTokenStore {
  return {
    upsert(token, r) {
      db.prepare(`
        INSERT INTO assistant_companion_devices (device_token, device_id, device_name, paired_at, last_used_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(device_token) DO UPDATE SET
          device_name = excluded.device_name,
          last_used_at = excluded.last_used_at
      `).run(token, r.deviceId, r.deviceName, r.pairedAt, r.lastUsedAt ?? r.pairedAt);
    },
    get(token) { /* SELECT */ },
    remove(token) { /* DELETE ... changes > 0 */ },
    removeByDeviceId(id) { /* DELETE ... */ },
    list() { /* SELECT device_id, device_name, paired_at, last_used_at */ },
  };
}
```

Migração:

```sql
ALTER TABLE assistant_companion_devices ADD COLUMN last_used_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_companion_devices_device_id
  ON assistant_companion_devices(device_id);
```

#### 10.3.4 Rotas

| Método | Rota | Corpo | Resposta |
| --- | --- | --- | --- |
| GET | `/assistant/mobile/devices` | — | `{ devices: [{deviceId, deviceName, pairedAt, lastUsedAt}] }` |
| POST | `/assistant/mobile/devices/revoke` | `{ deviceId }` | `{ revoked: true }` |

Regras:

- exigir `requireAuth`;
- nunca retornar `device_token`;
- revogação idempotente (404 ou `revoked: false` se não existir);
- auditoria: registrar `deviceId`, não o token.

#### 10.3.5 Middleware

Substituir o fallback inline por:

```ts
const companionEngine = createCompanionPairingEngine(createSqliteCompanionTokenStore(db));
const requireAuthOrCompanion = (req, res, next) => {
  const token = String(req.headers['x-companion-device-token'] || '').trim();
  if (token && companionEngine.verify(token)) return next();
  requireAuth(req, res, next);
};
```

#### 10.3.2 TTL do token (decisão)

- O token de companion vence. Padrão: **90 dias** (`COMPANION_TOKEN_TTL_DAYS`, clamp 1–3650).
- O vencimento fica em `expires_at` (coluna aditiva). Registros antigos sem a coluna continuam válidos.
- `verifyPersistentDeviceToken` recusa token vencido e remove a linha na hora.
- `last_used_at` é telemetria: no máximo uma escrita a cada 5 min por token.
- O pareamento é a única rota sem login e tem limite de 10 tentativas/min por IP.

### 10.4 Testes

| Arquivo | Caso |
| --- | --- |
| `server/mobile/companionPairingEngine.test.ts` | troca única, expiração do bilhete, TTL do token, clamp do env, throttle do `last_used_at`, hostUrl inválido |
| `server/mobile/companionPairingEngine.test.ts` | store em memória: verify após troca |
| `server/mobile/sqliteCompanionTokenStore.test.ts` (novo) | upsert/get/remove/list com DB em memória |
| `server/routes/assistantMobile.test.ts` (novo) | restart simulado (novo engine com mesmo DB) mantém verify |
| `server/routes/assistantMobile.test.ts` | revogar por deviceId invalida o token |
| `server/routes/assistantMobile.test.ts` | lista não retorna `device_token` |

### 10.5 Critérios de aceite

```gherkin
Cenário: persistência
  Dado um dispositivo pareado
  Quando o servidor reinicia
  Então o device token continua válido

Cenário: revogação
  Dado um dispositivo pareado
  Quando o usuário revoga pelo deviceId
  Então o token deixa de autenticar imediatamente
  E a lista não mostra mais o dispositivo

Cenário: não vazamento
  Quando listo dispositivos
  Então nenhuma resposta contém o token completo
```

### 10.6 Rollback

- Manter o adapter SQLite e o store em memória; se necessário, reverter o middleware para o fallback antigo.
- A coluna `last_used_at` é aditiva; pode ficar.

---

## 11. Épico F4 — Separar “sem rede” de “ação sensível”

### 11.1 Ficha

| Campo | Valor |
| --- | --- |
| Prioridade | P1 |
| Esforço | 1–2 dias-dev |
| Dependências | F1 (organização das intenções) |
| Arquivos | `server/routes/assistantIntents/index.ts`, `meta.ts`, `system.ts`, testes |
| Risco | médio (fricção em automações) |

### 11.2 Problema

`AIR_GAPPED_SAFE_INTENTS` agrupa intenções que **não fazem chamada externa** com intenções que **executam comandos**. Isso confunde política de privacidade com risco operacional.

### 11.3 Design

#### 11.3.1 Duas listas

```ts
/** Intenções que não fazem nenhuma chamada externa. */
const NETWORK_FREE_INTENTS = new Set([
  // finanças, produtividade, saúde local, estudos, mercado local, sistema local...
]);

/** Intenções locais com impacto relevante: exigem confirmação explícita. */
const SENSITIVE_LOCAL_INTENTS = new Set([
  'execute_command',
  'run_script',
  'manage_memory',
  'confirm_action',
  'cancel',
  'undo',
]);
```

> `control_media` (volume/teclas) é local e de baixo impacto; fica fora de `SENSITIVE_LOCAL_INTENTS`.
> `toggle_privacy_mode` **não** entra em `NETWORK_FREE_INTENTS`: mudar de air-gapped para cloud por voz é sensível; deve ser feito na UI de governança.

#### 11.3.2 Regra no executor

```ts
if (privacyMode === 'air_gapped' && !NETWORK_FREE_INTENTS.has(detected.name)) {
  return { handled: false }; // pipeline responde com bloqueio explícito
}

if (SENSITIVE_LOCAL_INTENTS.has(detected.name)) {
  // execute_command/run_script já enfileiram pending_actions;
  // manage_memory/confirm_action precisam do mesmo tratamento.
  // Se o handler ainda não suportar, retornar card de confirmação.
}
```

#### 11.3.3 Ajustes por handler

| Intenção | Comportamento desejado |
| --- | --- |
| `execute_command` | já enfileira `pending_actions`; manter |
| `run_script` | já enfileira; manter |
| `manage_memory` | se apagar/alterar memória, exigir confirmação; leitura pode ser direta |
| `toggle_privacy_mode` | bloquear em air-gapped por voz; só UI |
| `confirm_action` / `cancel` | continuam permitidos (são o próprio mecanismo de confirmação) |
| `control_media` | direto (baixo impacto) |
| `system_monitoring` | direto (somente leitura) |

#### 11.3.4 Mensagens

- Bloqueio de rede: “O modo Air-Gapped está ativo. Esta ação precisa de internet e foi bloqueada. Você pode desativar o modo nas configurações de privacidade.”
- Ação sensível: “Isso executa um comando local. Diga ‘confirmo a execução’ para prosseguir.”
- Privacidade: “Para mudar o modo de privacidade, use o painel de governança. Por segurança, não faço isso por voz.”

### 11.4 Testes

| Arquivo | Caso |
| --- | --- |
| `server/routes/assistantIntents/airGapped.test.ts` (novo) | `get_weather` bloqueado em air-gapped |
| idem | `log_expense` permitido |
| idem | `execute_command` permitido, mas retorna pending |
| idem | `toggle_privacy_mode` bloqueado por voz |
| `server/routes/assistantIntents/system.test.ts` (novo/expandir) | `control_media` retorna `electronAction` |
| `server/routes/assistantIntents/meta.test.ts` | `confirm_action` executa comando pendente |

### 11.5 Critérios de aceite

```gherkin
Cenário: air-gapped bloqueia rede
  Dado privacyMode = air_gapped
  Quando o usuário pede a previsão do tempo
  Então recebe bloqueio explícito
  E nenhuma chamada externa é feita

Cenário: ação sensível
  Dado privacyMode = air_gapped
  Quando o usuário pede para executar "git status"
  Então o comando não roda imediatamente
  E fica pendente de "confirmo a execução"

Cenário: privacidade por voz
  Quando o usuário pede para desativar o air-gapped por voz
  Então o assistente orienta a usar o painel de governança
```

### 11.6 Rollback

- Reverter para a lista única; as mensagens podem permanecer.

---

## 12. Épico F3 — Live por WebSocket no HUD

### 12.1 Ficha

| Campo | Valor |
| --- | --- |
| Prioridade | P2 |
| Esforço | 5–8 dias-dev |
| Dependências | F5 (mesmo HUD) |
| Arquivos | `src/hooks/useLiveAssistantSession.ts`, `src/services/assistant/voice/*`, `AssistantHudView.tsx`, testes |
| Risco | alto (UX de voz) |

### 12.2 Problema

O stack Live (WS, VAD, barge-in, streaming) está pronto e testado, mas só é usado em `VoiceLiveHudModal`. O HUD principal usa Web Speech API, dependente do navegador.

### 12.3 Design

#### 12.3.1 Detecção de capacidade

```ts
// src/services/assistant/voice/liveCapability.ts (novo)
export interface LiveCapability {
  available: boolean;
  reason?: 'no_websocket' | 'insecure_context' | 'no_media_devices' | 'disabled_by_flag';
}

export function detectLiveVoiceCapability(): LiveCapability {
  if (typeof window === 'undefined') return { available: false, reason: 'no_websocket' };
  if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    return { available: false, reason: 'insecure_context' };
  }
  if (typeof WebSocket === 'undefined') return { available: false, reason: 'no_websocket' };
  if (!navigator.mediaDevices?.getUserMedia) return { available: false, reason: 'no_media_devices' };
  const flag = localStorage.getItem('calmon_live_voice_enabled');
  if (flag === 'off') return { available: false, reason: 'disabled_by_flag' };
  return { available: true };
}
```

#### 12.3.2 Estado no HUD

```ts
type VoiceTransport = 'live' | 'webspeech';

const [voiceTransport, setVoiceTransport] = useState<VoiceTransport>('webspeech');
const live = useLiveAssistantSession({
  onServerEvent: (message) => { /* switch por message.type */ },
});
```

#### 12.3.3 Fluxo de áudio

```
1. usuário aperta microfone
2. detectLiveVoiceCapability()
   ├── disponível → live.start('live')
   │     ├── beginAudioTurn('audio/webm')
   │     ├── LiveAudioStream → pushAudioChunk(base64)
   │     ├── endAudioTurn() → live.audio.transcript
   │     └── sendText(transcript) → live.reply
   └── indisponível/falha → SpeechRecognition + SSE
3. resposta falada via speakHudText / TTS
4. barge-in durante fala → live.bargeIn() + stopAudioPlayback()
```

#### 12.3.4 Mapeamento de eventos

| Evento do servidor | Ação no HUD |
| --- | --- |
| `live.started` | `sessionId`, `voiceTransport = 'live'` |
| `live.audio.started` | `micActive = true`, `audioLevel` |
| `live.audio.partial` | `liveUserTranscript` (parcial) |
| `live.audio.transcript` | transcrição final; guarda para enviar |
| `live.thinking` | `coreState = 'THINKING'` |
| `live.reply` | `liveAssistantCaption`, cards, `control`, `pendingApproval`, `action` |
| `live.interrupted` | `stopAudioPlayback()`, volta a ouvir |
| `live.error` | se `session_not_found`/`assistant_unavailable` → fallback |
| `live.fallback` | marca transporte HTTP |

#### 12.3.5 Barge-in

```ts
const monitor = new BargeInMonitor({
  onBargeIn: async () => {
    await live.bargeIn();
    stopAudioPlayback();
    setIsSpeakingAudio(false);
    setCoreState('LISTENING');
  },
});
```

- Iniciar o monitor apenas enquanto `isSpeakingAudio`.
- Parar ao terminar a fala.
- Evitar barge-in do próprio TTS: usar `setAudioDucking(true)` durante a fala (já existe no Electron).

#### 12.3.6 UI

- Indicador discreto: “Voz: Live” / “Voz: Navegador”.
- Reutilizar botões existentes de mute/barge-in.
- Configuração em `localStorage`: `auto` (default), `on`, `off`.
- Se `off`, nem tenta `live.start`.

#### 12.3.7 TTS

- O `live.reply` traz texto, não áudio. Continuar usando `speakHudText` (browser/TTS HTTP).
- Futuro (fora do escopo): streaming de áudio de saída.

### 12.4 Testes

| Arquivo | Caso |
| --- | --- |
| `src/services/assistant/__tests__/liveCapability.test.ts` | flags/ambiente |
| `src/services/assistant/__tests__/hudLiveVoice.test.tsx` | Live disponível → usa hook; eventos atualizam caption |
| idem | `live.start` falha → fallback Web Speech |
| idem | barge-in chama `live.bargeIn` e para áudio |
| idem | flag `off` → não tenta Live |
| `tests/e2e/assistant-hud.spec.ts` | sem WS → fluxo atual funciona |
| `server/control-plane/liveTransport.test.ts` | `live.reply` com `action`, `control`, `pendingApproval` |

### 12.5 Critérios de aceite

```gherkin
Cenário: Live disponível
  Dado que o navegador suporta WebSocket e microfone
  Quando o usuário fala
  Então vê transcrição parcial
  E recebe resposta falada
  E o indicador mostra "Voz: Live"

Cenário: fallback
  Dado que o WebSocket está indisponível
  Quando o usuário fala
  Então o HUD usa SpeechRecognition + SSE
  E nenhuma funcionalidade atual quebra

Cenário: barge-in
  Dado que o assistente está falando
  Quando o usuário começa a falar
  Então o áudio para
  E o assistente volta a ouvir
```

### 12.6 Rollout

- Flag `calmon_live_voice_enabled`: `auto` por padrão.
- Liberar primeiro para internal users; medir erros `live.error`, latência e taxa de fallback.
- Se taxa de fallback > 20%, manter `auto` mas não remover Web Speech.

### 12.7 Riscos

| Risco | Mitigação |
| --- | --- |
| Microfone preso entre transportes | um único transporte ativo; `dispose` no unmount |
| Duplicação de transcrição | não iniciar SpeechRecognition quando Live ativo |
| Autoplay bloqueado | `primeAudioPlayback` no primeiro clique |
| Barge-in falso positivo | threshold 0.12/3 frames; testes |
| Permissão negada | fallback com mensagem clara |

---

## 13. Épico F6 — Tool-calling multi-provedor

### 13.1 Ficha

| Campo | Valor |
| --- | --- |
| Prioridade | P2/P3 |
| Esforço | 2 dias (A) + 8–12 dias (B) |
| Dependências | F1 (catálogo estável) |
| Arquivos | `assistantLlm.ts`, `assistantTools.ts`, `providerEngine.ts`, `hybridAiEngine.ts`, testes |
| Risco | alto (B) |

### 13.2 Problema

`assistantLlm.ts` só habilita tools quando Gemini está configurado:

```ts
const geminiToolCapable =
  isGeminiApiConfigured() && serverState.providerConnectivity.gemini_connected !== false;
```

Com Ollama ou provedor externo, o modelo não recebe as declarações de ferramenta.

### 13.3 Fase A — Transparência (recomendada)

#### 13.3.1 Matriz de capability

```ts
// server/providers/providerCapabilities.ts (novo)
export type ToolSupport = 'native' | 'emulated' | 'none';

export const PROVIDER_TOOL_SUPPORT: Record<string, ToolSupport> = {
  gemini: 'native',
  anthropic: 'none',          // até F6-B
  'openai-compatible': 'none', // até F6-B
  ollama: 'none',
};
```

#### 13.3.2 Retorno do LLM

```ts
return {
  reply,
  provider,
  toolsEnabled: Boolean(toolPack?.declarations.length),
  toolsUnavailableReason: toolPack ? undefined : 'provider_not_tool_capable',
};
```

#### 13.3.3 UI/help

- HUD: se `toolsEnabled === false` e o usuário pediu algo que depende de tool, mostrar “Este provedor não executa ferramentas do Studio”.
- Help: documentar a matriz.
- Docs: `docs/referencia/PROVEDORES_E_TOOLS.md` (novo).

### 13.4 Fase B — Tool loop em provedores externos

#### 13.4.1 Contrato neutro

```ts
// server/control-plane/assistantTools.ts
export interface ProviderToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
}

export function toProviderTool(capability: CapabilityDefinition): ProviderToolSchema {
  return {
    name: sanitizeToolName(capability.id),
    description: `${capability.title}. ${capability.description}`.slice(0, 1024),
    parameters: capability.inputSchema, // converter para JSON Schema puro
  };
}
```

#### 13.4.2 OpenAI-compatible

```ts
openAiBody.tools = declarations.map((t) => ({
  type: 'function',
  function: { name: t.name, description: t.description, parameters: t.parameters },
}));
openAiBody.tool_choice = 'auto';
```

Loop:

```ts
for (let round = 0; round < 4; round += 1) {
  const res = await fetch(...);
  const message = data.choices?.[0]?.message;
  const calls = message?.tool_calls || [];
  if (calls.length === 0) return finalText(message);
  messages.push(message);
  for (const call of calls) {
    const result = await executeTool(call.function.name, JSON.parse(call.function.arguments || '{}'));
    messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result.data) });
  }
}
```

#### 13.4.3 Anthropic

- `tools` com `input_schema`.
- `stop_reason === 'tool_use'` → blocos `tool_use`.
- Enviar `tool_result` no turno seguinte.
- Loop máximo 4.

#### 13.4.4 `assistantLlm.ts`

```ts
const toolCapable = providerSupportsTools(result.provider);
const toolPack = input.toolContext && input.enableTools !== false && toolCapable
  ? buildAssistantToolPack(input.toolContext)
  : undefined;
```

- Manter `ASSISTANT_LLM_TIMEOUT_MS = 25_000` por rodada ou total? **Decisão:** timeout total de 25 s; cada rodada herda o `AbortSignal`.
- Manter air-gapped: `if (privacyMode === 'air_gapped') return null`.
- Manter `MODEL_EXCLUDED_CAPABILITIES` fora de todos os provedores.

### 13.5 Testes

| Arquivo | Caso |
| --- | --- |
| `server/providers/providerCapabilities.test.ts` | matriz |
| `server/maestro/assistantLlm.test.ts` | Gemini → tools; Ollama → sem tools com motivo |
| `server/providers/providerEngine.test.ts` | OpenAI: tool call → execução → resposta |
| idem | Anthropic: tool_use → tool_result |
| idem | capability excluída não aparece no schema |
| idem | JSON bruto de tool call não vaza no texto |
| idem | timeout aborta o loop |

### 13.6 Critérios de aceite

```gherkin
Cenário: transparência
  Dado um provedor sem tool-calling
  Quando o usuário pede uma ação que depende de tool
  Então o assistente informa a limitação
  E não finge que executou

Cenário: paridade (F6-B)
  Dado um provedor OpenAI-compatible
  Quando o modelo pede "studio.agents.list"
  Então o gateway valida e executa
  E a política de aprovação é a mesma do Gemini
```

### 13.7 Rollout

- F6-A: sempre.
- F6-B: flag `ASSISTANT_EXTERNAL_TOOLS=1`, liberar por provedor.
- Rollback: desligar a flag; o caminho Gemini permanece.

---

## 14. Plano de PRs

| PR | Título | Achados | Arquivos | Testes | Estimativa |
| --- | --- | --- | --- | --- | --- |
| 00 | `chore(test): incluir *.test.tsx do assistente` | pré-requisito | `package.json` | testes HUD | 0,2 d |
| 01 | `fix(assistant): constantes e limites alinhados` | F8 | `limits.ts`, `routeSchemas.ts`, `AssistantHudView.tsx` | schemas, hud | 0,5–1 d |
| 02 | `feat(assistant): rate limit por usuário e streams` | F2 | `rateLimiter.ts`, `assistantRouter.ts` | rate limit | 1–2 d |
| 03 | `test(assistant): contrato de intenções` | F1 | teste novo | contrato | 0,5 d |
| 04 | `feat(assistant): greeting/farewell + catálogo MCP` | F1 | JSON, detector, meta | detector/meta | 1 d |
| 05 | `chore(assistant): script audit:assistant` | F1 | script, package.json | script | 0,5 d |
| 06 | `fix(assistant): aviso de ação somente desktop` | F5 | bridge helper, HUD, outbox | hud/outbox | 1–2 d |
| 07 | `feat(assistant): persistir e revogar devices` | F7 | engine, store, rotas | engine/rotas | 1–2 d |
| 08 | `refactor(assistant): separar air-gapped de sensível` | F4 | intents index/handlers | air-gapped | 1–2 d |
| 09 | `feat(assistant): detecção e fallback do Live no HUD` | F3 | capability, hook, HUD | hud live | 2–3 d |
| 10 | `feat(assistant): eventos e barge-in no HUD` | F3 | HUD | hud live | 3–5 d |
| 11 | `feat(assistant): matriz de tools por provedor` | F6-A | capabilities, assistantLlm, docs | provider | 1–2 d |
| 12 | `feat(assistant): tool loop OpenAI/Anthropic` | F6-B | providerEngine, assistantTools | provider | 8–12 d |

**Regra:** um PR não mistura dois épicos, exceto 01 (F8) que pode incluir a constante usada por F2.

---

## 15. Cronograma e paralelização

### 15.1 Linha do tempo

| Semana | Workstream A | Workstream B | Marco |
| --- | --- | --- | --- |
| 1 | PR 01 (F8) | PR 02 (F2) | Onda 0 iniciada |
| 2 | PR 03–05 (F1) | PR 06 (F5) | Contrato no CI |
| 3 | PR 07 (F7) | PR 08 (F4) | Onda 1 concluída |
| 4–5 | PR 09–10 (F3) | Buffer/QA | Live no HUD |
| 6 | PR 11 (F6-A) | Docs/release | Transparência |
| 7+ | PR 12 (F6-B), se aprovado | Melhorias C1–C3 | Paridade opcional |

### 15.2 Duas pessoas

- **Pessoa A (backend/security):** F2, F1, F7, F4, F6.
- **Pessoa B (frontend/UX):** F8 (UI), F5, F3.
- **Revisão cruzada obrigatória:** F2 (segurança), F4 (política), F3 (voz).

#### 15.2.1 Revisão de segurança — PRs 02, 07 e 08 (11/12/2026)

Achados corrigidos:

| # | Achado | Risco | Correção |
| --- | --- | --- | --- |
| 1 | `POST /assistant/mobile/pair/exchange` sem login e sem limite | força bruta no código de 8 hex | limite de 10 tentativas/min por IP |
| 2 | `confirm_action` reivindicava a ação sem checar `status = 'pending'` | dois “confirmo” podiam rodar o mesmo comando | `UPDATE ... AND status = 'pending'` + `changes === 1` |
| 3 | `UPDATE` de status sem `user_id` | defesa em profundidade fraca | `AND user_id = ?` em todas as atualizações |
| 4 | `hostUrl` do bilhete vinha do corpo sem validação | QR podia apontar para esquema estranho | aceita só http/https, com fallback local |
| 5 | `last_used_at` gravava em toda requisição | escrita no SQLite por request | throttle de 5 min por token |
| 6 | `activeTickets` crescia sem limite | memória parada e código velho válido | poda de tickets usados ou vencidos |
| 7 | token de companion nunca vencia | aparelho perdido valia para sempre | TTL de 90 dias e remoção no verify |

Conferido sem achado: chave de rate limit não expõe token cru; portão de streams libera em `close` (fim, erro ou queda); `memory_delete` e `pending_actions` são filtrados por `user_id`.

### 15.3 Uma pessoa

Ordem: F8 → F2 → F1 → F5 → F7 → F4 → F3 → F6-A → (F6-B).
Justificativa: quick wins primeiro; F3 por último na onda 2 para evitar conflito no HUD.

---

## 16. Estratégia de testes

### 16.1 Pirâmide

| Nível | Objetivo | Ferramenta |
| --- | --- | --- |
| Unitário | funções puras, schemas, engine | `node:test` / `tsx` |
| Integração | rotas com DB em memória | `node:test` + `supertest`/fetch interno |
| Componente | HUD com Testing Library | `node:test` + jsdom |
| E2E | fluxo real no navegador | Playwright |

### 16.2 Matriz por achado

| Achado | Unitário | Integração | Componente | E2E |
| --- | --- | --- | --- | --- |
| F1 | detector, contrato | executor | — | — |
| F2 | limiter | rotas 429 | — | opcional |
| F8 | schemas | dashboard | PIN/CSV | anexo |
| F5 | outbox | — | aviso/bridge | navegador vs. Electron |
| F7 | engine/store | revogação | — | companion |
| F4 | listas | executor | — | — |
| F3 | capability | liveTransport | HUD live | HUD voz |
| F6 | tools schema | provider loop | — | — |

### 16.3 Casos de borda obrigatórios

- Rate limit: requisição no limite da janela; relógio virando; múltiplos streams; companion sem token.
- PIN: 4, 12, 13, letras, emoji, espaços; PIN legado.
- Rows: 0, 1, 50, 51, 500, 501.
- Contrato: nome duplicado, exemplo vazio, intenção sem categoria.
- Air-gapped: intenção de rede, intenção local, ação sensível, toggle de privacidade.
- Live: WS indisponível, permissão negada, queda no meio do turno, barge-in, flag off.
- Companion: restart, revogação, token vencido (TTL), token inexistente.
- Tools: provedor sem suporte, tool excluída, argumentos inválidos, timeout.

### 16.4 Comandos

```bash
npm run typecheck
npm run typecheck:server
npm run test:server
npm run test:services
npm run test:e2e -- assistant-hud.spec.ts assistant-companion.spec.ts
npm run audit:assistant
```

---

## 17. Observabilidade e métricas

### 17.1 Eventos estruturados

| Evento | Campos | Onde |
| --- | --- | --- |
| `assistant.rate_limited` | route, key_type (user/companion/ip), retry_after_ms | `expressRateLimitWithKey` |
| `assistant.stream_rejected` | reason (rate/concurrency), key_type | rate limit e portão de streams |
| `assistant.intent_detected` | name, confidence, matchedBy | `intentDetector`/executor |
| `assistant.intent_handled` | name, durationMs, ok | executor |
| `assistant.intent_skipped` | name, reason (maestro/air_gapped/no_handler) | executor |
| `assistant.desktop_unavailable` | reason (direct_action/approval_pending/outbox_pending), action | HUD/outbox |
| `assistant.companion_revoked` | deviceId (nunca token) | rota |
| `assistant.live_fallback` | reason, transport | HUD/liveTransport |
| `assistant.tool_unavailable` | provider, reason | `assistantLlm` |

### 17.2 Métricas

- `assistant_command_total{status}`
- `assistant_command_duration_ms` (p50/p95)
- `assistant_rate_limited_total{route}`
- `assistant_stream_active`
- `assistant_intent_total{name,status}`
- `assistant_pin_failures_total`
- `assistant_tool_calls_total{provider,tool,status}`

### 17.3 Dashboards

1. **Saúde do assistente:** comandos/min, p95, 429, streams ativos.
2. **Intenções:** top 10, falhas, órfãs.
3. **Companion:** pareados, revogados, falhas de auth.
4. **Voz:** Live vs. fallback, barge-ins, erros.

---

## 18. Segurança e privacidade — checklist

- [x] Nenhum token (device, PIN, API key) em logs, métricas ou URLs — eventos logam só `key_type`; `/assistant/metrics` não guarda identidade.
- [x] Rate limit por usuário/dispositivo, não apenas IP — chave `user:`/`companion:`/`ip:` em `assistantRateLimit.ts`.
- [x] Hash de token para chave de bucket — `hashCompanionToken` (SHA-256, 16 hex).
- [x] PIN nunca sai do servidor; verificação com tempo constante — `scrypt` + `crypto.timingSafeEqual`.
- [x] Air-gapped bloqueia rede antes de qualquer fetch — `NETWORK_FREE_INTENTS` + teste em `assistantAirGapped.test.ts`.
- [x] Ações sensíveis sempre com confirmação — `SENSITIVE_LOCAL_INTENTS` e fila `pending_actions`.
- [x] Kill switch/autonomia/update_tools fora de todos os provedores — `MODEL_EXCLUDED_CAPABILITIES` (Gemini e externos).
- [x] Webhook HMAC inalterado — `verifyWhatsAppSignature` com `timingSafeEqual`, sem mudança neste plano.
- [x] Revogação de companion invalida imediatamente — teste de revogação em `assistantRouteLimits.test.ts`.
- [x] Limite de payload mantido (2 MB/8 MB) — `bodyLimits.ts` inalterado.
- [x] Testes de regressão para CSRF/origin guard — `server/security/csrfOriginGuard.test.ts`.
- [x] Schemas Zod estritos; sem `passthrough` — `routeSchemas.ts`.
- [x] Revisão de dependências novas (idealmente zero) — nenhuma dependência de runtime adicionada.

---

## 19. Migrações e compatibilidade

### 19.1 Banco

| Mudança | Script | Reversível |
| --- | --- | --- |
| `assistant_companion_devices.last_used_at` | `ALTER TABLE ... ADD COLUMN` idempotente | sim (coluna ignorada) |
| `assistant_companion_devices.expires_at` | `ALTER TABLE ... ADD COLUMN` idempotente | sim (token antigo fica sem TTL) |
| índice `device_id` | `CREATE UNIQUE INDEX IF NOT EXISTS` | sim |
| nenhuma tabela nova | — | — |

### 19.2 API

| Mudança | Compatibilidade |
| --- | --- |
| `rows.max(50)` no comando | quebra clientes que enviavam > 50; documentar |
| PIN set 4–12 | novos PINs; verificação aceita legado |
| `truncated` no dashboard | aditivo |
| novas rotas de devices | aditivo |
| 429 | novo comportamento; documentar |

### 19.3 Frontend

- HUD passa a usar constantes; sem migração de dados.
- Flag de Live em `localStorage`; default `auto`.

---

## 20. Rollout e rollback

### 20.1 Estratégia

1. **Dark launch:** código atrás de env/flag, sem mudar default.
2. **Canário:** habilitar para 1 usuário/admin e monitorar 24 h.
3. **Ramp:** 10% → 50% → 100% (quando aplicável).
4. **Kill switch:** flags por env permitem desligar F3/F6-B sem deploy.

### 20.2 Flags

| Flag | Default | Efeito |
| --- | --- | --- |
| `ASSISTANT_CMD_LIMIT_PER_MIN` | 20 | limite de comandos |
| `ASSISTANT_STREAM_LIMIT_PER_MIN` | 10 | limite de streams |
| `ASSISTANT_MAX_CONCURRENT_STREAMS` | 2 | streams simultâneos |
| `calmon_live_voice_enabled` (client) | `auto` | Live/fallback |
| `ASSISTANT_EXTERNAL_TOOLS` | `0` | F6-B |

### 20.3 Rollback por épico

| Épico | Rollback |
| --- | --- |
| F2 | remover middleware ou elevar limites por env |
| F8 | reverter schemas; manter `truncated` |
| F1 | reverter catálogo/detector; manter teste com `KNOWN_GAPS` |
| F5 | reverter mensagens; outbox mantém assinatura antiga |
| F7 | reverter middleware; coluna aditiva fica |
| F4 | voltar à lista única |
| F3 | flag `off` |
| F6 | flag `ASSISTANT_EXTERNAL_TOOLS=0` |

---

## 21. Riscos e mitigações

| ID | Risco | Prob. | Impacto | Mitigação |
| --- | --- | --- | --- | --- |
| R1 | Rate limit atrapalha uso legítimo | média | médio | defaults generosos + env + métrica |
| R2 | PIN legado invalidado | média | alto | schema de verify separado |
| R3 | “Boa noite” classificado errado | alta | baixo | testes de ambiguidade |
| R4 | Regra de saudação sequestra pedido | média | médio | `excludes` + ordem |
| R5 | Live piora UX em navegador ruim | média | alto | flag + fallback + canário |
| R6 | Barge-in falso positivo | média | médio | threshold + testes |
| R7 | Migração SQLite falha | baixa | alto | idempotência + backup |
| R8 | Tool loop aumenta custo/latência | média | alto | timeout total + flag + limite de rodadas |
| R9 | Conflito de merge no HUD | alta | baixo | sequenciar F5 → F3 |
| R10 | Teste de contrato importa dependências pesadas | média | baixo | testar mapa exportado |

---

## 22. Definition of Ready / Done

### 22.1 Ready (por épico)

- [ ] Evidência reproduzível anexada.
- [ ] Decisão de design registrada (ADR ou seção deste plano).
- [ ] Arquivos afetados identificados.
- [ ] Casos de teste escritos (mesmo que falhem).
- [ ] Rollback definido.

### 22.2 Done (por PR)

- [ ] Código + testes.
- [ ] `typecheck` e `typecheck:server` verdes.
- [ ] Testes da área verdes.
- [ ] Sem regressão de fallback.
- [ ] Logs/métricas adicionados quando aplicável.
- [ ] Documentação atualizada (auditoria/plano/README/guia).
- [ ] Revisão de segurança quando toca auth/token/PIN.
- [ ] Critérios Gherkin atendidos.

---

## 23. Decisões abertas

| # | Decisão | Opções | Recomendação | Dono |
| --- | --- | --- | --- | --- |
| D1 | Limite de comandos/min | 10 / 20 / 30 | 20 | Produto + Eng |
| D2 | Limite de streams/min | 5 / 10 / 20 | 10 | Eng |
| D3 | Rows canônicos | 50 / 100 / 500 | 50 (dashboard) | Produto |
| D4 | PIN | 4–12 / 6–12 / 4–32 | 4–12 no set; verify legado | Segurança |
| D5 | MCP no catálogo | expor / tool-only | expor | Produto |
| D6 | Live default | auto / on / off | auto | Produto |
| D7 | F6-B | fazer / adiar | adiar até demanda | Produto + Eng |
| D8 | `toggle_privacy_mode` por voz | bloquear / confirmar | bloquear (UI only) | Segurança |

> D3, D4 e D8 precisam ser resolvidas antes dos PRs 01 e 08.

---

## 24. Anexos

### 24.1 Mapa de arquivos por épico

| Épico | Criar | Alterar |
| --- | --- | --- |
| F2 | `server/routes/assistantRateLimit.test.ts` | `rateLimiter.ts`, `assistantRouter.ts` |
| F8 | `src/shared/assistant/limits.ts`, `routeSchemas.test.ts`, `assistantDashboard.test.ts` | `routeSchemas.ts`, `assistantRouter.ts`, `AssistantHudView.tsx` |
| F1 | `assistantIntentContract.test.ts`, `scripts/audit-assistant-intents.mjs` | JSONs, `intentDetector.ts`, `meta.ts`, `index.ts`, `package.json` |
| F5 | `desktopBridge.ts` | `AssistantHudView.tsx`, `automationOutbox.ts`, testes |
| F7 | `sqliteCompanionTokenStore.ts`, testes | `companionPairingEngine.ts`, `assistantRouter.ts` |
| F4 | `airGapped.test.ts` | `assistantIntents/index.ts`, `meta.ts` |
| F3 | `liveCapability.ts`, `hudLiveVoice.test.tsx` | `AssistantHudView.tsx`, `useLiveAssistantSession.ts` |
| F6 | `providerCapabilities.ts`, `PROVEDORES_E_TOOLS.md` | `assistantLlm.ts`, `assistantTools.ts`, `providerEngine.ts`, `hybridAiEngine.ts` |

### 24.2 Variáveis de ambiente

| Variável | Default | Escopo |
| --- | --- | --- |
| `ASSISTANT_CMD_LIMIT_PER_MIN` | 20 | F2 |
| `ASSISTANT_STREAM_LIMIT_PER_MIN` | 10 | F2 |
| `ASSISTANT_MAX_CONCURRENT_STREAMS` | 2 | F2 |
| `ASSISTANT_EXTERNAL_TOOLS` | 0 | F6-B |
| `COMPANION_TOKEN_TTL_DAYS` | 90 | F7 (TTL do token) |
| `HOME_ASSISTANT_URL` | — | já existente |
| `HOME_ASSISTANT_TOKEN` | — | já existente |
| `TELEGRAM_BOT_TOKEN` | — | já existente |
| `GOOGLE_ACCESS_TOKEN` | — | já existente |

### 24.3 Backlog derivado (fora dos 8)

- **C1:** métricas por intenção/conector (parte já coberta em §17).
- **C2:** hit/miss do cache semântico e consolidação de memória.
- **C3:** painel de diagnóstico de conectores no HUD.
- Testes de handler por domínio (finanças, saúde, estudos, mercado, locais).
- Geração automática do help a partir do catálogo.

### 24.4 Copy PT-BR sugerida

| Contexto | Texto |
| --- | --- |
| 429 comando | “Muitos comandos em pouco tempo. Aguarde alguns segundos e tente de novo.” |
| 429 stream | “Muitas conversas simultâneas. Feche uma delas para continuar.” |
| Sem Electron | “Esta ação precisa do app desktop. Abra o Calmon Studio no PC para executar.” |
| Aprovação sem Electron | “Ação aprovada. Ela será executada quando o app desktop estiver aberto.” |
| Air-gapped | “O modo Air-Gapped está ativo. Esta ação precisa de internet e foi bloqueada.” |
| Ação sensível | “Isso executa um comando local. Diga ‘confirmo a execução’ para prosseguir.” |
| Privacidade por voz | “Para mudar o modo de privacidade, use o painel de governança.” |
| PIN inválido | “Use de 4 a 12 dígitos numéricos.” |
| Dashboard truncado | “Mostrando as primeiras 50 linhas do arquivo.” |
| Live indisponível | “Voz Live indisponível neste navegador. Usando o modo padrão.” |

### 24.5 Checklist de revisão de PR

- [ ] O PR tem um único épico.
- [ ] Testes cobrem o caminho feliz e o fallback.
- [ ] Nenhum segredo em log.
- [ ] Mensagens em PT-BR.
- [ ] `npm run audit:assistant` sem divergências (quando F1).
- [ ] Documentação atualizada.
- [ ] Rollback descrito no PR.

### 24.6 Glossário

| Termo | Significado |
| --- | --- |
| HUD | Interface do Modo Assistente. |
| Maestro | Roteador de domínio/agente do assistente. |
| Intent | Intenção detectada no texto do usuário. |
| Handler | Executor real de uma intenção. |
| Air-gapped | Modo sem chamadas externas. |
| Companion | App mobile pareado ao desktop. |
| Live | Transporte de voz por WebSocket com VAD/barge-in. |
| Outbox | Fila de ações de dispositivo para o cliente executar. |
| Control Plane | Camada de comandos/capacidades do Studio. |

---

## 25. Conclusão

O plano ataca os oito achados em ordem de risco, com mudanças pequenas e verificáveis. Os dois primeiros PRs (F8 + F2) são de baixo risco e já eliminam custo/abuso e inconsistências de contrato. F1 cria a barreira que impede a divergência de voltar. F5, F7 e F4 corrigem a “verdade” do produto e a política de segurança. F3 e F6 são as frentes maiores e ficam protegidas por flags, fallback e decisão go/no-go.

**Próximo passo recomendado:** resolver as decisões abertas D3, D4 e D8 e executar os PRs 01 e 02.

---

## 26. Status de execução

> **Atualizado em:** 11/12/2026

### 26.1 Decisões abertas resolvidas

| # | Decisão | Valor aplicado |
| --- | --- | --- |
| D3 | Rows canônicos | 50 no comando e no dashboard; upload aceita 500 e trunca com aviso |
| D4 | PIN | 4–12 dígitos no cadastro (só dígitos); verificação aceita legado de até 32 |
| D8 | `toggle_privacy_mode` por voz | desligar o air-gapped por voz é recusado; só pela UI de governança |
| D1/D2 | Limites | 20 comandos/min, 10 streams/min, 2 streams simultâneos |

### 26.2 Épicos concluídos

| PR | Achado | Estado | Evidência |
| --- | --- | --- | --- |
| 00 | pré-requisito | feito | `*.test.tsx` do assistente incluídos em `test`, `test:unit` e `test:services` |
| 01 | F8 | feito | `src/shared/assistant/limits.ts`, schemas, rota do dashboard e HUD |
| 02 | F2 | feito | `server/security/assistantRateLimit.ts`, middleware nas duas rotas, streams simultâneos |
| 03 | F1 | feito | `server/routes/assistantIntentContract.test.ts` |
| 04 | F1 | feito | 6 intenções MCP/Studio no catálogo; “boa noite” isolado = farewell |
| 05 | F1 | feito | `scripts/audit-assistant-intents.mjs` + `npm run audit:assistant` |
| 06 | F5 | feito | aviso “Somente desktop”, aprovação adiada e `desktopUnavailable` na outbox |
| 07 | F7 | feito | store SQLite de tokens, coluna `last_used_at`, rotas de lista e revogação |
| 08 | F4 | feito | `NETWORK_FREE_INTENTS` × `SENSITIVE_LOCAL_INTENTS`; memória apagada só com confirmação |

### 26.3 Números do contrato (após F1)

Catálogo **96** · detector **94** regras · handlers **96** (`fallback` e `unknown` são internos e não têm regra de detecção).
`npm run audit:assistant` passa sem divergências.

### 26.4 Onda 2 e 3-A (esta execução)

| PR | Achado | Estado | Evidência |
| --- | --- | --- | --- |
| 09 | F3 | feito | `liveCapability.ts` + teste; HUD tenta Live antes do Web Speech e cai no caminho atual em qualquer falha |
| 10 | F3 | feito | captura/transcrição Live no HUD, indicador “Voz: Live/Navegador” e barge-in: `bargeInController.ts` liga o `BargeInMonitor` só durante a fala, cala o TTS, avisa o Live e reabre o microfone; coberto por `bargeInController.test.ts` |
| 11 | F6-A | feito | `providerCapabilities.ts` + `toolsEnabled`/`toolsUnavailableReason` no resultado do LLM; `docs/referencia/PROVEDORES_E_TOOLS.md` |
| 12 | F6-B | feito (atrás da flag `ASSISTANT_EXTERNAL_TOOLS`) | `providerEngine.ts` + `server/providers/externalToolLoop.test.ts` |
| 13 | §17 | feito | eventos `assistant.rate_limited`, `assistant.stream_rejected` (rate e concorrência) e `assistant.desktop_unavailable`; métricas em `assistantMetrics.ts` e `GET /assistant/metrics` |
| 14 | F6-B + pendências | feito | tool loop em OpenAI-compatible/Anthropic, aviso de tools no HUD, seletor de voz Live, `last_used_at` no verify |

Revisão de 11/12: portão de streams virou função simples (só `res.close`), chave do limite lê `calmonSession`, dashboard marca truncamento também em `.xlsx`, troca de par não grava duas vezes no SQLite, `trigger()` de teste saiu do controlador de barge-in e saudação só intercepta texto curto.

### 26.5 Pendências e fechamento

- ~~**F3 — áudio de saída em streaming**~~ — **fora do escopo** por §12.3.7: o `live.reply` traz texto e o TTS continua HTTP.
- ~~Testes de rota de F2/F7/F8~~ — feitos em `server/routes/assistantRouteLimits.test.ts` (21ª chamada, 3º stream, dashboard truncado, lista/revogação de devices).
- ~~`greeting`/`farewell` no executor~~ — feitos em `server/routes/assistantIntentMeta.test.ts`; o executor agora intercepta saudação/despedida (também em air-gapped).
- ~~`control_media` com `electronAction`~~ — coberto no mesmo arquivo.
- ~~Fluxo Live do HUD~~ — lógica em `liveVoiceFlow.ts` (teste unitário) e verificação no navegador em `tests/e2e/assistant-voice.spec.ts` (indicador “Voz: Live”, barge-in e fallback Web Speech, com microfone falso).
- **Bug corrigido pelo E2E:** o CSP de produção bloqueava o AudioWorklet por `blob:`, então a voz Live nunca iniciava no build de produção. O worklet passou a ser servido de `public/pcm-capture-worklet.js`, com blob como reserva.
- ~~**F6-B** — loop de function calling em `openai-compatible`/`anthropic`~~ — feito atrás da flag `ASSISTANT_EXTERNAL_TOOLS` (default `0`), com testes em `server/providers/externalToolLoop.test.ts`.
- ~~Aviso no HUD quando o provedor não executa tools~~ — `llm.toolsUnavailable` na resposta e aviso no HUD.
- ~~Seletor da flag `calmon_live_voice_enabled`~~ — em Ajustes → Voz (`UnifiedVoiceCatalogPanel`).
- ~~`last_used_at` no uso do token~~ — `CompanionTokenStore.touch` chamado no verify.
- ~~Métricas de §17.2~~ — `server/security/assistantMetrics.ts` e `GET /assistant/metrics` (admin).
- Revisão cruzada de segurança nos PRs 02, 07 e 08 (ver §15.2).
- Teste E2E no Electron (o do navegador passou).
- `assistant-hud.spec.ts` passou a expandir o HUD antes de checar a telemetria (o HUD abre em modo foco por padrão).
- ~~Documentação e bordas~~ — README com a seção do Modo Assistente, cabeçalho e §18 atualizados, `/assistant/metrics` e devices no OpenAPI (32 rotas), testes de rows 0/1/50/501, timeout no loop de tools e microfone negado no Live.
- ~~Companion sem expiração~~ — TTL de 90 dias (`COMPANION_TOKEN_TTL_DAYS`), coluna `expires_at` e remoção no verify.
- ~~E2E no Electron~~ — `tests/e2e-electron/assistant-desktop.spec.ts` com `npm run test:e2e:desktop`.
- ~~Revisão cruzada de segurança~~ — feita em §15.2.1, com 7 correções aplicadas.

### 26.6 Validação final (12/12/2026)

| Verificação | Resultado |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| Testes direcionados do assistente | 101/101 |
| `npm run audit:assistant` | sem divergências (catálogo 96 · detector 94 · handlers 96) |
| `npm run contract:node:check` | 32 rotas, 23 schemas |
| Playwright navegador (`assistant-hud`, `assistant-voice`) | 5/5 |
| Playwright Electron (`assistant-desktop`) | 1/1 |

Fechamentos desta rodada: `COMPANION_TOKEN_TTL_DAYS` documentado no `.env.example`, rotas `GET /assistant/mobile/devices` e `POST /assistant/mobile/devices/revoke` incluídas no OpenAPI, e índice da documentação atualizado com o plano e a matriz de provedores.
