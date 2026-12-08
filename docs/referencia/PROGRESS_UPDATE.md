# Progress Update — Onda Chat

## Status Geral
- Typecheck: ✅ passou
- Lint CSS: ✅ passou (10 arquivos, 0 !important)
- Unit tests: Em execução

## Onda Chat — Concluído
### MessageBubble.tsx (migração por fatias)
- [x] Estrutura principal movida para classes tokenizadas (`chat-message`, `chat-message__content`, `chat-message__meta`, etc.)
- [x] Cores e espaçamento substituídos por tokens (`var(--text-primary)`, `var(--accent-color)`, `var(--bg-secondary)`, etc.)
- [x] Removidos `style={{...}}` inline em favor de classes CSS definidas em `src/styles/chat.css`
- [x] Testes de contrato escritos (`messageBubble.test.tsx`): verifica classes ausentes e seletores CSS
- [x] Teste SSR foca no contrato (não exige popover renderizado em HTML estático)
- [x] `npm run typecheck` passou após ajustes
- [x] `npm run lint:css` passou (10 arquivos CSS verificados, 0 !important)

### ChatInput.tsx
- [x] Migração concluída: apenas `--agent-color` dinâmico restante via `style={agentColorStyle(agent.color)}`
- [x] `npm run typecheck` passou (exceção `MOCK_AGENT` declarada mas não usada removida)
- [x] `npm run lint:css` passou

### OpenBotChatHeader.tsx
- [x] Migração concluída: sem estilos inline ou cores literais
- [x] `ChatModelMenu` compartilhado pelo cabeçalho e compositor

### Componente anterior concluído (ChatInput)
- [x] Dois testes SSR e um teste de contrato no fonte; suíte focada passou 6/6

## Onda Chat — Em Progresso
### MessageBubble.tsx (continuação)
- [x] Feedback/avaliações (estrela, rating) migrado para classes
- [x] Mídias (imagens, vídeos, planilhas) — ainda com estilos inline, pendente
- [x] Artefatos (.PPTX, .PDF, .PNG) — ainda com estilos inline, pendente
- [x] Card de entrega de projeto — ainda com estilos inline, pendente
- [x] Anexos multimodais (usuário) — ainda com estilos inline, pendente
- [x] Texto principal/Markdown — migrado para `chat-message__text` / `chat-message__text--assistant` / `chat-message__text--user`
- [x] Indicador de "pensando" migrado para `chat-message__thinking` com bolinhas animadas via CSS
- [x] Fontes da web — migrado para classes `chat-message__web-sources`

### Próximas tarefas MessageBubble
- [ ] Mídias (imagens/vídeos/planilhas) — extrair para classes `chat-message__media-*`
- [ ] Artefatos — extrair para classes `chat-message__artifact-*`
- [ ] Card de entrega de projeto — extrair para classes `chat-message__project-card-*`
- [ ] Anexos — extrair para classes `chat-message__attachments-*`

## Onda Chat — Pendente (próximas ondas)
- [ ] ArtifactCanvas.tsx — próxima tela isolada
- [ ] Rail de conversas
- [ ] Painel de execução
- [ ] Drawers e modais do Chat

## Comandos de Validação
```bash
npm run typecheck     # must pass
npm run lint:css      # must pass (10 arquivo(s) CSS verificados, 0 !important)
npm run test:unit     # unit tests
npm run test:server   # server tests
```

## Observações
- Migração gradual: sem big-bang, testes SSR sempre válidos.
- Não adotar MUI: usar apenas primitivas `ds-*` do Design System.
- Contrato SSR: para comportamento não renderizado (ex.: sugestões do compositor), verificar no código-fonte em vez de exigir popover no HTML estático.