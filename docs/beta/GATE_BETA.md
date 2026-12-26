# Gate de beta — 20 casos

> Kit de beta para amigos · produto desktop (Tauri 2) · modo local. Use junto com `GUIA_BETA.md`.
>
> Legenda: `[ ]` pendente · `[x]` passou · `[!]` falhou · `[-]` N/A/bloqueado

## Antes de começar

- [ ] Instalador baixado e SHA-256 conferido.
- [ ] Backup da pasta de dados feito (se já havia usado uma versão anterior).
- [ ] Modelo/provedor configurado (chave própria ou modelo local).
- [ ] WebView2 presente (Windows 10) e o app abre.

## Fila de execução

1. [ ] `PT-7.33-01` · 7.33 · **Abrir o app** · PF8 · O app abre, carrega o frontend empacotado (`dist/`) e inicializa o backend na porta correta.
2. [ ] `PT-7.33-03` · 7.33 · **Fechar/bandeja/sair** · F1 · Bandeja: mostrar/ocultar, verificar atualização e sair funcionam.
3. [ ] `PT-7.33-14` · 7.33 · **Tela de inicialização** · U3 · Loading de inicialização/atualização com progresso.
4. [ ] `PT-7.34-01` · 7.34 · **Frontend → Axum** · PF1 · Requisições do frontend vão para o Axum público; não há chamada dupla a Axum + Express.
5. [ ] `PT-7.34-02` · 7.34 · **Fallback Express** · PF2 · Domínio adiado no Rust cai no Express interno com o mesmo contrato e a mesma UX; o usuário não percebe a diferença.
6. [ ] `PT-7.34-07` · 7.34 · **Streaming do chat** · F1 · SSE do chat entrega `run_started`, `run_step`, `run_artifact`, `status`, `token`, `tool_output`, `meta`, `run_completed`, `done` e `error` em ordem; keepalive de logs (`: ping` a cada 20 s) não vaza lixo para a UI.
7. [ ] `PT-7.32-01` · 7.32 · **Worker no ar** · F1 · `GET /health` responde ok quando o worker está de pé.
8. [ ] `PT-7.32-15` · 7.32 · **Status do worker** · U3 · `PythonRuntimeCard` mostra online/offline, capacidades e jobs em andamento.
9. [ ] `PT-7.01-01` · 7.1 · **Entrar** · F1 · Login com credenciais válidas abre o app; inválidas mostram erro sem vazar qual campo errou.
10. [ ] `PT-7.01-08` · 7.1 · **Primeiro uso** · U1 · Fica claro o que fazer no primeiro uso (login vs. criar conta/primeiro setup).
11. [ ] `PT-7.02-01` · 7.2 · **Wizard até o Studio** · F1 · Concluir todas as etapas leva ao AI Studio sem reabrir o wizard.
12. [ ] `PT-7.03-01` · 7.3 · **Primeira conversa** · F1 · Enviar mensagem cria mensagem do usuário + resposta do assistente em streaming; título da aba vira trecho do primeiro prompt.
13. [ ] `PT-7.06-01` · 7.6 · **Criar projeto** · F1 · Criar projeto pelo modal adiciona na lista e abre o detalhe.
14. [ ] `PT-7.07-01` · 7.7 · **Salvar arquivo** · F1 · Abrir arquivo pela árvore cria aba; editar e salvar persiste no backend.
15. [ ] `PT-7.09-01` · 7.9 · **Aprovar/rejeitar** · F1 · Aprovar e rejeitar registram decisão e atualizam a lista.
16. [ ] `PT-7.14-01` · 7.14 · **Enviar documento** · F1 · Upload de arquivo de texto indexa e aparece no grupo certo; formatos suportados são aceitos e os demais rejeitados.
17. [ ] `PT-7.25-16` · 7.25 · **Tema** · F1 · Tema (**Claro (Alabastro)**, **Escuro**, **Sistema**) aplica na hora e persiste.
18. [ ] `PT-7.25-29` · 7.25 · **Chave de provedor** · F1 · Chaves/API do painel salvam, mascaram e podem ser testadas/removidas.
19. [ ] `PT-7.25-67` · 7.25 · **Backup/restauração** · F1 · Criar backup produz arquivo listado; restaurar exige confirmação.
20. [ ] `PT-7.04-01` · 7.4 · **Live por texto** · F1 · Enviar texto inicia um turno do assistente; interromper encerra o turno.

## Se falhar

- Pare no primeiro `[!]` que impeça continuar e registre o caso.
- Tire print, copie a mensagem exata e informe a versão do app e o Windows.
- Envie pelo `TEMPLATE_FEEDBACK.md` (bug). Não inclua dados sensíveis.
