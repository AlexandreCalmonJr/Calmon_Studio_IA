# Checklist de execução de testes

> Derivado de `docs/qa/PLANO_DE_TESTES_POR_PAGINA_E_ABA.md`. Produto **desktop (Tauri 2)**; não há casos de mobile.
>
> Casos específicos: **674** · Release Gate: **74** · P1: **569** · P2: **31**
>
> Legenda: `[ ]` pendente · `[x]` passou · `[!]` falhou · `[-]` N/A/bloqueado · `GATE` entra na fila P0

---

## 0. Ambiente antes de começar

- [ ] App desktop Tauri aberto (Windows/WebView2; macOS/Linux se houver build).
- [ ] Axum público em `:3000`, Express interno em `:3001` e worker Python em `:8001` (ou offline, para os casos de degradação).
- [ ] Token interno do worker configurado (`INTERNAL_WORKER_TOKEN` ou `.calmon-brain/python-worker/.worker-token`).
- [ ] Runtime de IA configurado (provedor OpenAI-compatible ou modelo local) e um caso sem runtime.
- [ ] Massa de dados da seção 3.2 criada (usuário A/B, agentes, projeto ativo/arquivado, skill, prompt, documentos, integração, tarefa, execução, aprovação, fluxo, mídia, vídeo, backup).
- [ ] Flags registradas: `CALMON_AXUM_FRONTDOOR`, `CALMON_RUST_ASSISTANT_LOOP`, `CALMON_RUST_WRITES`.
- [ ] Backup do banco `.calmon-brain/brain.db` antes de testes destrutivos.
- [ ] Dispositivo de microfone/caixa de som anotado para o Modo Live.

---

## 1. Release Gate (74) — fila de execução

> Rode nesta ordem. Os demais casos P0 viraram P1 de regressão.

- [ ] `Fila 01` · `PT-7.33-01` · 7.33 · PF8 · O app abre, carrega o frontend empacotado (`dist/`) e inicializa o backend na porta correta.
- [ ] `Fila 02` · `PT-7.33-03` · 7.33 · F1 · Bandeja: mostrar/ocultar, verificar atualização e sair funcionam.
- [ ] `Fila 03` · `PT-7.33-06` · 7.33 · F1 · Notificação nativa aparece com permissão e clicar leva ao lugar certo.
- [ ] `Fila 04` · `PT-7.33-14` · 7.33 · U3 · Loading de inicialização/atualização com progresso.
- [ ] `Fila 05` · `PT-7.34-01` · 7.34 · PF1 · Requisições do frontend vão para o Axum público; não há chamada dupla a Axum + Express.
- [ ] `Fila 06` · `PT-7.34-02` · 7.34 · PF2 · Domínio adiado no Rust cai no Express interno com o mesmo contrato e a mesma UX; o usuário não percebe a diferença.
- [ ] `Fila 07` · `PT-7.34-07` · 7.34 · F1 · SSE do chat entrega `run_started`, `run_step`, `run_artifact`, `status`, `token`, `tool_output`, `meta`, `run_completed`, `done` e `error` em ordem; keepalive de logs (`: ping` a cada 20 s) não vaza lixo para a UI.
- [ ] `Fila 08` · `PT-7.34-13` · 7.34 · U5 · Mensagens distinguem "sem permissão", "limite atingido", "serviço ocupado" e "falha interna".
- [ ] `Fila 09` · `PT-7.32-01` · 7.32 · F1 · `GET /health` responde ok quando o worker está de pé.
- [ ] `Fila 10` · `PT-7.32-03` · 7.32 · F1 · `extract-facts` e `openclaw/sync` não corrompem o grafo/estado.
- [ ] `Fila 11` · `PT-7.32-15` · 7.32 · U3 · `PythonRuntimeCard` mostra online/offline, capacidades e jobs em andamento.
- [ ] `Fila 12` · `PT-7.32-16` · 7.32 · U5 · Erro diferencia token, biblioteca ausente, fila cheia e payload inválido.
- [ ] `Fila 13` · `PT-7.01-01` · 7.1 · F1 · Login com credenciais válidas abre o app; inválidas mostram erro sem vazar qual campo errou.
- [ ] `Fila 14` · `PT-7.01-06` · 7.1 · F9 · Backend de autenticação offline mostra erro amigável e mantém o formulário preenchido.
- [ ] `Fila 15` · `PT-7.01-08` · 7.1 · U1 · Fica claro o que fazer no primeiro uso (login vs. criar conta/primeiro setup).
- [ ] `Fila 16` · `PT-7.01-09` · 7.1 · U3 · Botão mostra loading enquanto autentica.
- [ ] `Fila 17` · `PT-7.03-02` · 7.3 · F1 · Parar geração interrompe só a aba ativa; a outra aba continua.
- [ ] `Fila 18` · `PT-7.03-15` · 7.3 · F1 · Delegação a subagente: o agente primário transfere para um `delegation_target`, a profundidade máxima é respeitada e a resposta final identifica o subagente.
- [ ] `Fila 19` · `PT-7.03-17` · 7.3 · F1 · Eventos SSE (`run_started`, `run_step`, `run_artifact`, `status`, `token`, `tool_output`, `meta`, `run_completed`, `done`, `error`) são consumidos em ordem, sem duplicar texto.
- [ ] `Fila 20` · `PT-7.03-23` · 7.3 · U3 · Indicador de "digitando"/streaming; botão de parar no lugar do enviar; etapa/agente atual visível durante a orquestração.
- [ ] `Fila 21` · `PT-7.30-01` · 7.30 · F1 · Cada modo é acionável e resulta no número certo de inferências: `single` = 1; `sequential` = N em ordem; `parallel` = N concorrentes; `roundtable` = turnos; `deep_research` = passos encadeados.
- [ ] `Fila 22` · `PT-7.30-05` · 7.30 · F1 · As 11 intenções do Maestro são reconhecidas e resolvidas por ele antes de delegar (ver 7.31).
- [ ] `Fila 23` · `PT-7.30-13` · 7.30 · PF4 · Plano, passos e eventos SSE têm o mesmo contrato no Node e no Rust.
- [ ] `Fila 24` · `PT-7.30-16` · 7.30 · U3 · Streaming por agente/etapa; parar cancela todos os trabalhos da aba.
- [ ] `Fila 25` · `PT-7.31-01` · 7.31 · F1 · Cada uma das 11 intenções executa a ação certa e só a certa.
- [ ] `Fila 26` · `PT-7.31-02` · 7.31 · F1 · Intenção desconhecida/ambígua vira conversa normal, sem quebrar a sessão.
- [ ] `Fila 27` · `PT-7.31-15` · 7.31 · PF6 · Worker de voz/transcrição offline mantém o texto e o fallback.
- [ ] `Fila 28` · `PT-7.31-17` · 7.31 · U3 · Feedback imediato ao falar, interromper, mutar e capturar.
- [ ] `Fila 29` · `PT-7.25-07` · 7.25 · F1 · Alterar campos gerais salva e persiste após F5.
- [ ] `Fila 30` · `PT-7.25-16` · 7.25 · F1 · Tema (**Claro (Alabastro)**, **Escuro**, **Sistema**) aplica na hora e persiste.
- [ ] `Fila 31` · `PT-7.25-57` · 7.25 · U3 · Estado "controlado por IA" sempre visível e interrompível.
- [ ] `Fila 32` · `PT-7.25-83` · 7.25 · PF1/PF2 · Exibe a porta pública (Axum) e o fallback Express sem confundir o usuário.
- [ ] `Fila 33` · `PT-7.09-01` · 7.9 · F1 · Aprovar e rejeitar registram decisão e atualizam a lista.
- [ ] `Fila 34` · `PT-7.09-02` · 7.9 · F1 · Executar ação aprovada só aparece quando permitido e conclui com aviso.
- [ ] `Fila 35` · `PT-7.09-08` · 7.9 · U1 · Fica claro o que está sendo aprovado (ação, agente, risco).
- [ ] `Fila 36` · `PT-7.14-07` · 7.14 · F1 · Salvar memória/edit RAG e portabilidade do cérebro exportam/importam corretamente.
- [ ] `Fila 37` · `PT-7.14-14` · 7.14 · U3 · Progresso de upload/indexação, não só spinner genérico.
- [ ] `Fila 38` · `PT-7.15-01` · 7.15 · F1 · Conectar conector com token válido muda para conectado; inválido mostra erro.
- [ ] `Fila 39` · `PT-7.15-10` · 7.15 · U3 · "Aguardando autorização…" com cancelar.
- [ ] `Fila 40` · `PT-7.24-03` · 7.24 · F1 · Checkpoint listado pode ser restaurado com confirmação.
- [ ] `Fila 41` · `PT-7.24-08` · 7.24 · U3 · Importação com progresso e resultado.
- [ ] `Fila 42` · `PT-7.22-01` · 7.22 · F1 · Entidades: inspecionar banco mostra tabelas, colunas e SQL; trocar tabela atualiza o schema.
- [ ] `Fila 43` · `PT-7.22-13` · 7.22 · U3 · Query em execução com loading e botão desabilitado.
- [ ] `Fila 44` · `PT-7.06-01` · 7.6 · F1 · Criar projeto pelo modal adiciona na lista e abre o detalhe.
- [ ] `Fila 45` · `PT-7.07-01` · 7.7 · F1 · Abrir arquivo pela árvore cria aba; editar e salvar persiste no backend.
- [ ] `Fila 46` · `PT-7.07-08` · 7.7 · F9 · Backend offline mostra indicador e impede ações que dependem dele.
- [ ] `Fila 47` · `PT-7.07-14` · 7.7 · U3 · Indicador de salvando/salvo e de comando em execução.
- [ ] `Fila 48` · `PT-7.08-01` · 7.8 · F1 · Criar tarefa aparece na sub-aba certa; concluir move para Concluídas.
- [ ] `Fila 49` · `PT-7.08-02` · 7.8 · F1 · Reabrir tarefa concluída volta para Em andamento.
- [ ] `Fila 50` · `PT-7.08-10` · 7.8 · U3 · Ação em andamento desabilita o item.
- [ ] `Fila 51` · `PT-7.10-03` · 7.10 · F1 · Arrastar/conectar nós e salvar persiste a estrutura.
- [ ] `Fila 52` · `PT-7.10-08` · 7.10 · F9 · Falha ao salvar mantém alterações locais e permite retry.
- [ ] `Fila 53` · `PT-7.10-10` · 7.10 · U3 · Indicadores de "salvando/salvo", execução em andamento e erro.
- [ ] `Fila 54` · `PT-7.11-01` · 7.11 · F1 · Criar agente abre o editor e, ao salvar, aparece em "Meus Agentes".
- [ ] `Fila 55` · `PT-7.11-02` · 7.11 · F1 · Editar agente próprio carrega dados atuais e salva alterações.
- [ ] `Fila 56` · `PT-7.11-09` · 7.11 · U5 · Erro do catálogo explica se é backend ou permissão.
- [ ] `Fila 57` · `PT-7.12-01` · 7.12 · F1 · Salvar persiste todos os campos (nome, papel, prompt, ferramentas, bases).
- [ ] `Fila 58` · `PT-7.12-02` · 7.12 · F1 · Vincular/desvincular base atualiza a lista na hora e após F5.
- [ ] `Fila 59` · `PT-7.12-15` · 7.12 · U3 · Botão salvar desabilita e mostra "salvo" no sucesso.
- [ ] `Fila 60` · `PT-7.13-01` · 7.13 · F1 · Ativar/desativar skill persiste e reflete no filtro de status.
- [ ] `Fila 61` · `PT-7.02-05` · 7.2 · F9 · Falha ao salvar uma etapa mantém o usuário nela, com mensagem.
- [ ] `Fila 62` · `PT-7.04-01` · 7.4 · F1 · Enviar texto inicia um turno do assistente; interromper encerra o turno.
- [ ] `Fila 63` · `PT-7.05-06` · 7.5 · F9 · Backend inteiro offline mostra os erros por fonte sem travar.
- [ ] `Fila 64` · `PT-7.16-02` · 7.16 · F1 · Mesa Redonda: informar um tema inicia a deliberação com participantes do catálogo (até 6) e retorna turnos, veredito e action items.
- [ ] `Fila 65` · `PT-7.17-09` · 7.17 · F1 · Artefatos determinísticos do worker Python (planilha, PDF, imagem, animação, vídeo, gráfico, dashboard, notebook, documento) são gerados, baixados e abertos corretamente.
- [ ] `Fila 66` · `PT-7.18-01` · 7.18 · F1 · Gerar vídeo cria job, atualiza status e permite reproduzir quando pronto.
- [ ] `Fila 67` · `PT-7.19-04` · 7.19 · F1 · Pedido de ajuste à IA altera o roteiro sem perder o anterior (ou com undo).
- [ ] `Fila 68` · `PT-7.20-09` · 7.20 · F1 · TTS local via worker Python (Kokoro/Piper) sintetiza quando disponível; sem motor responde 503 e a UI usa fallback (Edge Neural/Web Speech) declarado.
- [ ] `Fila 69` · `PT-7.21-03` · 7.21 · F1 · Exportar gera o pacote da plataforma escolhida; excluir confirma.
- [ ] `Fila 70` · `PT-7.23-08` · 7.23 · U3 · Botão salvar/adicionar com loading.
- [ ] `Fila 71` · `PT-7.26-02` · 7.26 · F1 · Salvar/imprimir/compartilhar executa a ação (ou mostra fallback quando indisponível).
- [ ] `Fila 72` · `PT-7.27-07` · 7.27 · F9 · Falha ao carregar mostra erro com retry; falha ao salvar mantém o editor.
- [ ] `Fila 73` · `PT-7.28-01` · 7.28 · F1 · Executar com prompt e dois modelos gera duas respostas no mesmo pedido.
- [ ] `Fila 74` · `PT-7.29-03` · 7.29 · F1 · Enviar mensagem no chat lateral atualiza o artefato (se aplicável) ou responde de forma coerente.

---

## 2. Casos por página e aba

### 7.1 · Autenticação (Login / AuthGate)

<sub>Específicos: 17 · no gate: 4 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.01-01` · **P0·GATE** · `Fila 13` · F1 · Login com credenciais válidas abre o app; inválidas mostram erro sem vazar qual campo errou.
- [ ] `PT-7.01-02` · **P1** · F4 · Campos vazios, espaços, e-mail inválido e senha curta são bloqueados com mensagem.
- [ ] `PT-7.01-03` · **P1** · F5 · Sair da conta encerra a sessão de verdade (voltar no histórico não reabre).
- [ ] `PT-7.01-04` · **P1** · F6 · Usuário sem permissão não acessa rota protegida por URL direta.
- [ ] `PT-7.01-05` · **P1** · F7 · Enter repetido no formulário não dispara logins duplicados.
- [ ] `PT-7.01-06` · **P0·GATE** · `Fila 14` · F9 · Backend de autenticação offline mostra erro amigável e mantém o formulário preenchido.
- [ ] `PT-7.01-07` · **P1** · F3 · Sessão persiste após recarregar; expira conforme o tempo configurado.
- [ ] `PT-7.01-08` · **P0·GATE** · `Fila 15` · U1 · Fica claro o que fazer no primeiro uso (login vs. criar conta/primeiro setup).
- [ ] `PT-7.01-09` · **P0·GATE** · `Fila 16` · U3 · Botão mostra loading enquanto autentica.
- [ ] `PT-7.01-10` · **P1** · U5 · "Usuário ou senha inválidos" é acionável; erro 429 explica espera.
- [ ] `PT-7.01-11` · **P1** · U6 · Tab percorre campos → botão; Enter envia; foco inicial no primeiro campo.
- [ ] `PT-7.01-12` · **P1** · U9 · Campos têm labels visíveis (não só placeholder).
- [ ] `PT-7.01-13` · **P1** · U10 · Senha digitada não se perde ao errar.
- [ ] `PT-7.01-14` · **P1** · D1 · Inputs/botões seguem o design system.
- [ ] `PT-7.01-15` · **P1** · D3 · Hover/focus/disabled/erro do botão existem.
- [ ] `PT-7.01-16` · **P1** · D6 · Mensagens longas de erro não estouram o card.
- [ ] `PT-7.01-17` · **P1** · D8 · Se houver modal de recuperação, foco e Esc funcionam.

### 7.2 · Setup Wizard (primeiro uso)

<sub>Específicos: 15 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.02-01` · **P1** · F1 · Concluir todas as etapas leva ao AI Studio sem reabrir o wizard.
- [ ] `PT-7.02-02` · **P1** · F3 · Recarregar no meio do wizard não perde as escolhas já feitas.
- [ ] `PT-7.02-03` · **P1** · F4 · Etapa obrigatória não avança sem preenchimento; voltar permite corrigir.
- [ ] `PT-7.02-04` · **P1** · F6 · Escolhas de segurança local são aplicadas (senha/segredo) e não ficam em texto puro.
- [ ] `PT-7.02-05` · **P0·GATE** · `Fila 61` · F9 · Falha ao salvar uma etapa mantém o usuário nela, com mensagem.
- [ ] `PT-7.02-06` · **P1** · U1 · Progresso de etapa visível (x de y) e o que falta.
- [ ] `PT-7.02-07` · **P1** · U2 · Permitir pular etapas opcionais e voltar.
- [ ] `PT-7.02-08` · **P1** · U3 · Loading por etapa; sucesso antes de redirecionar.
- [ ] `PT-7.02-09` · **P1** · U5 · Erros dizem qual etapa falhou e o que fazer.
- [ ] `PT-7.02-10` · **P1** · U6 · Esc não abandona o wizard sem confirmação.
- [ ] `PT-7.02-11` · **P1** · U10 · Sair no meio pede confirmação.
- [ ] `PT-7.02-12` · **P2** · D2 · Etapas alinhadas e sem salto de layout entre passos.
- [ ] `PT-7.02-13` · **P1** · D3 · Botão "voltar/avançar" com estados corretos.
- [ ] `PT-7.02-14` · **P1** · D6 · Textos de ajuda longos com scroll, não corte.
- [ ] `PT-7.02-15` · **P2** · D2 · Em telas pequenas, as etapas empilham sem corte.

### 7.3 · AI Studio (Chat)

<sub>Específicos: 34 · no gate: 4 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.03-01` · **P1** · F1 · Enviar mensagem cria mensagem do usuário + resposta do assistente em streaming; título da aba vira trecho do primeiro prompt.
- [ ] `PT-7.03-02` · **P0·GATE** · `Fila 17` · F1 · Parar geração interrompe só a aba ativa; a outra aba continua.
- [ ] `PT-7.03-03` · **P1** · F1 · "Tentar de novo" refaz a última resposta (fork da sessão) sem duplicar o histórico anterior.
- [ ] `PT-7.03-04` · **P1** · F3 · Fechar/reabrir o app restaura abas, aba ativa e mensagens salvas.
- [ ] `PT-7.03-05` · **P1** · F3 · Fechar uma aba remove do workspace e não deixa sessão órfã visível.
- [ ] `PT-7.03-06` · **P1** · F4 · Enviar vazio ou só espaços não faz nada; anexo inválido/grande é rejeitado.
- [ ] `PT-7.03-07` · **P1** · F6 · Projeto/agente de outro usuário não aparece para selecionar.
- [ ] `PT-7.03-08` · **P1** · F7 · Enter repetido durante streaming não abre duas gerações na mesma aba.
- [ ] `PT-7.03-09` · **P1** · F9 · Falha da API mostra `⚠️ mensagem` na bolha e libera o composer.
- [ ] `PT-7.03-10` · **P1** · F10 · Busca da coluna de contexto filtra conversas/agentes/projetos corretamente.
- [ ] `PT-7.03-11` · **P1** · F11 · Anexos, modelo, projeto e prompt de sistema chegam ao backend no payload certo.
- [ ] `PT-7.03-12` · **P1** · F12 · Com a janela em 960×640, o drawer fecha e a conversa continua utilizável.
- [ ] `PT-7.03-13` · **P1** · F1 · O plano multiagente exibido (modo, agentes invocados, passos) corresponde ao que o backend executou.
- [ ] `PT-7.03-14` · **P1** · F1 · Agentes secundários (até 3) rodam antes da inferência principal e seus pareceres aparecem no contexto/resposta.
- [ ] `PT-7.03-15` · **P0·GATE** · `Fila 18` · F1 · Delegação a subagente: o agente primário transfere para um `delegation_target`, a profundidade máxima é respeitada e a resposta final identifica o subagente.
- [ ] `PT-7.03-16` · **P1** · F1 · Orçamento de iterações: avisos de convergência e de esgotamento aparecem no momento certo e a execução para no limite (`max_steps`).
- [ ] `PT-7.03-17` · **P0·GATE** · `Fila 19` · F1 · Eventos SSE (`run_started`, `run_step`, `run_artifact`, `status`, `token`, `tool_output`, `meta`, `run_completed`, `done`, `error`) são consumidos em ordem, sem duplicar texto.
- [ ] `PT-7.03-18` · **P1** · F1 · Modo Mesa Redonda no chat renderiza turnos e veredito quando aplicável.
- [ ] `PT-7.03-19` · **P1** · F9 · Delegação em ciclo, agente inexistente ou profundidade excedida falha com erro claro, sem loop infinito.
- [ ] `PT-7.03-20` · **P1** · F6 · Agente fora do catálogo/permissão não é invocado.
- [ ] `PT-7.03-21` · **P1** · U1 · A aba ativa e o agente/modelo em uso são evidentes.
- [ ] `PT-7.03-22` · **P1** · U2 · Enter envia, Shift+Enter quebra linha; nova aba em um clique.
- [ ] `PT-7.03-23` · **P0·GATE** · `Fila 20` · U3 · Indicador de "digitando"/streaming; botão de parar no lugar do enviar; etapa/agente atual visível durante a orquestração.
- [ ] `PT-7.03-24` · **P1** · U4 · Primeira conversa vazia traz sugestões ou orientação.
- [ ] `PT-7.03-25` · **P1** · U5 · Erro de modelo sem chave explica onde configurar; orçamento esgotado explica o limite e o que fazer.
- [ ] `PT-7.03-26` · **P1** · U6 · Abas navegáveis por teclado; Esc fecha o drawer; foco volta ao composer.
- [ ] `PT-7.03-27` · **P2** · U8 · Markdown (tabelas, código, links) renderiza legível; título de aba truncado corretamente; nomes de agentes/etapas em português claro.
- [ ] `PT-7.03-28` · **P1** · U10 · Rascunho digitado não se perde ao trocar de aba.
- [ ] `PT-7.03-29` · **P1** · D1 · Bolhas, composer e drawer seguem o design system.
- [ ] `PT-7.03-30` · **P1** · D3 · Abas ativa/inativa/hover, botão streaming, anexos têm estados.
- [ ] `PT-7.03-31` · **P1** · D6 · Código longo rola dentro da bolha; texto não estoura a largura.
- [ ] `PT-7.03-32` · **P1** · D7 · Tema escuro mantém contraste do markdown.
- [ ] `PT-7.03-33` · **P1** · D8 · Drawer tem scroll próprio e não empurra o composer.
- [ ] `PT-7.03-34` · **P2** · D10 · Anexos mostram miniatura/nome e fallback.

### 7.4 · Modo Live

<sub>Específicos: 30 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.04-01` · **P0·GATE** · `Fila 62` · F1 · Enviar texto inicia um turno do assistente; interromper encerra o turno.
- [ ] `PT-7.04-02` · **P1** · F1 · Alternar modo (Live/Discrição/Foco) muda o comportamento exibido.
- [ ] `PT-7.04-03` · **P1** · F2 · Sem microfone disponível, a tela continua usável por texto.
- [ ] `PT-7.04-04` · **P1** · F4 · Captura de câmera/tela sem permissão mostra erro claro e não quebra.
- [ ] `PT-7.04-05` · **P1** · F3 · Preferências de voz/microfone persistem após sair e voltar.
- [ ] `PT-7.04-06` · **P1** · F6 · Pedido de permissão de microfone/câmera respeita a escolha do usuário.
- [ ] `PT-7.04-07` · **P1** · F9 · Backend de voz offline mantém o modo texto; sem tela branca.
- [ ] `PT-7.04-08` · **P1** · F7 · Segurar/soltar o microfone repetidamente não duplica turnos.
- [ ] `PT-7.04-09` · **P1** · F1 · Intenção reconhecida (`get_weather`, `get_news`, `play_media`, `control_media`, `identify_media`, `calculate`, `convert_units`, `control_device`, `check_device_status`, `run_routine`, `trigger_scene`) executa a ação correta.
- [ ] `PT-7.04-10` · **P1** · F1 · Intenção desconhecida ou ambígua continua como conversa normal em texto, sem quebrar a sessão.
- [ ] `PT-7.04-11` · **P1** · F1 · Ação de navegação (`reply.action.tab`) abre a página mapeada em `assistantTabs.ts`; aba desconhecida é ignorada e a resposta em texto continua.
- [ ] `PT-7.04-12` · **P1** · F1 · Intenção pendente: o assistente pergunta o dado que falta, aceita a resposta, completa a ação e limpa a pendência; após TTL (2 min) ou 2 tentativas, expira com mensagem.
- [ ] `PT-7.04-13` · **P1** · F1 · Notificação de intenção (`assistant_intent_notifications`) aparece, pode ser marcada como lida e some da lista.
- [ ] `PT-7.04-14` · **P1** · F1 · Barge-in: falar durante a resposta interrompe a fala/geração; o evento `live.interrupted` para o áudio sem travar o turno.
- [ ] `PT-7.04-15` · **P1** · F1 · Wake word abre a sessão e envia o comando capturado uma única vez.
- [ ] `PT-7.04-16` · **P1** · F1 · VAD: a pausa configurável encerra o turno após silêncio; a espera máxima evita escuta infinita.
- [ ] `PT-7.04-17` · **P1** · F1 · Transporte PCM quando suportado; fallback para Web Speech quando não.
- [ ] `PT-7.04-18` · **P1** · F1 · Mutar/desmutar microfone reflete no nível e no log.
- [ ] `PT-7.04-19` · **P1** · F9 · Queda do WebSocket da sessão reconecta ou mostra estado e permite sair sem travar.
- [ ] `PT-7.04-20` · **P1** · U1 · Fica claro se o assistente está ouvindo, pensando ou falando.
- [ ] `PT-7.04-21` · **P1** · U2 · Esc volta ao AI Studio; atalhos de captura visíveis por tooltip.
- [ ] `PT-7.04-22` · **P1** · U3 · Feedback de gravação e de nível do microfone.
- [ ] `PT-7.04-23` · **P1** · U5 · Erros de permissão dizem como reabilitar no navegador/sistema.
- [ ] `PT-7.04-24` · **P1** · U6 · Toda ação por teclado; foco visível no orbe e no campo de texto.
- [ ] `PT-7.04-25` · **P1** · U10 · Rascunho de texto não se perde ao abrir logs/configurações.
- [ ] `PT-7.04-26` · **P2** · D2 · Orbe centralizado em todas as resoluções.
- [ ] `PT-7.04-27` · **P1** · D3 · Estados do orbe (ouvindo/falando/pensando) distinguíveis.
- [ ] `PT-7.04-28` · **P1** · D6 · Tooltips não saem da tela.
- [ ] `PT-7.04-29` · **P1** · D7 · Fundo e orbe legíveis nos dois temas.
- [ ] `PT-7.04-30` · **P1** · D8 · Painéis de logs/configurações fecham por Esc e clique fora.

### 7.5 · Visão Geral

<sub>Específicos: 14 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.05-01` · **P1** · F1 · Cada card carrega a fonte certa e mostra números coerentes com o backend.
- [ ] `PT-7.05-02` · **P1** · F2 · Falha de uma fonte isolada mostra alerta daquela fonte e mantém as demais.
- [ ] `PT-7.05-03` · **P1** · F3 · Após criar um projeto em Projetos, a Visão Geral reflete na volta.
- [ ] `PT-7.05-04` · **P1** · F10 · Busca de atividades filtra e "sem resultado" difere de "sem atividade".
- [ ] `PT-7.05-05` · **P1** · F1 · CTA "Criar projeto" abre o modal em Projetos (via `autoCreateOpen`).
- [ ] `PT-7.05-06` · **P0·GATE** · `Fila 63` · F9 · Backend inteiro offline mostra os erros por fonte sem travar.
- [ ] `PT-7.05-07` · **P1** · U1 · A ação principal (criar projeto / continuar trabalho) é evidente.
- [ ] `PT-7.05-08` · **P1** · U3 · Skeleton/loading por card, não página inteira.
- [ ] `PT-7.05-09` · **P1** · U4 · Estados vazios de projeto e de histórico orientam o próximo passo.
- [ ] `PT-7.05-10` · **P2** · U8 · Números formatados (datas, contagens) em pt-BR.
- [ ] `PT-7.05-11` · **P2** · D2 · Grid dos cards alinhado em 1280 px e 960 px.
- [ ] `PT-7.05-12` · **P1** · D3 · Hover nos cards clicáveis.
- [ ] `PT-7.05-13` · **P1** · D6 · Valores grandes não estouram o card.
- [ ] `PT-7.05-14` · **P1** · D9 · Se houver tabela de atividades, overflow horizontal correto.

### 7.6 · Projetos

<sub>Específicos: 20 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.06-01` · **P0·GATE** · `Fila 44` · F1 · Criar projeto pelo modal adiciona na lista e abre o detalhe.
- [ ] `PT-7.06-02` · **P1** · F1 · Importar projeto aceita formato válido e rejeita inválido.
- [ ] `PT-7.06-03` · **P1** · F1 · Exportar ZIP baixa o arquivo do projeto correto.
- [ ] `PT-7.06-04` · **P1** · F1 · Abrir pasta funciona no desktop e degrada no web.
- [ ] `PT-7.06-05` · **P1** · F5 · Excluir pede confirmação; cancelar mantém o projeto e seus arquivos.
- [ ] `PT-7.06-06` · **P1** · F10 · Busca + tipo + aba (Todos/Ativos/Arquivados) combinam corretamente.
- [ ] `PT-7.06-07` · **P1** · F10 · Trocar de aba não perde o texto de busca (ou limpa de forma consistente).
- [ ] `PT-7.06-08` · **P1** · F3 · O estado criado/arquivado persiste após F5.
- [ ] `PT-7.06-09` · **P1** · F6 · Projeto de outro usuário não aparece nem por URL.
- [ ] `PT-7.06-10` · **P1** · F7 · Duplo clique em criar não cria dois projetos.
- [ ] `PT-7.06-11` · **P1** · U2 · Criar projeto em ≤ 2 passos, com defaults.
- [ ] `PT-7.06-12` · **P1** · U3 · Botão criar desabilita durante o salvamento.
- [ ] `PT-7.06-13` · **P1** · U4 · Lista vazia por aba diferencia "nenhum projeto" de "nenhum com esse filtro".
- [ ] `PT-7.06-14` · **P1** · U5 · Erro de importação diz o que está errado no arquivo.
- [ ] `PT-7.06-15` · **P1** · U10 · Fechar o modal de criação com dados preenchidos pede confirmação.
- [ ] `PT-7.06-16` · **P1** · U11 · Tabela/grade se reorganiza na janela mínima (960 px) sem corte.
- [ ] `PT-7.06-17` · **P1** · D1 · Chips de aba compartilham o mesmo componente.
- [ ] `PT-7.06-18` · **P1** · D3 · Estado selecionado do projeto e da aba.
- [ ] `PT-7.06-19` · **P1** · D6 · Nome longo de projeto com ellipsis + tooltip.
- [ ] `PT-7.06-20` · **P1** · D9 · Tabela com colunas alinhadas e overflow horizontal.

### 7.7 · Arquivos

<sub>Específicos: 21 · no gate: 3 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.07-01` · **P0·GATE** · `Fila 45` · F1 · Abrir arquivo pela árvore cria aba; editar e salvar persiste no backend.
- [ ] `PT-7.07-02` · **P1** · F1 · Fechar aba com alterações não salvas pede confirmação.
- [ ] `PT-7.07-03` · **P1** · F1 · "Novo arquivo" valida nome e cria no caminho correto.
- [ ] `PT-7.07-04` · **P1** · F1 · Executar comando no terminal do sandbox mostra stdout/stderr e código de saída.
- [ ] `PT-7.07-05` · **P1** · F2 · Preview indisponível mostra estado claro; Console continua funcionando.
- [ ] `PT-7.07-06` · **P1** · F3 · Projeto selecionado persiste ao trocar IDE ↔ Explorador.
- [ ] `PT-7.07-07` · **P1** · F4 · Nome de arquivo inválido/duplicado é bloqueado.
- [ ] `PT-7.07-08` · **P0·GATE** · `Fila 46` · F9 · Backend offline mostra indicador e impede ações que dependem dele.
- [ ] `PT-7.07-09` · **P1** · F10 · Seleção de projeto filtra a árvore/arquivos correta.
- [ ] `PT-7.07-10` · **P1** · PF7 · Indexação de símbolos (`/code/symbols`) roda pelo worker Python quando disponível; offline mostra aviso e o editor continua.
- [ ] `PT-7.07-11` · **P1** · PF5 · Salvar arquivo sob lease ocupado (`writer_busy`) mostra erro recuperável e preserva o buffer.
- [ ] `PT-7.07-12` · **P1** · F12 · Na janela mínima (960×640), editor e terminal continuam acessíveis (com aviso se o layout exigir).
- [ ] `PT-7.07-13` · **P1** · U1 · Projeto, arquivo ativo e painel ativo são evidentes.
- [ ] `PT-7.07-14` · **P0·GATE** · `Fila 47` · U3 · Indicador de salvando/salvo e de comando em execução.
- [ ] `PT-7.07-15` · **P1** · U5 · Erro de leitura/escrita mostra caminho e motivo.
- [ ] `PT-7.07-16` · **P1** · U6 · Ctrl+S salva; Ctrl+W fecha; foco no editor não vaza para a árvore.
- [ ] `PT-7.07-17` · **P1** · U10 · Buffer do editor sobrevive a trocar de aba e voltar.
- [ ] `PT-7.07-18` · **P1** · D6 · Nome longo de arquivo na aba com ellipsis.
- [ ] `PT-7.07-19` · **P1** · D9 · Tabela do Explorador com overflow horizontal.
- [ ] `PT-7.07-20` · **P1** · D3 · Aba ativa/dirty/salva visualmente distintas.
- [ ] `PT-7.07-21` · **P1** · D7 · Cores de sintaxe legíveis no tema escuro.

### 7.8 · Tarefas

<sub>Específicos: 16 · no gate: 3 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.08-01` · **P0·GATE** · `Fila 48` · F1 · Criar tarefa aparece na sub-aba certa; concluir move para Concluídas.
- [ ] `PT-7.08-02` · **P0·GATE** · `Fila 49` · F1 · Reabrir tarefa concluída volta para Em andamento.
- [ ] `PT-7.08-03` · **P1** · F5 · Excluir tarefa confirma e remove de todas as sub-abas.
- [ ] `PT-7.08-04` · **P1** · F10 · Sub-abas contam e filtram corretamente após criar/concluir.
- [ ] `PT-7.08-05` · **P1** · F10 · Filtro por intenção (`ALL` + intenções detectadas) combina com status e busca; o rótulo é humanizado.
- [ ] `PT-7.08-06` · **P2** · U8 · Intenção exibida em português legível, não como chave crua (`deep_research` → "Pesquisa profunda").
- [ ] `PT-7.08-07` · **P1** · F3 · Estado persiste após F5.
- [ ] `PT-7.08-08` · **P1** · F1 · Execução abre o detalhe com logs e status reais.
- [ ] `PT-7.08-09` · **P1** · F9 · Falha de carregamento mostra erro e retry, sem lista falsa.
- [ ] `PT-7.08-10` · **P0·GATE** · `Fila 50` · U3 · Ação em andamento desabilita o item.
- [ ] `PT-7.08-11` · **P1** · U4 · Vazio de cada sub-aba explica como criar/concluir.
- [ ] `PT-7.08-12` · **P1** · U5 · Erro de execução mostra motivo resumido + detalhe.
- [ ] `PT-7.08-13` · **P2** · U8 · Badge de status consistente entre lista e detalhe.
- [ ] `PT-7.08-14` · **P1** · D3 · Badges de status com contraste AA.
- [ ] `PT-7.08-15` · **P1** · D9 · Lista/tabela de execuções com colunas alinhadas.
- [ ] `PT-7.08-16` · **P1** · D6 · Título de tarefa longa com wrap/ellipsis coerente.

### 7.9 · Aprovações

<sub>Específicos: 13 · no gate: 3 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.09-01` · **P0·GATE** · `Fila 33` · F1 · Aprovar e rejeitar registram decisão e atualizam a lista.
- [ ] `PT-7.09-02` · **P0·GATE** · `Fila 34` · F1 · Executar ação aprovada só aparece quando permitido e conclui com aviso.
- [ ] `PT-7.09-03` · **P1** · F5 · Decisão irreversível (ou execução) pede confirmação.
- [ ] `PT-7.09-04` · **P1** · F6 · Quem não tem permissão (`canDecide=false`) vê os pedidos em modo leitura.
- [ ] `PT-7.09-05` · **P1** · F7 · Duplo clique em aprovar não decide duas vezes.
- [ ] `PT-7.09-06` · **P1** · F9 · Falha na decisão mantém o pedido pendente e mostra erro.
- [ ] `PT-7.09-07` · **P1** · F2 · Sem pedidos mostra estado vazio, não erro.
- [ ] `PT-7.09-08` · **P0·GATE** · `Fila 35` · U1 · Fica claro o que está sendo aprovado (ação, agente, risco).
- [ ] `PT-7.09-09` · **P1** · U3 · Botão em loading durante decisão; aviso de sucesso some sozinho.
- [ ] `PT-7.09-10` · **P1** · U5 · Erro de permissão explica quem pode aprovar.
- [ ] `PT-7.09-11` · **P1** · U10 · Rejeitar não apaga o pedido sem confirmação.
- [ ] `PT-7.09-12` · **P1** · D3 · Aprovar/rejeitar distinguíveis por cor + texto (não só cor).
- [ ] `PT-7.09-13` · **P1** · D9 · Detalhes longos do pedido com scroll, não corte.

### 7.10 · Fluxos

<sub>Específicos: 18 · no gate: 3 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.10-01` · **P1** · F1 · Criar fluxo cria um canvas editável e o salva.
- [ ] `PT-7.10-02` · **P1** · F1 · Executar fluxo gera execução no Histórico com status.
- [ ] `PT-7.10-03` · **P0·GATE** · `Fila 51` · F1 · Arrastar/conectar nós e salvar persiste a estrutura.
- [ ] `PT-7.10-04` · **P1** · F1 · Gerar fluxo por texto/template cria nós coerentes e não sobrescreve o atual sem aviso.
- [ ] `PT-7.10-05` · **P1** · F5 · Excluir fluxo pede confirmação e remove do Histórico relacionado.
- [ ] `PT-7.10-06` · **P1** · F10 · Busca do drawer filtra as três abas corretamente.
- [ ] `PT-7.10-07` · **P1** · F3 · Abrir outro fluxo e voltar mantém o último selecionado.
- [ ] `PT-7.10-08` · **P0·GATE** · `Fila 52` · F9 · Falha ao salvar mantém alterações locais e permite retry.
- [ ] `PT-7.10-09` · **P1** · U1 · Fluxo selecionado, nó selecionado e aba do drawer são evidentes.
- [ ] `PT-7.10-10` · **P0·GATE** · `Fila 53` · U3 · Indicadores de "salvando/salvo", execução em andamento e erro.
- [ ] `PT-7.10-11` · **P1** · U4 · Cada aba tem vazio próprio ("nenhum fluxo", "nenhum modelo", "nenhuma execução").
- [ ] `PT-7.10-12` · **P1** · U5 · Erro de execução mostra nó/etapa que falhou.
- [ ] `PT-7.10-13` · **P1** · U6 · Zoom/pan por teclado e Esc fecha configuração do nó.
- [ ] `PT-7.10-14` · **P1** · U10 · Trocar de fluxo com alterações não salvas avisa.
- [ ] `PT-7.10-15` · **P2** · D2 · Canvas não corta nós na borda; zoom mantém legibilidade.
- [ ] `PT-7.10-16` · **P1** · D3 · Nó selecionado/ativo/erro visualmente distintos.
- [ ] `PT-7.10-17` · **P1** · D6 · Rótulo longo de nó com truncate.
- [ ] `PT-7.10-18` · **P1** · D8 · Drawer de configuração não cobre o nó selecionado de forma cega.

### 7.11 · Agentes

<sub>Específicos: 13 · no gate: 3 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.11-01` · **P0·GATE** · `Fila 54` · F1 · Criar agente abre o editor e, ao salvar, aparece em "Meus Agentes".
- [ ] `PT-7.11-02` · **P0·GATE** · `Fila 55` · F1 · Editar agente próprio carrega dados atuais e salva alterações.
- [ ] `PT-7.11-03` · **P1** · F6 · Agente global aparece como somente leitura (ou com edição bloqueada).
- [ ] `PT-7.11-04` · **P1** · F10 · Aba + busca + categoria combinam corretamente.
- [ ] `PT-7.11-05` · **P1** · F2 · Catálogo indisponível mostra alerta e mantém a página.
- [ ] `PT-7.11-06` · **P1** · F3 · Filtro/aba persistem ao voltar da edição? (comportamento deve ser definido e consistente)
- [ ] `PT-7.11-07` · **P1** · U1 · Diferença entre "meu agente" e "modelo/global" evidente.
- [ ] `PT-7.11-08` · **P1** · U4 · Vazio de "Meus Agentes" leva à criação.
- [ ] `PT-7.11-09` · **P0·GATE** · `Fila 56` · U5 · Erro do catálogo explica se é backend ou permissão.
- [ ] `PT-7.11-10` · **P2** · U8 · Nomes de categoria consistentes (Orquestração, Segurança, etc.).
- [ ] `PT-7.11-11` · **P1** · D3 · Card hover/selecionado e badge de origem.
- [ ] `PT-7.11-12` · **P1** · D6 · Nome/descrição longa com ellipsis.
- [ ] `PT-7.11-13` · **P2** · D2 · Grid de cards alinhado na janela mínima (960 px) e sem colunas esmagadas.

### 7.12 · Editar Agente

<sub>Específicos: 20 · no gate: 3 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.12-01` · **P0·GATE** · `Fila 57` · F1 · Salvar persiste todos os campos (nome, papel, prompt, ferramentas, bases).
- [ ] `PT-7.12-02` · **P0·GATE** · `Fila 58` · F1 · Vincular/desvincular base atualiza a lista na hora e após F5.
- [ ] `PT-7.12-03` · **P1** · F1 · Visualizar referência carrega conteúdo correto e fecha.
- [ ] `PT-7.12-04` · **P1** · F5 · Excluir especialista confirma e some das listas.
- [ ] `PT-7.12-05` · **P1** · F4 · Prompt/ferramenta duplicada ou vazia é bloqueada.
- [ ] `PT-7.12-06` · **P1** · F3 · Sair sem salvar e voltar não aplica mudanças.
- [ ] `PT-7.12-07` · **P1** · F9 · Falha ao carregar catálogo mantém a tela utilizável.
- [ ] `PT-7.12-08` · **P1** · F6 · Agente global não pode ser apagado/editado por usuário comum.
- [ ] `PT-7.12-09` · **P1** · F1 · `orchestration_mode` do agente (**direct**, **react**, **plan_execute_verify** (padrão), **plan_critique_blueprint**) salva e é exibido no agente; não confundir com os modos do plano de chat (7.30).
- [ ] `PT-7.12-10` · **P1** · F1 · `max_steps` e `max_delegation_depth` aceitam limites válidos (0 usa o padrão 12/2) e são aplicados na execução do chat.
- [ ] `PT-7.12-11` · **P1** · F1 · `delegation_targets` (subagentes) podem ser adicionados/removidos e só agentes válidos entram na lista.
- [ ] `PT-7.12-12` · **P1** · F4 · Alvo de delegação inexistente, duplicado ou cíclico é rejeitado ou avisado antes de salvar.
- [ ] `PT-7.12-13` · **P1** · F6 · Não é possível delegar para um agente que o usuário não pode acessar.
- [ ] `PT-7.12-14` · **P1** · U1 · Fica claro o agente em edição e o que mudou.
- [ ] `PT-7.12-15` · **P0·GATE** · `Fila 59` · U3 · Botão salvar desabilita e mostra "salvo" no sucesso.
- [ ] `PT-7.12-16` · **P1** · U5 · Erro de validação aponta o campo.
- [ ] `PT-7.12-17` · **P1** · U10 · Navegar para fora com alterações pede confirmação.
- [ ] `PT-7.12-18` · **P2** · D2 · Seções de formulário com espaçamento uniforme.
- [ ] `PT-7.12-19` · **P1** · D6 · Textarea de prompt cresce sem estourar.
- [ ] `PT-7.12-20` · **P1** · D8 · Modais de referência com scroll e largura correta na janela mínima (960×640).

### 7.13 · Skills

<sub>Específicos: 14 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.13-01` · **P0·GATE** · `Fila 60` · F1 · Ativar/desativar skill persiste e reflete no filtro de status.
- [ ] `PT-7.13-02` · **P1** · F1 · Criar/editar skill pelo editor salva e atualiza a lista.
- [ ] `PT-7.13-03` · **P1** · F5 · Excluir skill confirma e some dos agentes vinculados.
- [ ] `PT-7.13-04` · **P1** · F10 · Busca + domínio + status + agente combinam corretamente.
- [ ] `PT-7.13-05` · **P1** · F1 · Modo Ponytail salva o nível escolhido e mostra nota de confirmação.
- [ ] `PT-7.13-06` · **P1** · F2 · Catálogo indisponível mostra alerta; filtro vazio mostra vazio próprio.
- [ ] `PT-7.13-07` · **P1** · F9 · Falha ao salvar mantém o modal aberto com o conteúdo.
- [ ] `PT-7.13-08` · **P1** · U3 · Toggle em loading; nota de sucesso discreta.
- [ ] `PT-7.13-09` · **P1** · U4 · Vazio com filtros oferece "limpar filtros".
- [ ] `PT-7.13-10` · **P1** · U5 · Erro diz se foi rede ou validação.
- [ ] `PT-7.13-11` · **P1** · U10 · Fechar editor com alterações pede confirmação.
- [ ] `PT-7.13-12` · **P1** · D3 · Toggle on/off/disabled e card ativo/inativo.
- [ ] `PT-7.13-13` · **P1** · D6 · Descrição longa truncada nos cards.
- [ ] `PT-7.13-14` · **P1** · D8 · Modal do editor com scroll interno e rodapé fixo.

### 7.14 · Conhecimento

<sub>Específicos: 20 · no gate: 2 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.14-01` · **P1** · F1 · Upload de arquivo de texto indexa e aparece no grupo certo; formatos suportados são aceitos e os demais rejeitados.
- [ ] `PT-7.14-02` · **P1** · F1 · Upload por pasta/caminho valida e indexa; erro de pasta não cria documento fantasma.
- [ ] `PT-7.14-03` · **P1** · F5 · Excluir documento confirma e remove do grupo/contagem.
- [ ] `PT-7.14-04` · **P1** · F10 · Aba + categoria + busca combinam corretamente.
- [ ] `PT-7.14-05` · **P1** · F3 · Documento enviado persiste após F5.
- [ ] `PT-7.14-06` · **P1** · F4 · Arquivo grande (> limite) e tipo inválido são bloqueados com mensagem.
- [ ] `PT-7.14-07` · **P0·GATE** · `Fila 36` · F1 · Salvar memória/edit RAG e portabilidade do cérebro exportam/importam corretamente.
- [ ] `PT-7.14-08` · **P1** · F9 · Backend de indexação offline mantém a lista e avisa.
- [ ] `PT-7.14-09` · **P1** · F1 · Ingestão de documentos usa o worker Python quando online (`/rag/ingest` ou job `rag_ingest`); quando offline, o fallback declarado funciona sem duplicar documentos.
- [ ] `PT-7.14-10` · **P1** · F1 · Consulta RAG retorna resposta com fontes/citações coerentes com os documentos indexados.
- [ ] `PT-7.14-11` · **P1** · F1 · Extração de fatos (`/rag/extract-facts`) não corrompe o grafo nem perde documentos.
- [ ] `PT-7.14-12` · **P1** · F9 · Worker sem token interno responde 401/503 e a UI explica a configuração.
- [ ] `PT-7.14-13` · **P1** · PF7 · Job `rag_ingest` mostra progresso e conclui/erro na fila sem bloquear a página.
- [ ] `PT-7.14-14` · **P0·GATE** · `Fila 37` · U3 · Progresso de upload/indexação, não só spinner genérico.
- [ ] `PT-7.14-15` · **P1** · U4 · Vazio por aba sugere o primeiro upload.
- [ ] `PT-7.14-16` · **P1** · U5 · Erro de indexação explica o motivo (tamanho, formato, backend).
- [ ] `PT-7.14-17` · **P1** · U10 · Upload interrompido não deixa item "pela metade".
- [ ] `PT-7.14-18` · **P1** · D9 · Tabela/lista de documentos com colunas e overflow.
- [ ] `PT-7.14-19` · **P1** · D3 · Chips de grupo ativos com contraste.
- [ ] `PT-7.14-20` · **P1** · D6 · Nome longo de arquivo com ellipsis.

### 7.15 · Loja & Integrações

<sub>Específicos: 16 · no gate: 2 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.15-01` · **P0·GATE** · `Fila 38` · F1 · Conectar conector com token válido muda para conectado; inválido mostra erro.
- [ ] `PT-7.15-02` · **P1** · F1 · OAuth inicia, espera callback e atualiza status sem refresh manual.
- [ ] `PT-7.15-03` · **P1** · F1 · Criar context set vincula agentes e aparece na lista; excluir confirma.
- [ ] `PT-7.15-04` · **P1** · F10 · Categoria + "Ativos" + status + busca combinam corretamente.
- [ ] `PT-7.15-05` · **P1** · F5 · Desconectar/remover credencial pede confirmação.
- [ ] `PT-7.15-06` · **P1** · F6 · Chaves são mascaradas e nunca aparecem completas na UI.
- [ ] `PT-7.15-07` · **P1** · F3 · Estado conectado persiste após F5.
- [ ] `PT-7.15-08` · **P1** · F9 · Erro de rede no OAuth não trava a tela em "aguardando" para sempre.
- [ ] `PT-7.15-09` · **P1** · F1 · Servidor MCP adicionado em Integrações aparece e pode ser testado/removido.
- [ ] `PT-7.15-10` · **P0·GATE** · `Fila 39` · U3 · "Aguardando autorização…" com cancelar.
- [ ] `PT-7.15-11` · **P1** · U4 · Loja vazia orienta a adicionar conector.
- [ ] `PT-7.15-12` · **P1** · U5 · Erro de OAuth distingue client ID/secret inválido de permissão negada.
- [ ] `PT-7.15-13` · **P1** · U10 · Fechar o modal durante o OAuth cancela a espera.
- [ ] `PT-7.15-14` · **P1** · D3 · Status conectado/desconectado por texto + cor.
- [ ] `PT-7.15-15` · **P1** · D6 · Nome de conector longo não quebra o chip.
- [ ] `PT-7.15-16` · **P1** · D8 · Modal de configuração com abas internas roláveis na janela mínima (960×640).

### 7.16 · Escritório

<sub>Específicos: 14 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.16-01` · **P1** · F1 · Clicar em um agente abre o detalhe com dados corretos.
- [ ] `PT-7.16-02` · **P0·GATE** · `Fila 64` · F1 · Mesa Redonda: informar um tema inicia a deliberação com participantes do catálogo (até 6) e retorna turnos, veredito e action items.
- [ ] `PT-7.16-03` · **P1** · F1 · O veredito aparece em "recentes" e é persistido no Cérebro.
- [ ] `PT-7.16-04` · **P1** · F9 · Sem runtime de IA, a Mesa Redonda falha com erro claro (502) e não finge sucesso.
- [ ] `PT-7.16-05` · **P1** · F10 · Chip de departamento filtra a lista e as contagens batem.
- [ ] `PT-7.16-06` · **P1** · F2 · Sem agentes/erro de carregamento mostram estados distintos.
- [ ] `PT-7.16-07` · **P1** · F3 · Filtro selecionado persiste ao abrir/fechar detalhe.
- [ ] `PT-7.16-08` · **P1** · F6 · Agentes de outro usuário não aparecem.
- [ ] `PT-7.16-09` · **P1** · U1 · "Escritório" como metáfora fica clara; contagem por chip ajuda.
- [ ] `PT-7.16-10` · **P1** · U4 · Vazio de um departamento não some sem explicação.
- [ ] `PT-7.16-11` · **P1** · U6 · Chips e cards navegáveis por teclado.
- [ ] `PT-7.16-12` · **P1** · D3 · Chip ativo/inativo e card hover.
- [ ] `PT-7.16-13` · **P2** · D2 · Grid de departamentos alinhado em 1/2/3 colunas.
- [ ] `PT-7.16-14` · **P1** · D6 · Nome/papel do agente truncado.

### 7.17 · Estúdio de Mídias

<sub>Específicos: 18 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.17-01` · **P1** · F1 · Gerar imagem cria item na galeria com os parâmetros escolhidos.
- [ ] `PT-7.17-02` · **P1** · F1 · Regenerar/variações só para imagem; para vídeo o botão fica desabilitado com motivo.
- [ ] `PT-7.17-03` · **P1** · F1 · Baixar salva o arquivo correto; tela cheia abre/fecha.
- [ ] `PT-7.17-04` · **P1** · F5 · Excluir mídia confirma e remove da galeria/histórico.
- [ ] `PT-7.17-05` · **P1** · F4 · Prompt vazio bloqueia; referência inválida é rejeitada.
- [ ] `PT-7.17-06` · **P1** · F2 · Sem provedor configurado mostra aviso e CTA para configurar.
- [ ] `PT-7.17-07` · **P1** · F9 · Falha da geração mantém o prompt e permite tentar de novo.
- [ ] `PT-7.17-08` · **P1** · F3 · Galeria/histórico persistem após F5.
- [ ] `PT-7.17-09` · **P0·GATE** · `Fila 65` · F1 · Artefatos determinísticos do worker Python (planilha, PDF, imagem, animação, vídeo, gráfico, dashboard, notebook, documento) são gerados, baixados e abertos corretamente.
- [ ] `PT-7.17-10` · **P1** · F1 · `GET /artifacts/capabilities` reflete o que o worker oferece; biblioteca ausente responde 503 e a UI esconde/desabilita a opção com motivo.
- [ ] `PT-7.17-11` · **P1** · PF7 · Renderizações longas aparecem com progresso e podem ser canceladas/sair da tela sem travar.
- [ ] `PT-7.17-12` · **P1** · U3 · Progresso da geração visível; botão desabilitado durante.
- [ ] `PT-7.17-13` · **P1** · U4 · Galeria vazia explica como gerar a primeira mídia.
- [ ] `PT-7.17-14` · **P1** · U5 · Erro diz se é provedor, cota ou prompt.
- [ ] `PT-7.17-15` · **P1** · U10 · Trocar de mídia selecionada não perde o prompt digitado.
- [ ] `PT-7.17-16` · **P2** · D10 · Miniaturas com proporção correta e fallback.
- [ ] `PT-7.17-17` · **P2** · D2 · Painel de controles e galeria equilibrados em 1280 px.
- [ ] `PT-7.17-18` · **P1** · D8 · Modal de tela cheia fecha por Esc e clique fora.

### 7.18 · Estúdio de Vídeo

<sub>Específicos: 15 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.18-01` · **P0·GATE** · `Fila 66` · F1 · Gerar vídeo cria job, atualiza status e permite reproduzir quando pronto.
- [ ] `PT-7.18-02` · **P1** · F1 · Player reproduz, pausa, busca e ajusta volume/zoom.
- [ ] `PT-7.18-03` · **P1** · F5 · Excluir vídeo confirma e remove do job selecionado.
- [ ] `PT-7.18-04` · **P1** · F4 · Prompt vazio ou referência inválida bloqueiam.
- [ ] `PT-7.18-05` · **P1** · F2 · Movimento/enquadramento/fps sem suporte ficam desabilitados com tooltip (não fingem funcionar).
- [ ] `PT-7.18-06` · **P1** · F9 · Falha de job mostra status de erro e permite reenviar.
- [ ] `PT-7.18-07` · **P1** · F3 · Lista de vídeos persiste após F5.
- [ ] `PT-7.18-08` · **P1** · F10 · Selecionar job muda player e metadados corretamente.
- [ ] `PT-7.18-09` · **P1** · U3 · Fila/geração com status e tempo estimado.
- [ ] `PT-7.18-10` · **P1** · U4 · Vazio orienta a gerar o primeiro vídeo.
- [ ] `PT-7.18-11` · **P1** · U5 · Erro diferencia provedor sem chave, cota e prompt inválido.
- [ ] `PT-7.18-12` · **P1** · U6 · Player com controles acessíveis por teclado.
- [ ] `PT-7.18-13` · **P2** · D10 · Player mantém proporção 16:9/9:16 sem distorcer.
- [ ] `PT-7.18-14` · **P1** · D3 · Controles do player com hover/focus/disabled.
- [ ] `PT-7.18-15` · **P1** · D6 · Nome de job longo truncado na lista.

### 7.19 · Estúdio de Apresentações

<sub>Específicos: 15 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.19-01` · **P1** · F1 · Criar apresentação gera deck e slide inicial.
- [ ] `PT-7.19-02` · **P1** · F1 · Editar título/bullets do slide salva e reflete no preview.
- [ ] `PT-7.19-03` · **P1** · F1 · Exportar gera o formato escolhido; modo apresentação navega slides.
- [ ] `PT-7.19-04` · **P0·GATE** · `Fila 67` · F1 · Pedido de ajuste à IA altera o roteiro sem perder o anterior (ou com undo).
- [ ] `PT-7.19-05` · **P1** · F10 · Aba do painel + modo de visualização mantêm o slide selecionado.
- [ ] `PT-7.19-06` · **P1** · F5 · Excluir slide/deck confirma.
- [ ] `PT-7.19-07` · **P1** · F9 · Falha de IA mantém o roteiro atual e mostra erro.
- [ ] `PT-7.19-08` · **P1** · F3 · Deck e aba do painel persistem na volta.
- [ ] `PT-7.19-09` · **P1** · U3 · Geração por IA com loading no slide afetado.
- [ ] `PT-7.19-10` · **P1** · U4 · Vazio de apresentações com CTA claro.
- [ ] `PT-7.19-11` · **P1** · U5 · Erro de exportação diz formato/disco.
- [ ] `PT-7.19-12` · **P1** · U10 · Editar slide e fechar sem salvar avisa.
- [ ] `PT-7.19-13` · **P2** · D2 · Preview do slide mantém proporção no painel e no modo apresentação.
- [ ] `PT-7.19-14` · **P1** · D3 · Slide selecionado distinto na grade/lista/colunas.
- [ ] `PT-7.19-15` · **P1** · D6 · Título longo de slide não estoura o card.

### 7.20 · Estúdio de Voz e Áudio

<sub>Específicos: 19 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.20-01` · **P1** · F1 · Sintetizar texto reproduz áudio com a voz selecionada.
- [ ] `PT-7.20-02` · **P1** · F1 · Catálogo de vozes abre, filtra e aplica a voz escolhida.
- [ ] `PT-7.20-03` · **P1** · F1 · Gravar do microfone transcreve e adiciona ao histórico.
- [ ] `PT-7.20-04` · **P1** · F1 · Abrir uma transcrição mostra o texto completo e fecha.
- [ ] `PT-7.20-05` · **P1** · F4 · Texto vazio bloqueia TTS; microfone negado mostra erro claro.
- [ ] `PT-7.20-06` · **P1** · F3 · Voz ativa e preferências de ativação persistem após F5.
- [ ] `PT-7.20-07` · **P1** · F5 · Excluir perfil/transcrição confirma (se existir).
- [ ] `PT-7.20-08` · **P1** · F9 · Motor indisponível mantém a tela e explica o que instalar/configurar.
- [ ] `PT-7.20-09` · **P0·GATE** · `Fila 68` · F1 · TTS local via worker Python (Kokoro/Piper) sintetiza quando disponível; sem motor responde 503 e a UI usa fallback (Edge Neural/Web Speech) declarado.
- [ ] `PT-7.20-10` · **P1** · F1 · Transcrição via worker (`/voice/transcribe`) funciona com áudio válido; formato inválido é rejeitado.
- [ ] `PT-7.20-11` · **P1** · F1 · Jobs de transcrição longos aparecem na fila (`/jobs/stats`, `/jobs/{id}`) e retornam resultado/erro corretamente.
- [ ] `PT-7.20-12` · **P1** · F9 · Worker ocupado (semáforo cheio) mostra "tente novamente/fallback" em vez de travar.
- [ ] `PT-7.20-13` · **P1** · U3 · Estados: carregando motores, sintetizando, gravando, transcrevendo.
- [ ] `PT-7.20-14` · **P1** · U5 · Erro de permissão de microfone é acionável.
- [ ] `PT-7.20-15` · **P1** · U6 · Botão de gravar acessível por teclado com estado "gravando" anunciado.
- [ ] `PT-7.20-16` · **P1** · U10 · Parar gravação sem transcrever não perde o áudio sem aviso.
- [ ] `PT-7.20-17` · **P1** · D3 · Botão gravar/parar com estados claros.
- [ ] `PT-7.20-18` · **P2** · D2 · Nível de áudio anima sem "tremer" o layout.
- [ ] `PT-7.20-19` · **P1** · D8 · Modais de catálogo e transcrição roláveis na janela mínima (960×640).

### 7.21 · Estúdio de Aplicativos

<sub>Específicos: 14 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.21-01` · **P1** · F1 · Gerar a partir da descrição cria app e estrutura (arquivos, campos, dados).
- [ ] `PT-7.21-02` · **P1** · F1 · Trocas de aba de estrutura mostram a tabela/lista correta.
- [ ] `PT-7.21-03` · **P0·GATE** · `Fila 69` · F1 · Exportar gera o pacote da plataforma escolhida; excluir confirma.
- [ ] `PT-7.21-04` · **P1** · F4 · Descrição vazia/curta demais bloqueia.
- [ ] `PT-7.21-05` · **P1** · F2 · Nenhum app gerado mostra vazio com CTA; erro de geração não apaga o anterior.
- [ ] `PT-7.21-06` · **P1** · F3 · App selecionado persiste após F5.
- [ ] `PT-7.21-07` · **P1** · F9 · Falha de geração por backend mostra mensagem e mantém a descrição.
- [ ] `PT-7.21-08` · **P1** · U3 · Geração com loading e preview atualizando quando pronto.
- [ ] `PT-7.21-09` · **P1** · U4 · Vazio explica o que a descrição precisa ter.
- [ ] `PT-7.21-10` · **P1** · U5 · Erro diz se foi modelo, permissão ou descrição.
- [ ] `PT-7.21-11` · **P1** · U10 · Trocar de app não perde a descrição digitada.
- [ ] `PT-7.21-12` · **P2** · D2 · Preview iframe não estoura o card.
- [ ] `PT-7.21-13` · **P1** · D9 · Tabelas de arquivos/campos/dados com overflow.
- [ ] `PT-7.21-14` · **P1** · D3 · Aba de estrutura ativa e contagens visíveis.

### 7.22 · Backend Studio

<sub>Específicos: 18 · no gate: 2 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.22-01` · **P0·GATE** · `Fila 42` · F1 · Entidades: inspecionar banco mostra tabelas, colunas e SQL; trocar tabela atualiza o schema.
- [ ] `PT-7.22-02` · **P1** · F1 · Executar SQL mostra resultado com colunas corretas e erros de sintaxe tratados.
- [ ] `PT-7.22-03` · **P1** · F1 · Aplicar rascunho DDL cria cópia do banco e nunca altera o original (aviso explícito).
- [ ] `PT-7.22-04` · **P1** · F1 · Rotas listam contratos (método, caminho, status) coerentes com o backend.
- [ ] `PT-7.22-05` · **P1** · F1 · Runtime mostra saúde, sidecar, métricas e diagnósticos do sandbox.
- [ ] `PT-7.22-06` · **P1** · F1 · Terminal do sandbox executa comando e mostra saída/erro.
- [ ] `PT-7.22-07` · **P1** · PF7 · Índice de símbolos do projeto via worker Python quando online; offline não quebra a aba.
- [ ] `PT-7.22-08` · **P1** · PF5 · Aplicar DDL sob lease ocupado mostra `writer_busy`/erro claro e não deixa banco pela metade.
- [ ] `PT-7.22-09` · **P1** · PF13 · A origem do banco permanece read-only; a cópia `draft_*.db` é descartável.
- [ ] `PT-7.22-10` · **P1** · F6 · SQL perigoso (DROP/DELETE) tem confirmação/aviso e respeita permissão.
- [ ] `PT-7.22-11` · **P1** · F9 · Banco ausente/sidecar offline mostram erro por card sem derrubar a página.
- [ ] `PT-7.22-12` · **P1** · U1 · Seção ativa e banco selecionado evidentes.
- [ ] `PT-7.22-13` · **P0·GATE** · `Fila 43` · U3 · Query em execução com loading e botão desabilitado.
- [ ] `PT-7.22-14` · **P1** · U5 · Erro de SQL mostra mensagem do banco + trecho relevante.
- [ ] `PT-7.22-15` · **P1** · U10 · Trocar de banco com SQL digitado avisa.
- [ ] `PT-7.22-16` · **P1** · D9 · Tabela de resultado com overflow horizontal e células formatadas.
- [ ] `PT-7.22-17` · **P1** · D6 · SQL longo em bloco com scroll, não estoura.
- [ ] `PT-7.22-18` · **P1** · D3 · Abas e cards de runtime com estado ok/erro/offline.

### 7.23 · Estúdio de Pacotes

<sub>Específicos: 14 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.23-01` · **P1** · F1 · Criar kit de marca adiciona na aba correta.
- [ ] `PT-7.23-02` · **P1** · F1 · Adicionar item (cor/fonte/asset) reflete no detalhe e na contagem.
- [ ] `PT-7.23-03` · **P1** · F1 · Exportar gera o pacote com os itens atuais.
- [ ] `PT-7.23-04` · **P1** · F5 · Excluir/arquivar kit confirma e move entre abas.
- [ ] `PT-7.23-05` · **P1** · F10 · Aba + busca filtram corretamente.
- [ ] `PT-7.23-06` · **P1** · F4 · HEX inválido e nome vazio são bloqueados.
- [ ] `PT-7.23-07` · **P1** · F3 · Itens do kit persistem após F5.
- [ ] `PT-7.23-08` · **P0·GATE** · `Fila 70` · U3 · Botão salvar/adicionar com loading.
- [ ] `PT-7.23-09` · **P1** · U4 · Vazio de aba com CTA de criar.
- [ ] `PT-7.23-10` · **P1** · U5 · Erro de exportação explica o destino/disco.
- [ ] `PT-7.23-11` · **P1** · U10 · Fechar modal com item preenchido pede confirmação.
- [ ] `PT-7.23-12` · **P1** · D3 · Swatch de cor com contraste do HEX.
- [ ] `PT-7.23-13` · **P1** · D9 · Lista de itens com colunas alinhadas.
- [ ] `PT-7.23-14` · **P1** · D8 · Modal de kit rola na janela mínima (960×640).

### 7.24 · Git & Repositórios

<sub>Específicos: 13 · no gate: 2 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.24-01` · **P1** · F1 · Selecionar projeto carrega commits corretos com data/autor.
- [ ] `PT-7.24-02` · **P1** · F1 · Importar repositório válido cria o artefato escolhido; inválido mostra erro.
- [ ] `PT-7.24-03` · **P0·GATE** · `Fila 40` · F1 · Checkpoint listado pode ser restaurado com confirmação.
- [ ] `PT-7.24-04` · **P1** · F10 · Trocar de aba mantém o projeto selecionado.
- [ ] `PT-7.24-05` · **P1** · F2 · Projeto sem Git mostra vazio, não erro.
- [ ] `PT-7.24-06` · **P1** · F9 · Repositório privado sem acesso mostra 401/403 claro.
- [ ] `PT-7.24-07` · **P1** · F5 · Restaurar checkpoint é destrutivo e avisa o que será sobrescrito.
- [ ] `PT-7.24-08` · **P0·GATE** · `Fila 41` · U3 · Importação com progresso e resultado.
- [ ] `PT-7.24-09` · **P1** · U4 · Sem projeto orienta a criar/abrir um em Projetos.
- [ ] `PT-7.24-10` · **P1** · U5 · Erro de clone diferencia URL, rede e autenticação.
- [ ] `PT-7.24-11` · **P1** · U10 · Restaurar checkpoint exige confirmação explícita.
- [ ] `PT-7.24-12` · **P1** · D9 · Lista de commits com hash/scroll horizontal correto.
- [ ] `PT-7.24-13` · **P1** · D6 · Mensagem de commit longa truncada.

### 7.25 · Configurações

<sub>Específicos: 99 · no gate: 4 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] **Shell (vale para todas as seções)**
- [ ] `PT-7.25-01` · **P1** · F1 · Trocar de seção carrega a página certa sem recarregar o app.
- [ ] `PT-7.25-02` · **P1** · F3 · A seção selecionada sobrevive a F5 (ou volta para "Geral" de forma consistente e documentada).
- [ ] `PT-7.25-03` · **P1** · F10 · A busca/navegação lateral encontra a seção certa.
- [ ] `PT-7.25-04` · **P1** · U1 · Seção ativa destacada; título no topo do conteúdo.
- [ ] `PT-7.25-05` · **P1** · U11 · Na janela mínima (960 px), o seletor de seção (`settings-section-mobile`) é funcional e substitui a navegação lateral.
- [ ] `PT-7.25-06` · **P2** · D2 · Conteúdo centralizado na largura máxima sem "esticar" no ultrawide.
- [ ] **Configurações · Geral**
- [ ] `PT-7.25-07` · **P0·GATE** · `Fila 29` · F1 · Alterar campos gerais salva e persiste após F5.
- [ ] `PT-7.25-08` · **P1** · F4 · Campo inválido é bloqueado com mensagem.
- [ ] `PT-7.25-09` · **P1** · U10 · Sair com alteração não salva avisa (ou há salvar explícito).
- [ ] `PT-7.25-10` · **P1** · D1 · Inputs e labels alinhados ao design system.
- [ ] **Perfil & Conta**
- [ ] `PT-7.25-11` · **P1** · F1 · Editar nome/avatar/e-mail salva.
- [ ] `PT-7.25-12` · **P1** · F1 · Troca de senha valida senha atual, confirmação e força mínima.
- [ ] `PT-7.25-13` · **P1** · F6 · Dados de conta não aparecem para outro usuário.
- [ ] `PT-7.25-14` · **P1** · U5 · Erro de senha atual incorreta é claro e não apaga os campos.
- [ ] `PT-7.25-15` · **P1** · D8 · Modal de confirmação de senha acessível.
- [ ] **Preferências**
- [ ] `PT-7.25-16` · **P0·GATE** · `Fila 30` · F1 · Tema (**Claro (Alabastro)**, **Escuro**, **Sistema**) aplica na hora e persiste.
- [ ] `PT-7.25-17` · **P1** · F1 · Modo de interação do agente (**Automático (Agente)**, **Interativo**, **Assistido**) salva.
- [ ] `PT-7.25-18` · **P1** · F1 · Toggle de armazenar histórico/artefatos respeita o valor salvo.
- [ ] `PT-7.25-19` · **P1** · D7 · Todas as combinações de tema mantêm contraste.
- [ ] `PT-7.25-20` · **P1** · U3 · Aplicação do tema sem "flash" de tela errada.
- [ ] **Atalhos & Comandos**
- [ ] `PT-7.25-21` · **P1** · F1 · Cada aba lista o conteúdo certo; atalho exibido realmente funciona no app.
- [ ] `PT-7.25-22` · **P1** · F10 · Busca/filtro da aba filtra corretamente.
- [ ] `PT-7.25-23` · **P1** · U6 · Presets e gatilhos podem ser aplicados por teclado.
- [ ] `PT-7.25-24` · **P1** · D9 · Tabela de atalhos com tecla legível (`Ctrl + K`).
- [ ] **Assistente & Live**
- [ ] `PT-7.25-25` · **P1** · F1 · Preferências de voz, microfone e ativação salvam e refletem no Modo Live.
- [ ] `PT-7.25-26` · **P1** · F4 · Dispositivo de microfone inexistente volta ao padrão sem quebrar.
- [ ] `PT-7.25-27` · **P1** · U5 · Erro de permissão de áudio explicado.
- [ ] `PT-7.25-28` · **P1** · D3 · Slider/toggle com estados corretos.
- [ ] **Agentes & API**
- [ ] `PT-7.25-29` · **P1** · F1 · Chaves/API do painel salvam, mascaram e podem ser testadas/removidas.
- [ ] `PT-7.25-30` · **P1** · F6 · Segredo nunca aparece completo após salvar.
- [ ] `PT-7.25-31` · **P1** · F5 · Remover chave pede confirmação.
- [ ] `PT-7.25-32` · **P1** · U3 · Teste de conexão com resultado ok/erro.
- [ ] **Hardware & Modelos**
- [ ] `PT-7.25-33` · **P1** · F1 · Métricas de hardware carregam e atualizam sem travar a aba.
- [ ] `PT-7.25-34` · **P1** · F2 · Sensor indisponível mostra `N/A` em vez de zero falso.
- [ ] `PT-7.25-35` · **P1** · F1 · Download/gerenciamento de modelo reflete progresso e conclusão.
- [ ] `PT-7.25-36` · **P1** · U3 · Progresso de download com cancelar.
- [ ] `PT-7.25-37` · **P1** · D3 · Gráficos/barras legíveis no tema escuro.
- [ ] **Chaves & Provedores**
- [ ] `PT-7.25-38` · **P1** · F1 · Adicionar/remover provedor e chave persiste.
- [ ] `PT-7.25-39` · **P1** · F6 · Chave mascarada; nunca logada.
- [ ] `PT-7.25-40` · **P1** · F4 · Chave vazia ou formato inválido bloqueada.
- [ ] `PT-7.25-41` · **P1** · U5 · Erro de provedor sem chave explica onde configurar.
- [ ] **Planos & Faturamento**
- [ ] `PT-7.25-42` · **P1** · F1 · Plano atual, uso e limites coerentes com a conta.
- [ ] `PT-7.25-43` · **P1** · F2 · Backend de billing offline não derruba a página.
- [ ] `PT-7.25-44` · **P1** · F6 · Dados de cobrança visíveis só ao dono.
- [ ] `PT-7.25-45` · **P1** · U5 · Ação indisponível no plano explica o porquê.
- [ ] **Segurança**
- [ ] `PT-7.25-46` · **P1** · F1 · Configurar segurança local/senha aplica e exige na próxima entrada.
- [ ] `PT-7.25-47` · **P1** · F5 · Desligar segurança exige senha/confirmação.
- [ ] `PT-7.25-48` · **P1** · F6 · Sessões ativas listadas e revogáveis.
- [ ] `PT-7.25-49` · **P1** · U5 · Senha fraca explicada com regra concreta.
- [ ] **Permissões & Privacidade**
- [ ] `PT-7.25-50` · **P1** · F1 · Toggles de permissão salvam e afetam o comportamento real.
- [ ] `PT-7.25-51` · **P1** · F6 · Negar permissão bloqueia a funcionalidade correspondente com aviso.
- [ ] `PT-7.25-52` · **P1** · U10 · Revogar acesso tem confirmação.
- [ ] `PT-7.25-53` · **P1** · D3 · Toggle ligado/desligado acessível (não só cor).
- [ ] **Uso do computador**
- [ ] `PT-7.25-54` · **P1** · F1 · Iniciar/encerrar automação de computador funciona e mostra estado.
- [ ] `PT-7.25-55` · **P1** · F6 · Requer permissão explícita; negar impede a ação.
- [ ] `PT-7.25-56` · **P1** · F9 · Sem o serviço, mostra erro e mantém a tela.
- [ ] `PT-7.25-57` · **P0·GATE** · `Fila 31` · U3 · Estado "controlado por IA" sempre visível e interrompível.
- [ ] **Canais de Notificação**
- [ ] `PT-7.25-58` · **P1** · F1 · Adicionar/remover canal (e-mail, webhook, etc.) persiste.
- [ ] `PT-7.25-59` · **P1** · F4 · Endpoint inválido é bloqueado.
- [ ] `PT-7.25-60` · **P1** · F1 · Enviar teste gera resultado por canal.
- [ ] `PT-7.25-61` · **P1** · F6 · Credenciais de canal são mascaradas.
- [ ] **Notificações & Alertas**
- [ ] `PT-7.25-62` · **P1** · F1 · Cada aba mostra só a categoria certa; marcar como lida move para Lidas.
- [ ] `PT-7.25-63` · **P1** · F1 · "Marcar todas" e limpar respeitam confirmação.
- [ ] `PT-7.25-64` · **P1** · F10 · Contadores das abas atualizam após marcar lida.
- [ ] `PT-7.25-65` · **P1** · U4 · Aba vazia explica que não há notificações da categoria.
- [ ] `PT-7.25-66` · **P1** · D3 · Badge de não lida distinto por texto/cor.
- [ ] **Armazenamento & Backups**
- [ ] `PT-7.25-67` · **P1** · F1 · Criar backup produz arquivo listado; restaurar exige confirmação.
- [ ] `PT-7.25-68` · **P1** · F5 · Excluir backup confirma.
- [ ] `PT-7.25-69` · **P1** · F9 · Backup com disco cheio mostra erro e não deixa arquivo corrompido.
- [ ] `PT-7.25-70` · **P1** · U3 · Progresso de backup/restauração.
- [ ] `PT-7.25-71` · **P1** · U10 · Restaurar avisa que dados atuais serão substituídos.
- [ ] **Auditoria & Logs**
- [ ] `PT-7.25-72` · **P1** · F1 · Eventos listados com data, ator e ação; filtros funcionam.
- [ ] `PT-7.25-73` · **P1** · F10 · Período + tipo + busca combinam.
- [ ] `PT-7.25-74` · **P1** · F1 · Exportar logs gera arquivo coerente com o filtro.
- [ ] `PT-7.25-75` · **P2** · U8 · Detalhe técnico disponível, mas resumo humano em primeiro plano.
- [ ] **Sobre & Atualizações**
- [ ] `PT-7.25-76` · **P1** · F1 · Versão exibida bate com o build; verificar atualização mostra resultado.
- [ ] `PT-7.25-77` · **P1** · F2 · Offline mostra "sem conexão", não erro cru.
- [ ] `PT-7.25-78` · **P1** · U5 · Atualização disponível explica como aplicar.
- [ ] **Servidor & Cérebro**
- [ ] `PT-7.25-79` · **P1** · F1 · Status do servidor e do cérebro carregam dados reais.
- [ ] `PT-7.25-80` · **P1** · F2 · Serviço offline mostra estado claro por serviço.
- [ ] `PT-7.25-81` · **P1** · F5 · Reiniciar/parar serviço pede confirmação.
- [ ] `PT-7.25-82` · **P1** · U10 · Ação de reinício avisa sobre indisponibilidade temporária.
- [ ] `PT-7.25-83` · **P0·GATE** · `Fila 32` · PF1/PF2 · Exibe a porta pública (Axum) e o fallback Express sem confundir o usuário.
- [ ] `PT-7.25-84` · **P1** · PF6 · Mostra worker Python (online/offline/token) e a fila de jobs.
- [ ] `PT-7.25-85` · **P1** · PF5 · Erro de lease (`writer_busy`/`stale_epoch`) aparece como estado recuperável, não como tela de erro genérica.
- [ ] **Arquitetura**
- [ ] `PT-7.25-86` · **P1** · F1 · Diagrama/estrutura reflete os componentes reais.
- [ ] `PT-7.25-87` · **P2** · D2 · Diagrama legível e com scroll na janela mínima (960 px).
- [ ] `PT-7.25-88` · **P2** · U8 · Termos técnicos explicados.
- [ ] **Monitoramento**
- [ ] `PT-7.25-89` · **P1** · F1 · Métricas carregam e atualizam; filtros de período funcionam.
- [ ] `PT-7.25-90` · **P1** · F2 · Backend de métricas offline não quebra a aba.
- [ ] `PT-7.25-91` · **P1** · D3 · Gráficos com contraste no tema escuro.
- [ ] **Relatórios & Métricas**
- [ ] `PT-7.25-92` · **P1** · F1 · Relatório de uso bate com os dados do período; exportação gera arquivo.
- [ ] `PT-7.25-93` · **P1** · F10 · Período + tipo filtram corretamente.
- [ ] `PT-7.25-94` · **P1** · U4 · Período sem dados mostra vazio, não zero enganoso.
- [ ] **Agendador & Automações**
- [ ] `PT-7.25-95` · **P1** · F1 · Criar job agenda e aparece na aba certa; pausar move para Inativos.
- [ ] `PT-7.25-96` · **P1** · F5 · Excluir job confirma.
- [ ] `PT-7.25-97` · **P1** · F4 · Expressão cron inválida bloqueia com explicação.
- [ ] `PT-7.25-98` · **P1** · F10 · Abas contam/filtram corretamente.
- [ ] `PT-7.25-99` · **P1** · F9 · Falha ao criar mantém os campos preenchidos.

### 7.26 · Ajuda & Guias

<sub>Específicos: 12 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.26-01` · **P1** · F1 · Buscar filtra tópicos; abrir um tópico mostra o conteúdo correto.
- [ ] `PT-7.26-02` · **P0·GATE** · `Fila 71` · F1 · Salvar/imprimir/compartilhar executa a ação (ou mostra fallback quando indisponível).
- [ ] `PT-7.26-03` · **P1** · F10 · Busca sem resultado mostra vazio próprio e "limpar".
- [ ] `PT-7.26-04` · **P1** · F3 · Tópico favoritado persiste.
- [ ] `PT-7.26-05` · **P1** · F9 · Falha de impressão/compartilhamento mostra erro sem quebrar.
- [ ] `PT-7.26-06` · **P1** · U1 · Busca é o primeiro elemento; artigo selecionado evidente.
- [ ] `PT-7.26-07` · **P1** · U4 · Vazio de busca sugere termo genérico.
- [ ] `PT-7.26-08` · **P2** · U8 · Conteúdo legível, com links internos funcionando.
- [ ] `PT-7.26-09` · **P1** · U10 · Compartilhar copia link e confirma.
- [ ] `PT-7.26-10` · **P1** · D6 · Código/tabelas no artigo com scroll próprio.
- [ ] `PT-7.26-11` · **P2** · D2 · Largura de leitura confortável em 1360 px e em 960 px.
- [ ] `PT-7.26-12` · **P1** · D3 · Bookmark salvo/não salvo distinguível.

### 7.27 · Biblioteca de Prompts

<sub>Específicos: 15 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.27-01` · **P1** · F1 · Criar prompt valida e aparece na lista; editar cria nova versão.
- [ ] `PT-7.27-02` · **P1** · F1 · Copiar prompt coloca o conteúdo certo no clipboard e confirma.
- [ ] `PT-7.27-03` · **P1** · F1 · Favoritar alterna e reflete no segmento Favoritos.
- [ ] `PT-7.27-04` · **P1** · F10 · Segmento + categoria + busca combinam corretamente.
- [ ] `PT-7.27-05` · **P1** · F5 · Excluir prompt confirma e remove.
- [ ] `PT-7.27-06` · **P1** · F4 · Título/conteúdo vazios bloqueiam; variáveis mal formadas são apontadas.
- [ ] `PT-7.27-07` · **P0·GATE** · `Fila 72` · F9 · Falha ao carregar mostra erro com retry; falha ao salvar mantém o editor.
- [ ] `PT-7.27-08` · **P1** · F3 · Versões listadas batem com o histórico e podem ser visualizadas.
- [ ] `PT-7.27-09` · **P1** · U3 · Copiado com feedback temporário.
- [ ] `PT-7.27-10` · **P1** · U4 · Vazio por segmento diferencia "nenhum favorito" de "biblioteca vazia".
- [ ] `PT-7.27-11` · **P1** · U5 · Erro de versão/conflito explica o que fazer.
- [ ] `PT-7.27-12` · **P1** · U10 · Fechar editor com alterações pede confirmação.
- [ ] `PT-7.27-13` · **P1** · D6 · Preview do prompt truncado com "abrir".
- [ ] `PT-7.27-14` · **P1** · D3 · Estrela de favorito com estado claro.
- [ ] `PT-7.27-15` · **P1** · D8 · Editor com rodapé fixo e corpo rolável.

### 7.28 · Comparar Modelos

<sub>Específicos: 12 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.28-01` · **P0·GATE** · `Fila 73` · F1 · Executar com prompt e dois modelos gera duas respostas no mesmo pedido.
- [ ] `PT-7.28-02` · **P1** · F1 · Copiar de cada lado copia a resposta daquele modelo.
- [ ] `PT-7.28-03` · **P1** · F4 · Prompt vazio bloqueia; mesmo modelo nos dois lados é permitido ou bloqueado com aviso (definir).
- [ ] `PT-7.28-04` · **P1** · F9 · Falha de um lado mostra erro naquele card e mantém o outro.
- [ ] `PT-7.28-05` · **P1** · F2 · Sem modelos disponíveis mostra estado vazio/configuração.
- [ ] `PT-7.28-06` · **P1** · U3 · Loading por lado, não só global.
- [ ] `PT-7.28-07` · **P1** · U5 · Erro por modelo identifica qual modelo falhou.
- [ ] `PT-7.28-08` · **P2** · U8 · Metadados (modelo usado, tempo) legíveis.
- [ ] `PT-7.28-09` · **P1** · U10 · Trocar de prompt não apaga resultados sem aviso.
- [ ] `PT-7.28-10` · **P2** · D2 · Dois cards equilibrados em 1280 px; empilham em 960 px.
- [ ] `PT-7.28-11` · **P1** · D6 · Código longo rola dentro do card.
- [ ] `PT-7.28-12` · **P1** · D3 · Lado esquerdo/direito visualmente distinguíveis sem depender só de cor.

### 7.29 · Workspace de Artefatos

<sub>Específicos: 13 · no gate: 1 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.29-01` · **P1** · F1 · Trocar de aba mostra o conteúdo certo do mesmo artefato.
- [ ] `PT-7.29-02` · **P1** · F1 · Copiar código copia o snippet atual e confirma.
- [ ] `PT-7.29-03` · **P0·GATE** · `Fila 74` · F1 · Enviar mensagem no chat lateral atualiza o artefato (se aplicável) ou responde de forma coerente.
- [ ] `PT-7.29-04` · **P1** · F4 · Mensagem vazia não envia.
- [ ] `PT-7.29-05` · **P1** · F9 · Falha do chat mostra erro e mantém o artefato.
- [ ] `PT-7.29-06` · **P1** · F3 · Aba selecionada e conteúdo persistem ao voltar.
- [ ] `PT-7.29-07` · **P1** · U3 · Copiado com feedback; chat com streaming.
- [ ] `PT-7.29-08` · **P1** · U4 · Visualização vazia explica o que é.
- [ ] `PT-7.29-09` · **P2** · U8 · Código com syntax highlight legível.
- [ ] `PT-7.29-10` · **P1** · U10 · Edição do documento não se perde ao trocar de aba.
- [ ] `PT-7.29-11` · **P2** · D2 · Split documento/chat equilibrado; o chat vira drawer na janela mínima (960 px).
- [ ] `PT-7.29-12` · **P1** · D6 · Código com scroll horizontal.
- [ ] `PT-7.29-13` · **P1** · D7 · Código legível no tema escuro.

### 7.30 · Orquestração multiagente e subagentes

<sub>Específicos: 21 · no gate: 4 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.30-01` · **P0·GATE** · `Fila 21` · F1 · Cada modo é acionável e resulta no número certo de inferências: `single` = 1; `sequential` = N em ordem; `parallel` = N concorrentes; `roundtable` = turnos; `deep_research` = passos encadeados.
- [ ] `PT-7.30-02` · **P1** · F1 · Menção `@agente` e nome próprio (≥ 3 caracteres) invocam o agente certo; o Maestro é pulado no casamento por nome.
- [ ] `PT-7.30-03` · **P1** · F1 · Sessão dedicada `agent_<role>`/`agent-<role>` fixa o dono da sessão e ele entra como primário.
- [ ] `PT-7.30-04` · **P1** · F1 · Secundários: no máximo 3, nunca o primário, e os pareceres entram no contexto da inferência principal.
- [ ] `PT-7.30-05` · **P0·GATE** · `Fila 22` · F1 · As 11 intenções do Maestro são reconhecidas e resolvidas por ele antes de delegar (ver 7.31).
- [ ] `PT-7.30-06` · **P1** · F1 · Delegação: o handoff incrementa a profundidade; no máximo, nova delegação é recusada com aviso; ao terminar, a profundidade volta ao valor anterior.
- [ ] `PT-7.30-07` · **P1** · F1 · Orçamento: `max_steps` (padrão 12), tokens e profundidade encerram a execução; avisos de convergência/esgotamento aparecem nos limiares.
- [ ] `PT-7.30-08` · **P1** · F1 · Recitação de progresso aparece em tarefa longa, reforça o objetivo e não duplica.
- [ ] `PT-7.30-09` · **P1** · F1 · Mesa Redonda: tema, participantes do catálogo (até 6, com fallback embutido), turnos, veredito e action items; sem runtime → 502 claro.
- [ ] `PT-7.30-10` · **P1** · F1 · Workflow com nó `agent` executa pelo runtime e grava `workflow_runs` + memória.
- [ ] `PT-7.30-11` · **P1** · F9 · Falha de um secundário não derruba o primário (ou segue a política declarada) e é visível.
- [ ] `PT-7.30-12` · **P1** · F6 · Agente fora do catálogo/permissão não é invocado.
- [ ] `PT-7.30-13` · **P0·GATE** · `Fila 23` · PF4 · Plano, passos e eventos SSE têm o mesmo contrato no Node e no Rust.
- [ ] `PT-7.30-14` · **P1** · PF5 · A escrita do turno/run sob lease não corrompe a sessão.
- [ ] `PT-7.30-15` · **P1** · U1 · Modo, agentes envolvidos e etapa atual são legíveis.
- [ ] `PT-7.30-16` · **P0·GATE** · `Fila 24` · U3 · Streaming por agente/etapa; parar cancela todos os trabalhos da aba.
- [ ] `PT-7.30-17` · **P1** · U5 · Erro de orçamento/profundidade explica o limite e o que fazer.
- [ ] `PT-7.30-18` · **P1** · U10 · Fechar a aba durante uma orquestração avisa antes de perder o trabalho.
- [ ] `PT-7.30-19` · **P1** · D3 · Badges de modo/agente com estado ativo, concluído e erro.
- [ ] `PT-7.30-20` · **P1** · D6 · Nomes longos de agente truncados sem esconder o papel.
- [ ] `PT-7.30-21` · **P1** · D9 · Turnos da Mesa Redonda legíveis e com autor identificado.

### 7.31 · Modo Live: intents, voz e interrupção

<sub>Específicos: 24 · no gate: 4 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.31-01` · **P0·GATE** · `Fila 25` · F1 · Cada uma das 11 intenções executa a ação certa e só a certa.
- [ ] `PT-7.31-02` · **P0·GATE** · `Fila 26` · F1 · Intenção desconhecida/ambígua vira conversa normal, sem quebrar a sessão.
- [ ] `PT-7.31-03` · **P1** · F1 · Navegação abre a página mapeada; aba desconhecida é ignorada e o texto continua.
- [ ] `PT-7.31-04` · **P1** · F1 · Pendência: pergunta o dado faltante, aceita a resposta, completa a ação e limpa; expira em 2 min/2 tentativas com mensagem.
- [ ] `PT-7.31-05` · **P1** · F1 · Notificação de intenção aparece, marca como lida e some.
- [ ] `PT-7.31-06` · **P1** · F1 · Barge-in interrompe fala/geração; `live.interrupted` para o áudio e o turno continua consistente.
- [ ] `PT-7.31-07` · **P1** · F1 · Wake word abre a sessão e envia o comando capturado uma única vez.
- [ ] `PT-7.31-08` · **P1** · F1 · VAD encerra o turno após a pausa configurada; espera máxima evita escuta infinita.
- [ ] `PT-7.31-09` · **P1** · F1 · PCM quando suportado; fallback Web Speech quando não.
- [ ] `PT-7.31-10` · **P1** · F1 · Mute/desmute reflete no nível e no log.
- [ ] `PT-7.31-11` · **P1** · F1 · Cartão de prévia de música passa por pendente → em execução → aprovado/rejeitado/erro.
- [ ] `PT-7.31-12` · **P1** · F4 · Microfone/câmera negados mostram erro específico e não derrubam a tela.
- [ ] `PT-7.31-13` · **P1** · F3 · Preferências (pausa do VAD, wake word, dispositivo) persistem.
- [ ] `PT-7.31-14` · **P1** · F9 · Queda do WebSocket reconecta ou mostra estado; sair não trava.
- [ ] `PT-7.31-15` · **P0·GATE** · `Fila 27` · PF6 · Worker de voz/transcrição offline mantém o texto e o fallback.
- [ ] `PT-7.31-16` · **P1** · U1 · Estado ouvindo/pensando/falando e a intenção reconhecida são visíveis.
- [ ] `PT-7.31-17` · **P0·GATE** · `Fila 28` · U3 · Feedback imediato ao falar, interromper, mutar e capturar.
- [ ] `PT-7.31-18` · **P1** · U5 · Erro de permissão diz como reabilitar no sistema (não "no navegador", já que é desktop).
- [ ] `PT-7.31-19` · **P1** · U6 · Interromper e sair acessíveis por teclado; Esc volta ao AI Studio.
- [ ] `PT-7.31-20` · **P1** · U10 · Rascunho e configurações abertas não se perdem.
- [ ] `PT-7.31-21` · **P1** · D3 · Orbe e botão de interromper com estados distinguíveis.
- [ ] `PT-7.31-22` · **P1** · D6 · Tooltips e logs não saem da janela.
- [ ] `PT-7.31-23` · **P1** · D7 · Orbe e textos legíveis nos dois temas.
- [ ] `PT-7.31-24` · **P1** · D8 · Painéis de logs/voz fecham por Esc e clique fora.

### 7.32 · Worker Python (RAG, voz, artefatos e jobs)

<sub>Específicos: 19 · no gate: 4 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.32-01` · **P0·GATE** · `Fila 09` · F1 · `GET /health` responde ok quando o worker está de pé.
- [ ] `PT-7.32-02` · **P1** · F1 · Ingestão e consulta RAG retornam resultado coerente com o documento; `source_ref`/`content` obrigatórios (422 quando faltam).
- [ ] `PT-7.32-03` · **P0·GATE** · `Fila 10` · F1 · `extract-facts` e `openclaw/sync` não corrompem o grafo/estado.
- [ ] `PT-7.32-04` · **P1** · F1 · Embeddings retornam vetores no formato esperado, com fallback determinístico quando o modelo ONNX não está disponível.
- [ ] `PT-7.32-05` · **P1** · F1 · TTS sintetiza quando há motor; sem motor → 503 com mensagem de fallback.
- [ ] `PT-7.32-06` · **P1** · F1 · Transcrição aceita áudio válido e rejeita formato inválido; semáforo cheio → 503 "tente novamente".
- [ ] `PT-7.32-07` · **P1** · F1 · `hardware/scan` retorna dados do host e não expõe segredos.
- [ ] `PT-7.32-08` · **P1** · F1 · `code/symbols` indexa o projeto confinado e respeita `max_files`.
- [ ] `PT-7.32-09` · **P1** · F1 · Cada gerador de artefato produz arquivo válido e abrível; `capabilities` reflete as bibliotecas instaladas; ausente → 503.
- [ ] `PT-7.32-10` · **P1** · F1 · Jobs: `POST /jobs` (202) → `GET /jobs/{id}` (queued/running/completed/failed, progresso e resultado/erro) → `GET /jobs/stats` atualiza contadores.
- [ ] `PT-7.32-11` · **P1** · F4 · Tipo de job inválido é rejeitado (`voice_transcribe`, `rag_ingest`, `code_symbols` são os aceitos).
- [ ] `PT-7.32-12` · **P1** · F6 · Chamada sem token ou com token errado → 401/403; nunca vaza conteúdo.
- [ ] `PT-7.32-13` · **P1** · F9 · Worker offline/timeout: o frontend degrada com aviso/fallback, sem tela branca.
- [ ] `PT-7.32-14` · **P1** · PF7 · Job longo não bloqueia a UI; sair da página e voltar mantém o status.
- [ ] `PT-7.32-15` · **P0·GATE** · `Fila 11` · U3 · `PythonRuntimeCard` mostra online/offline, capacidades e jobs em andamento.
- [ ] `PT-7.32-16` · **P0·GATE** · `Fila 12` · U5 · Erro diferencia token, biblioteca ausente, fila cheia e payload inválido.
- [ ] `PT-7.32-17` · **P1** · U4 · Sem worker, o card explica o que continua funcionando (fallbacks).
- [ ] `PT-7.32-18` · **P1** · D3 · Estados online/offline/ocupado com texto + cor.
- [ ] `PT-7.32-19` · **P1** · D9 · Tabela de jobs com status, progresso e horário alinhados.

### 7.33 · Shell desktop (Tauri)

<sub>Específicos: 21 · no gate: 4 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.33-01` · **P0·GATE** · `Fila 01` · PF8 · O app abre, carrega o frontend empacotado (`dist/`) e inicializa o backend na porta correta.
- [ ] `PT-7.33-02` · **P1** · PF9 · Fechar a janela esconde para a bandeja; "sair" encerra de verdade; segunda instância foca a existente.
- [ ] `PT-7.33-03` · **P0·GATE** · `Fila 02` · F1 · Bandeja: mostrar/ocultar, verificar atualização e sair funcionam.
- [ ] `PT-7.33-04` · **P1** · F1 · Spotlight: atalho global abre/fecha, URL sincronizada e foco correto.
- [ ] `PT-7.33-05` · **P1** · PF11 · Updater: verificar, baixar, instalar e reiniciar aplica a versão nova; pacote inválido é recusado; offline mostra erro.
- [ ] `PT-7.33-06` · **P0·GATE** · `Fila 03` · F1 · Notificação nativa aparece com permissão e clicar leva ao lugar certo.
- [ ] `PT-7.33-07` · **P1** · PF10 · Abrir arquivo/app permitido, revelar no Explorer, abrir arquivo validado e ler clipboard respeitam a allowlist; caminho fora da lista é negado com erro claro.
- [ ] `PT-7.33-08` · **P1** · F1 · Volume do sistema, teclas de mídia e ducking de áudio funcionam quando o sistema suporta.
- [ ] `PT-7.33-09` · **P1** · F1 · Manutenção (Windows): atualização com UAC, instalação via winget e bloqueio de estação mostram resultado/erro.
- [ ] `PT-7.33-10` · **P1** · F9 · Backend não inicia: a janela mostra estado de erro acionável, não tela branca.
- [ ] `PT-7.33-11` · **P1** · F6 · Capabilities/permissões impedem execução arbitrária de shell/comandos não declarados.
- [ ] `PT-7.33-12` · **P1** · PF14 · Nenhum segredo em log/console; CSP do WebView configurado.
- [ ] `PT-7.33-13` · **P1** · U1 · Tela inicial indica quando o backend está subindo.
- [ ] `PT-7.33-14` · **P0·GATE** · `Fila 04` · U3 · Loading de inicialização/atualização com progresso.
- [ ] `PT-7.33-15` · **P1** · U5 · Erros nativos traduzidos ("não foi possível abrir o arquivo", "permissão negada").
- [ ] `PT-7.33-16` · **P1** · U6 · Atalhos globais não capturam teclado dentro de campos de texto.
- [ ] `PT-7.33-17` · **P1** · U10 · Fechar durante operação crítica pede confirmação ou não perde dados.
- [ ] `PT-7.33-18` · **P1** · D3 · Estados do tray/update visíveis.
- [ ] `PT-7.33-19` · **P2** · D2 · Layout correto em 1360×860, 1024×768 e 960×640; high-DPI sem borrão.
- [ ] `PT-7.33-20` · **P1** · D7 · Tema claro/escuro do app não conflita com a barra de título nativa.
- [ ] `PT-7.33-21` · **P1** · D8 · Janelas/modal nativos com foco correto.

### 7.34 · Backend Rust/Axum e fallback Express

<sub>Específicos: 17 · no gate: 4 · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>

- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)
- [ ] `PT-7.34-01` · **P0·GATE** · `Fila 05` · PF1 · Requisições do frontend vão para o Axum público; não há chamada dupla a Axum + Express.
- [ ] `PT-7.34-02` · **P0·GATE** · `Fila 06` · PF2 · Domínio adiado no Rust cai no Express interno com o mesmo contrato e a mesma UX; o usuário não percebe a diferença.
- [ ] `PT-7.34-03` · **P1** · PF3 · Ligar/desligar cada flag produz o mesmo resultado observável (ou a diferença declarada é documentada e visível).
- [ ] `PT-7.34-04` · **P1** · PF4 · Contratos Node ↔ Rust: mesmos campos, status e formato de erro (usar os golden files e os scripts `contract:*`).
- [ ] `PT-7.34-05` · **P1** · PF5 · Escritas sob lease: concorrência não corrompe; lease ocupado → 503 `writer_busy`; epoch antigo → 409 `stale_epoch`; coordenador → 503 `writer_lease_error`; SQLite → 500.
- [ ] `PT-7.34-06` · **P1** · PF13 · SQLite WAL: dados sobrevivem ao reinício; backup/restore íntegros; banco ocupado não trava a UI.
- [ ] `PT-7.34-07` · **P0·GATE** · `Fila 07` · F1 · SSE do chat entrega `run_started`, `run_step`, `run_artifact`, `status`, `token`, `tool_output`, `meta`, `run_completed`, `done` e `error` em ordem; keepalive de logs (`: ping` a cada 20 s) não vaza lixo para a UI.
- [ ] `PT-7.34-08` · **P1** · F6 · Auth/sessão, cota/rate limit e Kill Switch são respeitados; 401/403/429 com mensagem clara.
- [ ] `PT-7.34-09` · **P1** · F9 · Headers grandes (`X-Calmon-Chat-Tasks`, `X-Calmon-Tasks-List`): ausente → 503 para o proxy cair no Express; inválido/acima do teto → 400; nunca truncar silenciosamente.
- [ ] `PT-7.34-10` · **P1** · F9 · Axum fora: a UI mostra erro acionável. Express fora: domínios adiados falham com mensagem clara. Ambos fora: sem tela branca.
- [ ] `PT-7.34-11` · **P1** · F9 · Provedor lento/timeout: stream falha com erro tratado e o turno não fica preso.
- [ ] `PT-7.34-12` · **P1** · PF14 · Logs não contêm prompt completo, chave ou token; erros internos não vazam stack para a UI.
- [ ] `PT-7.34-13` · **P0·GATE** · `Fila 08` · U5 · Mensagens distinguem "sem permissão", "limite atingido", "serviço ocupado" e "falha interna".
- [ ] `PT-7.34-14` · **P1** · U3 · Loading/streaming/retry visíveis em toda chamada longa.
- [ ] `PT-7.34-15` · **P1** · U4 · Modo degradado (Express/worker offline) é explicado, não escondido.
- [ ] `PT-7.34-16` · **P1** · D3 · Indicadores de backend/sidecar com estado textual e cor.
- [ ] `PT-7.34-17` · **P1** · D9 · Tabelas de logs/execuções com overflow e colunas alinhadas.

---

## 3. Critérios de saída

- [ ] 100% dos casos do Release Gate executados no app desktop (1360 e 960 px).
- [ ] Nenhum defeito **S0** ou **S1** aberto.
- [ ] Defeitos **S2** com plano/aceite registrado.
- [ ] Checks `PF` executados com as flags ligadas e desligadas, registrando a combinação.
- [ ] Os 5 modos de orquestração, as 11 intenções do Maestro, pendência expirada, worker offline e fallback Express cobertos.
- [ ] Acessibilidade mínima: teclado, contraste e leitor de tela nos fluxos P0.
- [ ] Evidência anexada em todos os casos executados.
- [ ] Reteste dos defeitos corrigidos registrado na planilha.

---

## 4. Registro de bugs

| Bug | Caso | Título | Severidade | Status | Evidência |
|---|---|---|---|---|---|
|  |  |  |  |  |  |

> Use a aba `Bugs` da planilha para o registro completo.
