# Segunda onda — primitivas de IA no kit

**Status:** planejado · executar depois das frentes "AI Studio conversation-first" e "navegação/densidade".

Referências pesquisadas: AI Elements (Vercel) e assistant-ui.

## Componentes a criar em `src/components/ui/ai/`

| Componente | Responsabilidade | Usado em |
|---|---|---|
| `Composer` | Entrada multilinha com anexos, voz, chip de modelo, enviar/parar | AI Studio, HUD |
| `Message` | Papéis (usuário/assistente/sistema), cursor de streaming, metadados de tokens/custo | AI Studio |
| `Reasoning` | Bloco recolhível do raciocínio com shimmer | AI Studio |
| `ToolCard` | Ferramenta executada: nome, status (executando/ok/erro), entrada/saída recolhíveis | AI Studio, Agents |
| `Sources` + `InlineCitation` | Painel de fontes e citação clicável no texto | RAG, web search |
| `ApprovalCard` | Confirmação humano-no-loop para ação destrutiva | Aprovações |
| `BranchSwitcher` | Navegação entre ramos de mensagem | AI Studio |
| `SuggestionChips` | Sugestões do estado vazio | AI Studio |
| `PresenceOrb` | Identidade do assistente com estados (ouvindo/pensando/falando/erro) | HUD, topbar |
| `ContextMeter` | Uso do contexto/janela de tokens | Composer |
| `ModelChip` | Modelo ativo (local/online) com troca rápida | Composer, HUD |
| `Shimmer` | Animação sutil de carregamento/streaming | vários |
| `PlanList` | Plano do agente com etapas e estado | Agents, AI Studio |
| `MicSelector` + `Transcription` | Escolha de microfone e transcrição ao vivo | HUD de voz |

## Requisitos de aceite

- CSS Modules colocalizados + tokens; zero cores literais e zero `style={{}}` novo.
- Acessibilidade: foco visível, `aria-live` para streaming, labels em ícones, contraste AA.
- Testes SSR/unitários por componente; specs Playwright de a11y/responsivo verdes.
- Integração real nas telas (não componentes órfãos).
- Laranja somente em estado ativo/destaque (regra do contrato §12).

## Ordem sugerida

1. `Shimmer`, `PresenceOrb`, `ModelChip`, `ContextMeter`
2. `Reasoning`, `ToolCard`, `Sources`, `InlineCitation`
3. `Composer`, `Message`, `BranchSwitcher`, `SuggestionChips`
4. `ApprovalCard`, `PlanList`, `MicSelector`, `Transcription`
