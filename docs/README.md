# Documentação do Calmon Studio IA

Mapa do que existe em `docs/` e do que é fonte de verdade.

| Pasta / arquivo | O que é | Fonte de verdade? |
|---|---|---|
| [`modulos/`](./modulos/README.md) | Mapa dos 14 módulos, fichas-mãe, regras de negócio (`RN-*`) e subfichas por superfície | **Sim**, para arquitetura modular |
| [`referencia/`](./referencia/) | ADRs (004–018), `backend-map/`, `ARCHITECTURE.md`, contrato de design system, `security_spec.md` e planos ainda vivos | **Sim**, para decisões de arquitetura |
| [`referencia/integracoes/`](./referencia/integracoes/README.md) | Tutoriais de conexão de cada integração (Google/Gmail/Drive/Calendar, GitHub, Slack, Notion, Outlook, Figma, Hugging Face) | **Sim**, para configurar credenciais e OAuth |
| [`referencia/backend-map/`](./referencia/backend-map/00-visao-geral.md) | Documentação viva dos runtimes Node, Rust e Python | **Sim**, para o estado da migração |
| [`guias/`](./guias/) | Instalação, release, runbook operacional, rotação de segredos e segurança/admin | **Sim**, para operação |
| [`documentacao/`](./documentacao/README.md) | Visão por camada da versão 3.2.0 | Visão geral; não substitui `referencia/` |
| [`arquivo/`](./arquivo/) | Histórico: auditorias e planos já concluídos ou superados | Não |
| [`openapi/`](./openapi/node.json) | OpenAPI do backend Node | **Gerado** |
| `index.html`, `app.js`, `styles.css` | Site público de download | Site |

## Regras

1. Documento novo vai para `referencia/` se ainda vale como decisão ou estado vivo; para `arquivo/` quando concluído ou superado.
2. Não duplicar: cada assunto tem um único documento dono, e os outros apontam para ele.
3. Números de rota, teste e cobertura vêm dos scripts `contract:*`, nunca digitados à mão.
4. `docs/modulos/` é a fonte do conceito modular; `docs/referencia/backend-map/` é a fonte do estado dos runtimes.

## Por onde começar

- Entender o sistema: [`referencia/ARCHITECTURE.md`](./referencia/ARCHITECTURE.md) e [`modulos/README.md`](./modulos/README.md).
- Entender o futuro: [`referencia/ADR-018-VISAO-SISTEMA.md`](./referencia/ADR-018-VISAO-SISTEMA.md).
- Entender a migração atual: [`referencia/backend-map/00-visao-geral.md`](./referencia/backend-map/00-visao-geral.md).
