# ADR-010 — Consolidação do pareamento e do companion

**Status:** Proposto · 2026-12-15
**Grupo:** Pareamento/companion ([`MAPA_ROTAS_DECISAO.md`](./MAPA_ROTAS_DECISAO.md), §"Sobreposições funcionais")
**Regra desta decisão:** nenhuma rota é removida antes de fachada publicada + confirmação do dono do contrato mobile/companion.

---

## 1. Contexto e evidência

O grupo tem **três stacks de pareamento** convivendo, com duas listas de dispositivos diferentes e três formatos de credencial.

| Stack | Rotas (arquivo:linha) | Estado / persistência | Chamador |
|---|---|---|---|
| **A. Token efêmero** | `POST /mobile/pair` (`server/routes/authRouter.ts:456`) | Gera `jrv_dev_<hex>` e devolve `pairing_payload`; **não grava em store, sem dono, sem TTL** (handler 456-472) | `src/features/settings/sections/MobileSection.tsx:49`, `src/features/auth/AuthGate.tsx:471` |
| **B. Engine persistente** | `POST /assistant/mobile/pair/ticket`, `POST /assistant/mobile/pair/exchange`, `GET /assistant/mobile/devices`, `POST /assistant/mobile/devices/revoke` (`server/routes/assistantRouter.ts:742,757,780,784`) | `companionPairingEngine` + `sqliteCompanionTokenStore`: tabela `assistant_companion_devices`, token em hash SHA-256, TTL, `owner_user_id` (`server/mobile/sqliteCompanionTokenStore.ts:16-40`; import em `assistantRouter.ts:33`) | `src/features/mobile/MobileCompanionShell.tsx:113`, `src/features/assistant/hud/AssistantHudView.tsx:2908` |
| **C. Sessão em `serverState`** | `GET /companion/state`, `POST /companion/pair`, `POST /companion/heartbeat`, `GET /companion/script` (`server/routes/voiceCompanionRouter.ts:436,440,446,585`) | `serverState.currentPairingCode`, `serverState.pairingExpiresAt`, `serverState.pairedDevicesList`, `serverState.companionDevices` | `src/services/api/companionPhase6.ts:176,181,216`, `src/services/voice/voiceCompanion.ts:207` |
| **C2. QR Android** | `GET /devices`, `POST /devices/pair/init`, `POST /devices/pair/confirm`, `DELETE /devices/:id` (`voiceCompanionRouter.ts:602,612,625,664`) | `serverState.activePairingSession` + `serverState.pairedDevicesList`; grava via `deps.store.savePairedDevice` / `revokePairedDevice` (625-669) | `src/services/api/androidApp.ts:31,45` |

**Achados relevantes:**

- Existem **duas listas de dispositivos**: `serverState.pairedDevicesList` (stacks C/C2) e `assistant_companion_devices` (stack B). `/companion/heartbeat` valida contra a primeira (`voiceCompanionRouter.ts:454-456`); o exchange grava na segunda (`assistantRouter.ts:775`).
- `/mobile/pair` (A) emite um token que nenhum verificador do repositório consome. **Requer verificação** se o app mobile externo ainda o utiliza.
- `/companion/pair` (C) usa código de 30 minutos em `serverState` (440-443), não persistido; restart invalida o código e a sessão.
- `/companion/commands` e `/companion/commands/:id/decide` (502,550) são domínio de comandos remotos, **não de pareamento**; ficam fora desta consolidação.

## 2. Opções

| Opção | Descrição | Prós | Contras |
|---|---|---|---|
| **A. Manter APIs paralelas como aliases** | As três stacks continuam independentes | Zero risco imediato | Duas listas de dispositivos, restart invalida pareamento, token sem dono/TTL |
| **B. Unificar tudo no engine persistente** | `companionPairingEngine`/SQLite é o único emissor e verificador; rotas antigas removidas | Um dono, token hasheado, TTL, auditoria | Quebra o contrato do app Android e do bridge companion se remover direto |
| **C. Fachada de compatibilidade** | Engine persistente é a fonte; rotas antigas delegam com o mesmo payload | Unifica a propriedade dos dados sem quebrar clientes | Camada temporária; exige mapear `device_id` entre listas |

## 3. Decisão proposta

**Adotar a Opção C, com `companionPairingEngine` + `assistant_companion_devices` como fonte canônica.**

Justificativa pela propriedade dos dados e uso real:

- É a única stack com **persistência em SQLite**, token armazenado como hash (`sqliteCompanionTokenStore.ts:42-79`), TTL, `owner_user_id` e auditoria de emissão/exchange (`assistantRouter.ts:747,768`).
- Sobrevive a restart; as stacks A e C perdem estado.
- É o que o MAPA recomenda ("unificar no `companionPairingEngine` persistente").
- `/companion/commands*` e `/companion/script` continuam canônicos no domínio deles (comando remoto e geração de script), apenas passam a autenticar com o token do engine.

## 4. Plano de migração seguro

1. **Fase 0 — inventário de identidade:** mapear `PairedDeviceRecord` (`serverState.pairedDevicesList`) ↔ `CompanionDeviceRecord` (`assistant_companion_devices`) por `device_id`/nome; script somente leitura sobre o SQLite. Requer verificação de duplicatas.
2. **Fase 1 — uma lista:** `GET /devices` e `GET /assistant/mobile/devices` passam a ler do mesmo serviço (engine), mantendo o formato de resposta de cada cliente.
3. **Fase 2 — fachadas:**
   - `/mobile/pair` delega à emissão de ticket do engine (mantendo `pairing_payload` enquanto o app exigir).
   - `/devices/pair/init|confirm` delegam ao ticket/exchange do engine, preservando `pairing_code`, `expires_at` e `server_url`.
   - `/companion/heartbeat` aceita o token do engine (além do código temporário) e atualiza `last_used_at`.
   - `/companion/pair` emite ticket do engine em vez de código em `serverState`.
4. **Fase 3 — depreciação:** após uma release sem uso das rotas de fachada, marcar como `Deprecated` no OpenAPI.
5. **Testes de contrato obrigatórios:**
   - ticket → exchange → device aparece em `/assistant/mobile/devices` **e** `/devices`; revoke remove das duas;
   - token inválido/expirado → 401; token reutilizado → rejeitado (já coberto em `companionPairingEngine.test.ts`);
   - restart do servidor preserva o dispositivo pareado;
   - `/companion/heartbeat` com token do engine autentica sem código;
   - nenhum token em claro persistido ou devolvido em listagens.

## 5. Confirmação externa necessária antes de remover

- **App Android/mobile:** consome `/mobile/pair` e `/devices/pair/init|confirm` (`androidApp.ts:31,45`, `MobileSection.tsx:49`, `AuthGate.tsx:471`). O dono do contrato mobile precisa confirmar payload (`pairing_payload`, `pairing_code`, QR) antes de qualquer remoção.
- **Bridge/Companion desktop:** usa `/companion/heartbeat` com `pairing_code`/`device_token` e `/companion/script` (`voiceCompanion.ts:207`, `companionPhase6.ts:216`). Confirmar o formato do script gerado.
- **Companion PWA:** `MobileCompanionShell.tsx:113` usa o exchange; confirmar compatibilidade do token persistente.
- Nenhum webhook ou callback OAuth foi encontrado neste grupo.

## 6. Consequências e riscos

**Positivas:** uma única lista de dispositivos; pareamento sobrevive a restart; token com hash, TTL e dono; auditoria centralizada; uma superfície para portar a Axum.

**Negativas e riscos:**
- Duas listas podem ter registros órfãos/duplicados. Mitigação: inventário read-only e reconciliação idempotente antes de trocar a leitura.
- O app Android pode depender do token `jrv_dev_` não persistido. Mitigação: fachada mantém o formato; remoção só após confirmação.
- `/companion/heartbeat` é hoje o caminho de telemetria do desktop; trocar a verificação pode desconectar companions. Mitigação: aceitar os dois formatos durante a transição.
- `serverState.activePairingSession` expira; clientes que dependem do QR contínuo precisam do novo ticket. Mitigação: mesma resposta, expiração equivalente.

## 7. Alternativas rejeitadas nesta proposta

| Alternativa | Motivo |
|---|---|
| Manter as três stacks (A) | Duas listas e perda de pareamento no restart; o MAPA já classifica como sobreposição. |
| Remover `/mobile/pair` e `/devices/pair/*` agora (B) | Contrato mobile externo não confirmado. |
| Escolher `serverState` como fonte | Não persiste; restart invalida; sem hash de token. |

## 8. Referências

- [`MAPA_ROTAS_DECISAO.md`](./MAPA_ROTAS_DECISAO.md) — grupo Pareamento e candidatos `/companion/script`, `/assistant/mobile/devices(+revoke)`.
- [`ADR-008-PROTOCOLO-SQLITE.md`](./ADR-008-PROTOCOLO-SQLITE.md) — persistência SQLite e ownership.
- Código: `server/routes/authRouter.ts`, `assistantRouter.ts`, `voiceCompanionRouter.ts`, `server/mobile/companionPairingEngine.ts`, `sqliteCompanionTokenStore.ts`, `src/services/api/companionPhase6.ts`, `androidApp.ts`.
