# Provedores e ferramentas (tool calling)

> **Atualizado em:** 11/12/2026
> **Origem:** F6-A do [plano de tratativa](../arquivo/PLANO_TRATATIVA_ASSISTENTE_2026-12-11.md).

## Matriz atual

| Provedor | Suporte a tools | Efeito |
| --- | --- | --- |
| `gemini` | `native` | O modelo recebe as declarações do Control Plane e pode executar ações. |
| `anthropic` | `native` | Loop de `tool_use`/`tool_result`; exige `ASSISTANT_EXTERNAL_TOOLS=1`. |
| `openai`, `deepseek`, `nvidia`, `groq`, `openrouter`, `xai`, `custom` | `native` | Loop de `tool_calls` (protocolo OpenAI-compatible); exige `ASSISTANT_EXTERNAL_TOOLS=1`. |
| `ollama` | `none` | Responde apenas em texto (modelo local). |

A fonte única é `server/providers/providerCapabilities.ts`
(`PROVIDER_TOOL_SUPPORT`, `providerSupportsTools`).

## Como isso afeta a resposta

- A instrução do sistema só diz que o assistente pode usar ferramentas quando
  `toolsEnabled` for verdadeiro.
- O resultado do turno informa `toolsEnabled` e `toolsUnavailableReason`
  (`provider_not_tool_capable`). Isso permite a UI dizer que o provedor atual
  não executa ações do Studio, sem fingir execução.
- O evento `assistant.tool_unavailable` é registrado no log do servidor.

## F6-B — paridade nos provedores externos

Implementado atrás da flag `ASSISTANT_EXTERNAL_TOOLS` (default `0`):

- O gateway monta as mesmas ferramentas em JSON Schema
  (`neutralDeclarations` em `server/control-plane/assistantTools.ts`).
- `runExternalProviderChat` faz até 4 rodadas de tool call. A última rodada vai
  sem ferramentas, para o modelo ser obrigado a responder em texto.
- A execução continua no `toolGateway`: schema, política, aprovação, undo e
  auditoria são os mesmos do Gemini. O LLM nunca executa direto.
- `capabilities` de autoelevação (`kill_switch`, `set_autonomy`, `update_tools`)
  continuam fora do catálogo do modelo.
- Argumento de ferramenta inválido vira `{}`, sem derrubar o turno.
- Texto bruto de tool call continua fora da resposta exibida ao usuário.

Para ligar, defina `ASSISTANT_EXTERNAL_TOOLS=1` e reinicie o servidor. Sem a
flag, o provedor externo responde apenas em texto e o evento
`assistant.tool_unavailable` registra `tools_disabled_by_flag`.
