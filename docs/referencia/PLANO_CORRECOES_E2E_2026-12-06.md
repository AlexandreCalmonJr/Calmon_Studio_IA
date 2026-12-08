# Plano de correção — Achados E2E de 06/12/2026

> **Status:** em execução — M0, M1 e núcleo de M2 (F4/F5) concluídos em 06/12/2026
> **Versão analisada:** `3.2.0`
> **Origem:** sessão de testes E2E em `http://127.0.0.1:3000` (Assistant + Studio, chave NVIDIA no cofre/`.env`, SQLite WAL)
> **Objetivo:** eliminar os bloqueadores de confiabilidade (resposta errada, fallback de provedor, estúdios quebrados) e fechar as inconsistências de UX antes de novas features.
> **Regra de ouro:** nenhuma correção sem teste que reproduza o defeito antes.

---

## 0. Sumário executivo

Os testes mostraram que a base é sólida (230 testes de servidor verdes, `tsc` limpo, Live por WebSocket funcional, planilha por template OK), mas três caminhos centrais não são confiáveis hoje:

1. **O cache semântico pode devolver a resposta de outra pergunta** — é o achado mais grave, porque contamina o assistente de comandos.
2. **O modo "Automático" do Chat ignora o provedor configurado** e falha com `GEMINI_API_KEY não configurada`, mesmo com NVIDIA ativa.
3. **Os estúdios de conteúdo (planilha com IA, imagem e vídeo) não têm caminho feliz garantido** — timeout, HTTP 400 genérico e modelos de texto listados como modelos de imagem.

A proposta é atacar em três marcos:

| Marco | Conteúdo | Duração estimada |
| :--- | :--- | :--- |
| **M0 — Confiabilidade** | F0 (cache) + F1 (provedores/fallback) + F2 (catálogo/defaults) | 3–4 dias |
| **M1 — Estúdios** | F3 (planilha IA, imagem, vídeo) | 2–3 dias |
| **M2 — Produto** | F4 (roteamento/CoT/erros) + F5 (UI/tema) + F6 (guardrails) | 5–6 dias |

Total: **~10–13 dias de desenvolvimento** para 1 pessoa; F3, F4 e F5 podem rodar em paralelo depois de M0.

---

## 0.1 Status de execução (06/12/2026)

| Frente | Situação | Evidência |
| :--- | :--- | :--- |
| **F0 cache semântico** | ✅ Concluído | Perguntas com prefixo comum deixam de colidir; cache exato/paráfrase real mantidos. Testes em `offlineBrainEngine.test.ts`. |
| **F1 provedor/fallback** | ✅ Concluído (núcleo) | Chat "Automático" responde via NVIDIA sem `GEMINI_API_KEY`; chave só em `.env` passa a ser usada. Testes em `providerVaultHelpers.test.ts` e `modelRouting.test.ts`. Falta exibir provedor/modelo na bolha (F1.5). |
| **F2 catálogo/defaults** | ✅ Concluído | Default NVIDIA é `nvidia/nemotron-3.5-lightning-30b-a3b`; `/models` expõe `capabilities`; save faz smoke test curto do `default_model` e recusa apenas modelos explicitamente indisponíveis; EOL conhecidos são ocultados. Testes em `modelCapabilities.test.ts` e `providerEngine.test.ts`. |
| **F3 estúdio criativo** | ✅ Concluído (núcleo) | Planilha com IA cai para modelo pronto em 12 s; imagem/vídeo validam capacidade e retornam 422 acionável; CTA "Configurar chave" quando não há provedor. Testes em `spreadsheetServer.test.ts` e `mediaRouter.test.ts`. |
| **F4 roteamento/CoT** | ✅ Concluído | Fallback de agente agora escolhe o Maestro (`calmon_master`/`jarvis_master`) em vez de `agentsList[0]`; classificador não confunde "pesquise"/"arquitetura" com UI; CoT já era opt-in; erros técnicos não vão para a bolha. Golden set com 42 frases em `maestroEngine.test.ts` e teste de fallback em `agentFallback.test.ts`. Chat real responde com `agent: jarvis_master`. |
| **F5 UI/tema** | ✅ Concluído (visual pendente em mobile) | HUD ganhou **Modo Foco** (padrão) com botão **Mais/Menos** e preferência por conta; no tema claro, topbar, painéis, dock e onboarding usam tokens; contador de aprovações quebra linha; perfis duplicados no login deduplicados. Falta apenas revisar o app shell em 390 px (sidebar aberta espreme o HUD). |
| **F6 guardrails** | 🟡 Parcial | `.jarvis-brain/` (WAL/SHM) agora ignorado. Faltam specs E2E/CI. |

Verificação real em `http://127.0.0.1:3000` após as correções:

- `POST /api/v1/chat` (Automático) → 200, `provider: nvidia`, resposta correta sobre B-tree.
- Cache semântico: WAL e capital respondem ao conteúdo certo (sem colisão).
- `POST /api/v1/spreadsheets/generate` com `useAi: true` → 200 com `.xlsx` de fallback (`iris-template-xlsx`).
- `POST /api/v1/media/images` com modelo de texto → 422 `model_not_image_capable` em 8 ms.
- `POST /api/v1/media/images` sem provedor de imagem → 422 `image_provider_missing`.
- `POST /api/v1/media/videos` sem provedor → 422 `video_provider_missing`.
- `PUT /api/v1/settings/provider-keys/nvidia` valida o modelo default: EOL → 422 `model_not_supported`; timeout/instabilidade → salva com aviso.
- `npm run test:server` → **253/253** verdes; `npm run typecheck` limpo.

---

## 1. Baseline e evidências

| Item | Estado |
| :--- | :--- |
| `npm run test:server` | 230/230 verdes (~17,5 s) |
| `npm run typecheck` | limpo |
| Live mode (WS autenticado) | `live.start → live.thinking → live.reply` OK |
| Planilha por template | `.xlsx` real, `modelUsed: iris-template-xlsx` |
| Chat com modelo explícito | `nvidia/nemotron-3.5-lightning-30b-a3b`, ~5,6 s, 31,4 tok/s |
| Chat "Automático" | falha com `GEMINI_API_KEY não configurada` |
| Cache semântico | resposta errada reproduzida por API |
| Imagem | HTTP 400 genérico / 404 com modelo NVIDIA |
| Planilha com IA | timeout de 30 s no provedor; cliente aborta em 15 s |
| Lighthouse `/overview` | a11y 1.0, best-practices 1.0, SEO 0.8 |

### Evidências principais

- Cache: `"Em uma frase, o que é fotossíntese?"` retornou a resposta do **teorema de Bayes** com `offlineCacheHit: true`.
- Cache: `"Em uma frase, o que é o padrão WAL do SQLite?"` retornou **"A capital do Brasil é Brasília."**
- Causa: similaridade de trigramas `0.435 ≥ 0.42` por causa do prefixo compartilhado `"em uma frase, o que e "`.
- Chat: checkpoint `modelo alvo gemini-4-hydrogen` → `Inferência interrompida` → erro cru na bolha.
- Imagem: `POST /api/v1/media/images` → `{"error":"Falha ao gerar imagem.","code":"api_error"}`.
- Planilha IA: log do servidor `Tempo limite de conexão/primeiro token excedido ao contatar NVIDIA`; UI mostra apenas `timeout`.

---

## 2. Princípios de execução

1. **Teste primeiro:** cada item começa com um teste vermelho que reproduz o defeito (unitário, integração ou E2E).
2. **Fallback explícito:** todo caminho de IA declara a cadeia `modelo explícito → agente → provedor padrão do cofre → env → local`, e nunca tenta um provedor sem credencial.
3. **Erro acionável:** o usuário vê o que aconteceu e o que fazer; detalhes técnicos só em log/telemetria.
4. **Sem segredos em git:** `.env` permanece ignorado; chaves só no cofre criptografado ou variável de ambiente.
5. **Mudança observável:** cache hit, modelo efetivo e fallback usado sempre registrados em log/telemetria.

---

## 3. Frentes de trabalho

### F0 — Cache semântico (P0, bloqueador)

**Problema:** `querySemanticCache` aceita similaridade de trigramas ≥ 0,42 sem exigir sobreposição de conteúdo.

**Arquivos:**
- `server/brain/offlineBrainEngine.ts:113-160`
- `server/routes/assistantCommandHandler.ts:687`

**Tarefas:**

- [ ] **F0.1** Exigir sobreposição mínima de tokens de conteúdo (≥ 0,5) **e** similaridade de trigramas ≥ 0,75; remover prefixos instrucionais antes do cálculo (`"em uma frase"`, `"explique"`, `"o que é"`, `"responda"`).
- [ ] **F0.2** Ignorar cache para perguntas com menos de 3 tokens úteis; não cachear respostas genéricas de roteamento.
- [ ] **F0.3** Expor `cacheSimilarity` e `cacheQuestion` no payload (para diagnóstico) e registrar no log `offline.cache_hit`.
- [ ] **F0.4** Incluir botão/ação de "limpar cache" nas configurações do cérebro local (admin).
- [ ] **F0.5** Testes de regressão: pares que **não** podem colidir (WAL × capital, fotossíntese × Bayes, B-tree × SQLite) e pares que **devem** acertar (paráfrases reais).

**Aceite:** os três pares problemáticos retornam resposta própria ou chamam o LLM; cache exato continua funcionando; suíte verde.

---

### F1 — Resolução de provedor e fallback (P0, bloqueador)

**Problema:** Chat "Automático" usa o modelo preferido do agente (`gemini-4-hydrogen`), ignora o provedor padrão do cofre e não tem fallback. Chave só em `.env` não é considerada default.

**Arquivos:**
- `server/services/chatCompletionService.ts:126-195`
- `server/state/providerVaultHelpers.ts:73-175`
- `server/maestro/assistantLlm.ts:101-116`
- `server/routes/assistantCommandHandler.ts`

**Tarefas:**

- [ ] **F1.1** Criar resolvedor único de credencial (`resolveInferenceRoute`) com a cadeia: modelo explícito → preferido do agente → default do cofre → env → local. Retornar `{provider, model, source}`.
- [ ] **F1.2** Pular automaticamente provedores sem credencial e registrar o motivo; nunca escolher Gemini sem `GEMINI_API_KEY`.
- [ ] **F1.3** Fazer `isAssistantLlmAvailable` reconhecer chave de ambiente como rota válida.
- [ ] **F1.4** `resolveExternalCredentialForRequest` sem modelo deve consultar o default do cofre e, na ausência dele, o único provedor configurado por env.
- [ ] **F1.5** No chat, exibir o modelo/provedor efetivo no rodapé da resposta e um aviso discreto quando houve fallback.
- [ ] **F1.6** Testes: (a) agente Gemini sem chave + cofre NVIDIA → usa NVIDIA; (b) só env NVIDIA → assistente responde; (c) modelo explícito vence tudo; (d) nenhum provedor → mensagem amigável.

**Aceite:** os cenários (a)–(c) respondem sem intervenção manual; nenhuma bolha mostra erro técnico de chave.

---

### F2 — Catálogo e defaults de modelo (P1)

**Problema:** default NVIDIA é `minimaxai/minimax-m3.1-flash`, que pendura; o seletor de imagem lista modelos de texto; não há validação de saúde ao salvar.

**Arquivos:**
- `server/providers/providerEngine.ts:92`
- `server/routes/modelsRouter.ts:541-668`
- `server/services/modelsInventoryService.ts:25-51`

**Tarefas:**

- [x] **F2.1** Trocar o default para `nvidia/nemotron-3.5-lightning-30b-a3b` ou escolher dinamicamente o primeiro modelo habilitado que passe no smoke test.
- [x] **F2.2** No salvamento da chave, validar o `default_model` com uma completion curta e recusar modelos que não respondem (com timeout curto).
- [x] **F2.3** Adicionar `capabilities: ['text'|'image'|'video'|'embedding']` ao inventário de modelos (metadado estático + heurística por nome).
- [x] **F2.4** Marcar modelos EOL/deprecated (ex.: `meta/llama-3.1-8b-instruct` → 410) e escondê-los por padrão.
- [x] **F2.5** Testes: default válido por provedor; modelo que pendura é rejeitado no save; inventário expõe capacidades.

**Aceite:** salvar NVIDIA sem escolher modelo resulta em um modelo que responde em < 10 s; seletores de imagem/vídeo só mostram modelos compatíveis.

---

### F3 — Estúdio Criativo (P1)

**Problema:** planilha com IA estoura timeout; imagem falha com erro genérico; modelos de texto aparecem como opção de imagem/vídeo.

**Arquivos:**
- `src/features/studio/CreativeMediaStudioView.tsx:100-130`, `:842-850`, `:1100-1108`
- `server/studios/spreadsheetServer.ts:71-115`
- `server/routes/mediaRouter.ts:43-83`, `:175-212`
- `server/services/chatMediaService.ts:80`

**Tarefas:**

- [ ] **F3.1** Planilha IA: reduzir o prompt/schema, usar `responseMimeType: application/json` também no provedor externo, timeout de 20 s com 1 retry e fallback automático para o template detectado quando falhar.
- [ ] **F3.2** Adicionar seletor de modelo no formulário de planilha (default = modelo ativo) e mostrar qual modelo foi usado no resultado.
- [ ] **F3.3** Imagem: filtrar o select por `capabilities.includes('image')`; se não houver provedor de imagem, mostrar CTA "Configurar chave de imagem" em vez do botão ativo.
- [ ] **F3.4** Imagem: mapear erros do provedor para códigos acionáveis (`image_provider_missing`, `model_not_image_capable`, `provider_timeout`, `content_blocked`) e mensagem em PT-BR.
- [ ] **F3.5** Aplicar o mesmo filtro/erros na aba de vídeos.
- [ ] **F3.6** Não abortar o request no cliente antes do timeout do servidor; exibir progresso e permitir cancelar.
- [ ] **F3.7** Testes: planilha IA com mock de timeout cai no template; select não contém modelo de texto; `POST /media/images` com modelo de texto retorna 422 acionável.

**Aceite:** com apenas chave NVIDIA (texto), o estúdio de imagem mostra CTA claro; planilha IA sempre entrega um `.xlsx` (IA ou template); nenhum erro genérico "Falha ao gerar imagem".

---

### F4 — Roteamento, raciocínio e mensagens (P2)

**Problema:** perguntas gerais caem em Orion/local_infra; CoT exposto; erros técnicos na bolha.

**Arquivos:**
- `server/maestro/maestroEngine.ts` (classificador/rotas)
- `server/routes/chatRouter.ts`, `server/services/chatCompletionService.ts`
- `src/features/chat/*` (renderização de `reasoning`)

**Tarefas:**

- [x] **F4.1** Ajustar o classificador: `local_infra` só para pedidos operacionais explícitos; conhecimento geral vai para `calmon_master`.
- [x] **F4.2** Não renderizar CoT por padrão; expor apenas um resumo de 1–2 linhas quando o usuário pedir "ver raciocínio".
- [x] **F4.3** Remover detalhes de configuração das mensagens de erro do chat; usar mensagem amigável + link para Configurações.
- [x] **F4.4** Golden set de roteamento com 30–40 frases reais (incluindo "capital do Brasil", "índice B-tree", "WAL do SQLite") e limite de regressão.
- [x] **F4.5** Testes: prompts gerais não escolhem `local_infra`; payload não inclui `reasoning` sem opt-in.

**Aceite:** golden set 100%; nenhuma bolha exibe `GEMINI_API_KEY`; CoT sob demanda.

---

### F5 — UI, tema e acessibilidade (P2)

**Problema:** Assistente escuro em app claro; texto "5 autorizações pendentes" sobreposto; botões com aparência desabilitada; perfis duplicados no login.

**Arquivos:**
- `src/features/assistant/hud/AssistantHudView.tsx`
- `src/features/companion/VoiceLiveHudModal.tsx`
- `src/features/auth/*` (tela de login)
- tokens em `src/index.css`

**Tarefas:**

- [x] **F5.1** Unificar o tema do Assistente com o tema ativo (`Claro Amigável`/escuro) usando tokens; remover cores fixas.
- [x] **F5.2** Corrigir o card de telemetria: o texto de aprovações não pode sobrepor o conteúdo (layout em fluxo, truncamento com tooltip).
- [ ] **F5.3** Estados de botão: contraste real para habilitado/desabilitado; `aria-disabled` correto.
- [x] **F5.4** Deduplicar perfis na tela de login por `username`/`id`.
- [ ] **F5.5** Revisar responsividade em 390/768/1024 px (viewport real ou Playwright) e corrigir overflow.
- [ ] **F5.6** Testes: snapshot/DOM das classes de tema; contraste WCAG AA; e2e de login sem cards duplicados.

**Aceite:** tema consistente, sem sobreposição em 1280×800, contraste AA, login sem duplicatas.

---

### F6 — Guardrails de teste e observabilidade (P2)

**Tarefas:**

- [ ] **F6.1** Adicionar specs Playwright para os fluxos: chat "Automático" com NVIDIA, cache hit correto, planilha IA fallback, CTA de imagem sem provedor.
- [ ] **F6.2** Adicionar teste de contrato para `/chat/stream` e `/assistant/command` garantindo que erro de provedor não vaza segredo/config.
- [ ] **F6.3** Telemetria: `inference.route_resolved` (provider, model, source), `offline.cache_hit` (similarity), `studio.generation_fallback`.
- [ ] **F6.4** Job de CI: `typecheck` + `test:server` + specs novos; falha se aparecer `GEMINI_API_KEY` em resposta HTTP.
- [ ] **F6.5** Adicionar `*.db-shm`/`*.db-wal` ao `.gitignore`.

**Aceite:** CI bloqueia regressões dos blockers; logs permitem explicar qualquer resposta.

---

## 4. Cronograma e milestones

| Marco | Frentes | Entregável | Estimativa |
| :--- | :--- | :--- | :--- |
| **M0** | F0, F1, F2 | Cache correto, fallback de provedor, defaults saudáveis | 3–4 dias |
| **M1** | F3 | Estúdios de conteúdo com caminho feliz e erros acionáveis | 2–3 dias |
| **M2** | F4, F5, F6 | Roteamento, CoT, UI e guardrails | 5–6 dias |
| **Buffer** | — | Regressão manual + ajustes | 1–2 dias |

Ordem recomendada: **F0 → F1 → F2 → F3 → F4 → F5 → F6**.
Paralelização possível: F4/F5 após M0; F6 contínuo.

---

## 5. Matriz de rastreabilidade

| Achado | Frente | Teste de aceite |
| :--- | :--- | :--- |
| Cache devolve resposta de outra pergunta | F0 | unitário `offlineBrainEngine` + integração `/assistant/command` |
| Chat "Automático" falha com Gemini sem chave | F1 | integração `chatCompletionService` com cofre NVIDIA |
| Env-only key ignorada | F1 | unitário `providerVaultHelpers` + `/assistant` e2e |
| Default NVIDIA pendura | F2 | teste de saúde no save + smoke de completion |
| Planilha IA dá timeout | F3 | integração `spreadsheetServer` com fallback |
| Imagem 400/404 genérica | F3 | integração `mediaRouter` + UI |
| Modelo de texto no select de imagem | F2/F3 | unitário de inventário + DOM do select |
| Roteamento para Orion | F4 | golden set |
| CoT exposto | F4 | contrato `/chat/stream` + UI |
| Tema/overlap/duplicatas | F5 | e2e + snapshot/contraste |

---

## 6. Estratégia de testes

1. **Unitário** (`node:test`): cache, resolvedor de credencial, capacidades de modelo, sanitização de erro.
2. **Integração** (servidor em memória): `/assistant/command`, `/chat/stream`, `/spreadsheets/generate`, `/media/images`, `/settings/provider-keys/:provider`.
3. **E2E** (Playwright, base `http://127.0.0.1:3099`): chat automático, assistente com pergunta nova, estúdio criativo, login.
4. **Manual assistido:** voz/microfone, Live HUD, mobile companion e responsividade real (não cobertos pelas ferramentas atuais).

Comandos:

```bash
npm run typecheck
npm run test:server
npm run test:unit
npm run test:e2e
```

---

## 7. Riscos e mitigação

| Risco | Mitigação |
| :--- | :--- |
| Cache mais rígido reduzir acertos legítimos | Manter cache exato e medir taxa de hit antes/depois; feature flag `SEMANTIC_CACHE_STRICT` |
| Fallback escolher modelo caro/lento | Limitar a modelos habilitados e com health check; logar provider/model |
| Timeout de planilha continuar | Fallback determinístico para template + teste de contrato |
| Filtro de imagem esconder modelos válidos | Lista estática inicial + override manual avançado |
| Regressão visual no tema | Tokens + revisão em 3 breakpoints antes do merge |

Rollback: mudanças de cache e fallback atrás de flags de ambiente; estúdios com fallback para template; UI revertível por commit isolado.

---

## 8. Fora de escopo / validações pendentes

- Geração e edição de **vídeo** de ponta a ponta (apenas filtro/erros serão corrigidos em F3).
- **Voz/microfone real** e **Live HUD** no dispositivo (precisa de teste manual com áudio).
- **Responsividade real** em devices (precisa de viewport/emulação no CI).
- **Mobile Companion** (pareamento) e **E2E** completo em `:3099`.
- Revisão de modelos EOL de outros provedores além da NVIDIA.

---

## 9. Definition of Done

- [ ] Todos os testes de aceite de F0–F3 verdes.
- [ ] `npm run typecheck`, `npm run test:server` e specs novos verdes.
- [ ] Nenhuma resposta HTTP contém chave, nome de variável de ambiente ou stack.
- [ ] Cache hit registra similaridade e pergunta de origem.
- [ ] Chat exibe provedor/modelo efetivo e fallback quando houver.
- [ ] Estúdios mostram erro acionável ou entregam fallback.
- [ ] Tema do Assistente consistente e sem sobreposição.
- [ ] Documentação atualizada (`CHANGELOG.md`, este plano com status).
- [ ] Nenhum segredo commitado; `.env` ignorado; WAL/SHM no `.gitignore`.

---

## 10. Checklist de execução

- [ ] Criar issues com os IDs F0.1…F6.5 e labels `p0/p1/p2`.
- [ ] Escrever os testes vermelhos de F0 e F1.
- [ ] Implementar M0 e validar com a suíte completa.
- [ ] Implementar M1 e validar manualmente no Estúdio Criativo.
- [ ] Implementar M2 e rodar Lighthouse/E2E.
- [ ] Atualizar relatório de testes e CHANGELOG.
- [ ] Revisão final de segurança (segredos, logs, headers).
