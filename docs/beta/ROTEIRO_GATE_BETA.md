# Roteiro de execução do gate de beta

> Acompanha [`GATE_BETA.md`](./GATE_BETA.md) · Guia do usuário: [`GUIA_BETA.md`](./GUIA_BETA.md)
> Tempo estimado: **60–90 min** numa máquina limpa.
> Legenda de status: `[x]` passou · `[!]` falhou · `[-]` N/A/bloqueado.

---

## 0. Preparação (10 min)

- [ ] Instalador recebido e SHA-256 conferido.
- [ ] Conta de teste criada (não use a sua conta principal nem dados reais).
- [ ] Chave de provedor de teste com limite baixo **ou** modelo local rodando.
- [ ] Headset conectado (para o caso 20).
- [ ] Pasta para prints/vídeos criada.
- [ ] Planilha `PLANO_EXECUCAO.xlsx` aberta na aba `Beta_Gate`.
- [ ] Se já existir uma instalação anterior: backup da pasta de dados feito.

> Faça em máquina limpa (sem Node/Python/Git). Se não tiver uma, faça pelo menos com usuário comum e antivírus ligado.

---

## 1. `PT-7.33-01` · Abrir o app

**Objetivo:** o app abre de verdade, com a UI empacotada e o backend no ar.
**Pré-condição:** instalador executado com sucesso.

1. Abra o Calmon Studio pelo menu Iniciar.
2. Observe a janela: tamanho inicial, título e conteúdo.
3. Aguarde até a tela principal ficar utilizável.
4. Vá em Configurações → **Servidor & Cérebro** (ou Backend Studio → Runtime) e confira o status.
5. Feche e abra de novo.

**Esperado**
- Janela abre (padrão ~1360×860) sem tela branca.
- Backend indicado como online; porta pública `3000`.
- Abrir de novo funciona.

**Evidência:** print da janela + print do status do backend.
**Se falhar:** anote a mensagem exata; verifique WebView2 e portas ocupadas.

---

## 2. `PT-7.33-03` · Fechar, bandeja e sair

**Objetivo:** fechar a janela não mata o app; sair mata.

1. Clique no **X** da janela.
2. Veja se ele sumiu ou ficou na bandeja do sistema.
3. Abra pela bandeja.
4. Na bandeja, procure **verificar atualização**.
5. Use **sair** para encerrar.
6. Abra de novo pelo menu Iniciar.

**Esperado**
- X esconde para a bandeja; o ícone abre de volta.
- "Sair" encerra de verdade (confira no Gerenciador de Tarefas).
- Reabrir abre uma única instância.

**Evidência:** print do menu da bandeja + Gerenciador de Tarefas após sair.
**Nota:** o updater está desligado neste beta; se "verificar atualização" não existir, marque `[-]` e anote.

---

## 3. `PT-7.33-14` · Tela de inicialização

**Objetivo:** o carregamento é perceptível e não trava.

1. Abra o app do zero (fechado de verdade).
2. Observe o que aparece antes da tela principal.
3. Cronometre até ficar utilizável.

**Esperado:** algum estado de carregamento (splash/progresso), sem spinner infinito nem tela branca; transição para o app.
**Evidência:** print/vídeo + tempo até pronto.
**Se falhar:** anote se travou, ficou branco ou pediu algo.

---

## 4. `PT-7.34-01` · Frontend → Axum

**Objetivo:** o frontend conversa com a API pública (Axum `:3000`), não direto com o Express interno.
**Pré-condição:** técnico, se possível.

1. Abra uma tela que carrega dados (Visão Geral ou Configurações → Servidor & Cérebro).
2. Confirme na tela que o backend público está em `:3000`.
3. Faça uma ação que chame a API (ex.: carregar a Visão Geral, enviar uma mensagem).
4. Se tiver acesso ao log, procure a requisição e a porta.

**Esperado:** resposta normal, Axum atendendo, sem chamada dupla.
**Evidência:** print do status + trecho do log (se técnico).
**Se não souber:** marque `[-]` com "não verifiquei a porta".

---

## 5. `PT-7.34-02` · Fallback Express

**Objetivo:** domínios que ainda estão no Express respondem de forma invisível.

1. Navegue pelas telas que costuma usar (chat, projetos, arquivos, configurações, escritório).
2. Observe se alguma mostra erro de proxy, 502 ou "backend indisponível".
3. Anote as que funcionaram e as que falharam.

**Esperado:** todas as telas normais funcionam; o usuário não percebe quem respondeu.
**Evidência:** lista de telas com ok/falha.
**Se falhar:** anote a tela e a mensagem.

---

## 6. `PT-7.34-07` · Streaming do chat

**Objetivo:** a resposta chega em pedaços, em ordem, sem duplicar.

1. No AI Studio, envie um pedido que gere resposta longa (ex.: "Explique em 5 parágrafos o que é um banco SQLite em WAL").
2. Observe a resposta aparecendo aos poucos.
3. Durante a geração, veja se há indicador de etapa/agente.
4. No final, confira o texto inteiro.
5. Repita e use **parar** no meio.
6. Use **tentar de novo**.

**Esperado:** texto incremental sem duplicação, ordem correta, parar interrompe, regenerar refaz.
**Evidência:** vídeo curto ou print do antes/depois.
**Se falhar:** anote se travou, duplicou ou sumiu.

---

## 7. `PT-7.32-01` · Worker no ar

**Objetivo:** o worker Python responde.

1. Abra a tela onde o status do worker aparece (Backend Studio → Runtime ou Estúdio de Mídias).
2. Confira se está **online**.
3. (Técnico) Em um terminal: `curl http://127.0.0.1:8001/health`.

**Esperado:** status online e `health` respondendo ok.
**Evidência:** print do status + saída do curl (se técnico).
**Se falhar:** anote a mensagem ("offline", 401, 503...).

---

## 8. `PT-7.32-15` · Status do worker na UI

**Objetivo:** o cartão do worker é compreensível.

1. Abra a tela com o `PythonRuntimeCard`.
2. Veja o que ele mostra: online/offline, capacidades, jobs.
3. Se houver job rodando, veja se ele aparece.

**Esperado:** estado claro, legível, com texto e cor; sem número enganoso.
**Evidência:** print do cartão.

---

## 9. `PT-7.01-01` · Entrar

1. Abra o app e vá para a tela de entrada.
2. Tente com campos vazios.
3. Tente com senha errada.
4. Tente com as credenciais corretas.

**Esperado**
- Vazio: bloqueia com mensagem no campo.
- Errado: erro genérico ("usuário ou senha inválidos"), sem dizer qual campo.
- Correto: entra no app; os campos não se perdem ao errar.

**Evidência:** prints dos três estados.

---

## 10. `PT-7.01-08` · Primeiro uso

**Objetivo:** um amigo leigo entende o que fazer.

1. Como usuário novo, abra o app.
2. Veja os primeiros textos e botões.
3. Responda: é claro se você deve entrar, criar conta ou passar pelo setup?
4. Anote qualquer termo técnico que não entendeu.

**Esperado:** ação principal óbvia em até 5 segundos.
**Evidência:** print + uma frase da sua impressão.

---

## 11. `PT-7.02-01` · Wizard até o Studio

1. Abra o app no primeiro uso e percorra o assistente.
2. Preencha o que for obrigatório; tente avançar vazio para ver a validação.
3. Conclua.
4. Feche e abra de novo.

**Esperado:** concluir leva ao AI Studio; o wizard não reabre depois; campo obrigatório bloqueia com mensagem.
**Evidência:** print da última etapa + tela final + reabertura.

---

## 12. `PT-7.03-01` · Primeira conversa

1. AI Studio → nova conversa.
2. Envie "Olá".
3. Veja a mensagem do usuário e a resposta.
4. Observe o título da aba.
5. Feche e abra o app; a conversa voltou? (extra)

**Esperado:** resposta em streaming; título vira trecho do prompt; sem erro no console.
**Evidência:** print da conversa.

---

## 13. `PT-7.06-01` · Criar projeto

1. Projetos → novo projeto.
2. Preencha nome/tipo.
3. Crie.
4. Veja o detalhe aberto e o projeto na lista.

**Esperado:** projeto criado, detalhe aberto, lista atualizada.
**Evidência:** print do modal + lista.

---

## 14. `PT-7.07-01` · Salvar arquivo

1. Arquivos → IDE.
2. Selecione um projeto.
3. Abra um arquivo de teste (ou crie `teste-beta.md`).
4. Edite o conteúdo.
5. Ctrl+S.
6. Feche a aba e reabra o arquivo.

**Esperado:** indicador de salvando → salvo; conteúdo persistido após reabrir.
**Evidência:** print antes/depois + conteúdo reaberto.

---

## 15. `PT-7.09-01` · Aprovar/rejeitar

1. Gere um pedido de aprovação (peça ao chat uma ação sensível ou use um pendente).
2. Aprove um pedido.
3. Rejeite outro.
4. Confira a lista.

**Esperado:** decisão registrada, lista atualiza, ação aprovada executável quando permitido.
**Evidência:** print das decisões.
**Se não houver pedido:** marque `[-]` (bloqueado) e explique.

---

## 16. `PT-7.14-01` · Enviar documento

1. Conhecimento → Documentos.
2. Envie um `.md` ou `.txt` curto (sem dados pessoais).
3. Veja o grupo/aba em que ele aparece.
4. Pesquise pelo nome.
5. Tente enviar um formato inválido.

**Esperado:** válido indexa; inválido é rejeitado com mensagem clara.
**Evidência:** print do documento listado + erro do inválido.

---

## 17. `PT-7.25-16` · Tema

1. Configurações → Preferências.
2. Alterne Claro → Escuro → Sistema.
3. Feche e abra o app.

**Esperado:** muda na hora, sem flash errado, e persiste após reabrir.
**Evidência:** prints dos temas.

---

## 18. `PT-7.25-29` · Chave de provedor

**Use uma chave de teste com limite baixo. Nunca envie a chave no feedback.**

1. Configurações → Chaves & Provedores.
2. Adicione a chave.
3. Veja como ela aparece (mascarada).
4. Use "testar" se existir.
5. Remova e confirme.

**Esperado:** salva, mascarada, teste com resultado, remoção com confirmação.
**Evidência:** print **da chave mascarada** (nunca completa).

---

## 19. `PT-7.25-67` · Backup/restauração

**Faça somente com dados de teste.**

1. Configurações → Armazenamento & Backups.
2. Crie um backup.
3. Veja o arquivo na lista.
4. Clique em restaurar e **cancele** na confirmação.
5. (Opcional) Confirme a restauração com dados descartáveis.

**Esperado:** backup listado; restaurar exige confirmação; cancelar não altera nada.
**Evidência:** print da lista + diálogo de confirmação.

---

## 20. `PT-7.04-01` · Live por texto

**Use headset.**

1. Abra o Modo Live.
2. Se pedir microfone, decida a permissão.
3. Digite uma mensagem (não fale).
4. Envie e aguarde o turno.
5. Use interromper.

**Esperado:** o turno inicia, a resposta aparece e interromper encerra sem travar.
**Evidência:** print do estado + anotação do dispositivo de áudio.
**Se falhar:** anote se foi permissão, áudio ou rede.

---

## 21. Fechamento

- [ ] Preencha Status e Evidência dos 20 casos na aba `Beta_Gate`.
- [ ] Classifique cada falha (S0–S4) na aba `Bugs`.
- [ ] Envie o feedback pelo `TEMPLATE_FEEDBACK.md`, sem dados sensíveis.
- [ ] Se houve S0/S1: pare o beta e avise antes de convidar mais gente.
