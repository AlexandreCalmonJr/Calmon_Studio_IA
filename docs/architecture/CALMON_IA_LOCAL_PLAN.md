# Plano — Calmon IA local e pessoal

**Data:** 2027-01-02  
**Objetivo:** transformar o Calmon IA no assistente pessoal do aplicativo, com modelo local embutido, memória por usuário e acesso controlado às funções do Calmon Studio IA.

## 1. Conceito

O Calmon IA é o assistente principal do aplicativo. Ele não é um dos 44 especialistas. Ele conversa com o usuário, lembra o contexto, entende os intents do Modo Live e aciona agentes, ferramentas e páginas do app.

O modelo local é o cérebro padrão. Se o usuário configurar um provedor externo, o Calmon IA continua com a mesma identidade e passa a usar o modelo escolhido para tarefas mais difíceis.

## 2. Princípios

- **Offline primeiro:** conversa curta, voz, diagnóstico, navegação e administração básica funcionam sem internet.
- **Uma identidade, vários modelos:** a pessoa do Calmon IA fica em um `SOUL` curto; o modelo é substituível.
- **Contexto por partes:** não carregar todos os agentes e arquivos no prompt. Buscar só o necessário.
- **Ações pelo backend:** o modelo sugere; o Rust valida permissões e executa ferramentas.
- **Confirmação antes de mudar algo:** salvar, excluir, instalar ou alterar configuração pede confirmação.
- **Memória local e separada por usuário:** dados do assistente ficam no SQLite do app.

## 3. Arquitetura proposta

```text
frontend-server (chat, Modo Live, tela do Calmon IA)
        │
        ▼
Rust / Axum
  ├─ sessão e permissões
  ├─ memória e perfil do usuário
  ├─ intents e ferramentas permitidas
  ├─ catálogo dos 44 agentes
  └─ resolvedor de modelos
        │
        ├── Python Worker
        │     ├─ llama.cpp (modelo local GGUF)
        │     ├─ STT local
        │     └─ TTS local
        │
        └── provedores externos opcionais (Ollama, NVIDIA etc.)
```

Componentes novos principais:

1. **Perfil `calmon_ia`:** identidade, prompt curto, regras de resposta e modo de confirmação.
2. **Motor local:** `llama.cpp` no Worker Python, sem exigir Ollama.
3. **Modelo padrão:** instruct pequeno quantizado em Q4, entre 0,5B e 1,5B parâmetros.
4. **Gerenciador do modelo:** baixar, verificar hash, testar, remover e mostrar uso de CPU/RAM.
5. **Memória do Calmon:** fatos, preferências, projetos e histórico resumido, por usuário.
6. **Roteador local:** regras determinísticas primeiro; modelo local como fallback para intents ambíguos.
7. **Ferramentas do app:** catálogo fechado com validação no Rust e confirmação para ações de escrita.

## 4. O que o Calmon IA faz

- Conversa pessoal curta e respostas objetivas.
- Resumo de status, logs, projetos e tarefas.
- Ajuda para usar o app e explicar erros.
- Navegação e intents do Modo Live.
- Escolha de agente e delegação de tarefas.
- Extração de dados simples, títulos, tags e listas.
- Tradução, revisão e reescrita de textos curtos.
- Administração segura: consultar configurações e sugerir mudanças.

## 5. O que fica fora do modelo pequeno

- Programação complexa, arquitetura e depuração profunda.
- Documentos longos e raciocínio longo.
- Geração de imagem, áudio e vídeo.
- Execução direta de comandos, shell ou ações destrutivas.

Para esses casos, o Calmon IA chama um agente especialista ou um modelo maior configurado pelo usuário.

## 6. Identidade e memória

### `SOUL` curto

Guardar em `SOUL` apenas:

- Quem é o Calmon IA.
- Tom de voz e limite de resposta.
- Como pedir confirmação.
- Como dizer que não sabe.
- Como encaminhar para um especialista.

Regras de segurança, permissões e formato de ferramentas ficam no código Rust, fora do prompt.

### Memória em camadas

- **Perfil:** nome, preferências, idioma e estilo de resposta.
- **Contexto ativo:** projeto, página, tarefa e agente em uso.
- **Memória durável:** fatos aprovados pelo usuário, com data e origem.
- **Histórico resumido:** últimos turnos e resumos antigos.

O usuário pode ver, editar e apagar a memória pela interface.

## 7. Modelo local e troca de provedor

- O Worker expõe um perfil local fixo, por exemplo `calmon_ia_local`.
- O resolvedor de modelos já existente escolhe o modelo local por padrão quando disponível.
- Se o usuário configurar outro provedor, a UI permite escolher o modelo do Calmon IA.
- O download do modelo é opcional e separado do instalador.
- O modelo é verificado por tamanho e hash antes de ativar.
- Se o modelo local falhar, o Calmon IA responde com erro claro e oferece trocar de provedor.

## 8. Modo Live e intents

Fluxo:

1. STT local transforma a fala em texto.
2. Regras locais reconhecem intents conhecidos de navegação e comandos.
3. Se não reconhecer, o modelo local classifica usando uma lista fechada de intents.
4. O Rust valida permissões, parâmetros e allowlist.
5. A ação é executada; o TTS local fala a resposta curta.

O modelo nunca executa ações diretamente. Ele só devolve um intent e parâmetros em JSON validado.

## 9. Segurança

- Sessão obrigatória e escopo por usuário.
- Lista fechada de ferramentas e intents.
- Sem shell, sem comandos livres e sem acesso amplo a arquivos.
- Ações de escrita exigem confirmação explícita.
- Segredos e chaves nunca entram no prompt.
- Log de auditoria para ações executadas.
- Limite de tamanho de entrada, saída e tempo de resposta.

## 10. Fases

| Fase | Entrega | Critério de aceite |
|---|---|---|
| 0 | `SOUL`, perfil e contrato de ferramentas | Documento e schema revisados |
| 1 | Motor `llama.cpp` no Worker | Resposta local via endpoint de teste, sem internet |
| 2 | Provedor `calmon_ia_local` no chat | Chat normal responde usando o modelo local |
| 3 | Memória e perfil do usuário | Salvar, listar e apagar memória por usuário |
| 4 | Intents locais no Modo Live | Regras primeiro; fallback do modelo validado pelo Rust |
| 5 | Tela de gerenciamento do modelo | Baixar, testar, remover e ver uso |
| 6 | Testes e empacotamento | Testes focados, build release, pacote sem modelo opcional |

## 11. Riscos e limites

- Modelo pequeno erra detalhes; tarefas importantes precisam de agente ou modelo maior.
- Máquinas sem AVX2 ou com pouca RAM podem ficar lentas.
- O instalador não deve ficar grande; o modelo ideal é baixado sob demanda.
- A licença do modelo precisa ser verificada antes de distribuir.
- Respostas longas atrapalham o Modo Live; limitar a uma ou duas frases.
- O modelo local não substitui STT e TTS, que continuam no Worker.

## 12. Próximo passo recomendado

Implementar a Fase 0 e a Fase 1: criar o `SOUL` do Calmon IA, o contrato fechado de intents e ferramentas, e provar uma resposta local no Worker antes de ligar o chat e o Modo Live.
