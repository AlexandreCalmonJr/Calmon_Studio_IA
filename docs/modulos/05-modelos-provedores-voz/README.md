# 5 · Modelos, Provedores & Voz

**Camada:** L1 (Runtime de IA) · **Status:** rascunho acordado · **Depende de:** 1 Núcleo · **É usado por:** 2, 3, 4a, 4b, 6, 7.
**Atualizado:** 2026-12-25

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Saber quais modelos existem, se estão saudáveis, como rotear, e executar voz (TTS/STT) com o provedor certo. |
| **Fronteira** | Não guarda memória nem histórico, não orquestra agentes e não decide UX. Expõe capacidade e saúde. |
| **API pública** | `modelsRouter` (`/models/*`, settings de provedor); `providerEngine` (cofre, anti-SSRF, ping); `hybridAiEngine`; `modelRouting`; `providerCapabilities`; `voiceCompanionRouter` + `server/voice/`; no Rust `models.rs`, `voice.rs` e `calmon-services/src/provider`. |
| **Dados** | `provider_vault_keys` (a cripto é do Núcleo; a regra de provedor é daqui). Detalhe em [`dados.md`](./dados.md). |
| **Eventos** | Publica `provider.health.changed`, `model.catalog.updated`, `voice.engine.status`. Consome `vault.key.updated`. |
| **Dependências** | 1 Núcleo. |
| **Pronto** | Paridade de cripto do cofre (`contract:vault-crypto`); catálogo, health e roteamento cobertos. O último relatório marcou models 21/26 e voice 17/22; confirmar a cauda pelos contratos antes de declarar paridade. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras (RN-MOD-*) | rascunho |
| [`node.md`](./node.md) | Express: models, providers, voice | rascunho |
| [`rust.md`](./rust.md) | `models.rs`, `voice.rs`, provider runtime | rascunho |
| [`dados.md`](./dados.md) | `provider_vault_keys` | rascunho |
| [`frontend.md`](./frontend.md) | features models/hardware, serviços de saúde | rascunho |
| [`contratos.md`](./contratos.md) | `contract:*` de models e voice | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

## Decisões

- **5 calcula embedding; 3 persiste.** O Cérebro nunca cria cliente de modelo próprio.
- Gemini é gerenciado no servidor (`GEMINI_API_KEY`); os demais provedores são BYOK no cofre.
- Voz: motores TTS/STT aqui; pareamento/push do companion no 8; HUD no 2.
- O shell do produto é desktop; endpoints de voz/companion que atendem o app mobile separado continuam no backend.

## Aberto

- `voiceCompanionRouter` mistura motor de voz (5) e dispositivo/pareamento (8); o corte ainda não foi feito.
- Hardware advisor está na UI de modelos (5), mas `hardwareDetector` é estado do servidor (Núcleo? 5?). Proposta: detecção no 5, persistência no 1.
