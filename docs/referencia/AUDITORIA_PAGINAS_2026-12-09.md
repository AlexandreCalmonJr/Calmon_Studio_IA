# Auditoria de páginas — 09/12/2026

Tratativa: [PLANO_TRATATIVA_ERROS.md](PLANO_TRATATIVA_ERROS.md).

Escopo: 35 rotas de `src/router.ts`, em desktop (1440×900), tema claro.
Cada página foi aberta no navegador com captura de console, de respostas
`/api/` e do DOM.

## Como ler

- **API**: requisições a `/api/v1` que falharam (status ≥ 400) durante a carga.
- **Legado**: `<button class="btn ...">` visível. Meta: 0.
- **Estado**: OK quando carrega sem erro, sem legado e sem banner de bloqueio.

## Resultado geral

| Rota | Página | API | Legado | Estado |
| --- | --- | --- | --- | --- |
| `/overview` | Visão Geral | 0 falhas | 0 | OK |
| `/chat` | Chat e Conversas | 0 falhas | 0 | OK (ver achado 3) |
| `/tasks` | Tarefas | 0 falhas | 0 | OK (ver achado 6) |
| `/workflows` | Fluxos & Automações | 0 falhas | 0 | OK |
| `/agents` | Central de Agentes | 0 falhas | 0 | OK |
| `/skills` | Habilidades & Ferramentas | 0 falhas | 0 | OK |
| `/knowledge` | Base de Conhecimento | 0 falhas | 0 | OK |
| `/models` | Central de Modelos | 0 falhas | 0 | Layout (ver achado 2) |
| `/approvals` | Central de Aprovações | 0 falhas | 0 | Módulo sob demanda |
| `/security` | Segurança & Auditoria | 0 falhas | 0 | OK |
| `/advisor` | Diagnóstico de Hardware | 0 falhas | 0 | Módulo sob demanda |
| `/logs` | Logs do Servidor | 0 falhas | 0 | OK |
| `/usage` | Uso & Custos | 0 falhas | 0 | OK |
| `/store` | Loja Unificada | 0 falhas | 0 | Layout (ver achado 4) |
| `/backend-studio` | Backend Studio | 0 falhas | 0 | Módulo sob demanda |
| `/quality` | Qualidade & QA | 0 falhas | 0 | Módulo sob demanda |
| `/design` | Design Studio | 0 falhas | 0 | Módulo sob demanda |
| `/executive-report` | Relatório Executivo | 0 falhas | 0 | Módulo sob demanda |
| `/learning` | Central de Ajuda | 0 falhas | 0 | OK |
| `/remote` | Controle Remoto | 0 falhas | 0 | OK ("Offline" é estado) |
| `/settings` | Configurações | 0 falhas | 0 | OK |
| `/companion` | Voz, PWA & Companion | 0 falhas | 0 | Depende do sidecar |
| `/creative-studio` | Estúdio Criativo | 0 falhas | 0 | OK |
| `/app-builder` | Construtor de Apps | 0 falhas | 0 | Módulo sob demanda |
| `/github-import` | Importar do GitHub | 0 falhas | 0 | Módulo sob demanda |
| `/android-app` | App Mobile Android | 0 falhas | 0 | OK |
| `/brain-server` | Cérebros & Servidor | 0 falhas | 0 | OK |
| `/architecture` | Agente de Arquitetura | 0 falhas | 0 | OK |
| `/pack-studio` | Estúdio de Pacotes | 0 falhas | 0 | OK |
| `/studios` | Hub de Estúdios | 0 falhas | 0 | OK |
| `/operacoes` | Central de Operações | 0 falhas | 0 | OK |
| `/assistente` | Modo Assistente | 0 falhas | 0 | OK |
| `/office` | Escritório Isométrico | 0 falhas | 0 | OK |
| `/workspace` | Projetos & Biblioteca | 0 falhas | 0 | Módulo sob demanda |
| `/mobile-companion` | Companion Mobile | 0 falhas | 0 | OK |

Nenhuma página teve `pageerror`, tela branca ou rolagem horizontal.

## Achados

### 1. Escritas bloqueadas atrás de proxy (corrigido)

Antes: toda requisição de escrita autenticada por cookie devolvia 403 com
"Requisição bloqueada pela verificação de origem da sessão". Afetava
`POST/PUT/DELETE` em todas as páginas, não só Android e Cérebro.

Causa: o proxy de preview reescreve o cabeçalho `Host` para o IP interno
(`10.90.24.81:3000`), então a origem pública não casava com a lista montada a
partir de `Host`.

Correção em `server/state/authSessionManager.ts`:
- a lista de origens passa a ler também `x-forwarded-host`;
- o token double-submit (`calmon_csrf` + `X-CSRF-Token`) passa a ser a
  verificação obrigatória, com a origem presente servindo de apoio.

Depois da correção: `POST /api/v1/android-app/preview` responde 200 e o banner
vermelho desaparece.

### 2. `/models` — cabeçalho comprimido

O título "Modelos & Provedores de IA" e o texto de introdução ficam numa coluna
de ~130px, ao lado das abas. O texto quebra a cada duas palavras. Precisa de
`flex-wrap` ou de largura mínima no bloco de título.

### 3. `/chat` — provedor de IA indisponível

O envio chega ao servidor (sem 403 depois da correção), mas a inferência para
em "Não foi possível executar no modelo local (calmon-ia:latest) via Ollama".
O Ollama não está instalado neste ambiente e não há chave de provedor. A tela
mostra a bolha genérica e o replay com o detalhe, então o erro é legível.

### 4. `/store` — cartões com título cortado e ações coladas

- Títulos longos ("Desenvolvimento Full-St…", "Segurança, Auditoria & …")
  truncam cedo na grade de 2 colunas.
- No cartão de Segurança o botão "Instalar Segurança, Auditoria & Governança"
  encosta em "Detalhes", sem espaço.

### 5. Sidecar Python ausente

`npm run sidecar:check` diz que o ambiente virtual não existe. O `server.ts`
tenta subir `uvicorn` e falha com `No module named uvicorn`.
Consequência: voz, companion e partes do cérebro ficam em estado "offline".

### 6. `/tasks` — modos vazios iguais

Com 0 tarefas, Lista, Quadro e Tabela mostram o mesmo texto de vazio. A troca de
modo funciona (o botão ativo muda), mas não há esqueleto próprio de quadro ou
de tabela. É aceitável, mas vale decidir.

### 7. "Módulo sob demanda"

9 rotas exibem esse cartão em vez do conteúdo: `approvals`, `advisor`,
`backend-studio`, `quality`, `design`, `executive-report`, `app-builder`,
`github-import` e `workspace`. Precisa confirmar se é o esperado neste ambiente
ou se falta uma flag de módulo.

## Interações testadas

- `/tasks`: troca entre Hub, Lista, Quadro e Tabela.
- `/agents`: "Meus Agentes" e "Modo Schema".
- `/skills`: filtros por domínio.
- `/chat`: "Novo" abre o modal e `Esc` fecha.
- `/chat`: envio de mensagem chega ao servidor (para no provedor).
- `/android-app`: `POST` de prévia responde 200.

## O que não foi coberto

- Tema escuro e tamanhos de tela menores (a decisão anterior foi desktop).
- Fluxos que gravam dados de negócio (instalar pacote, apagar agente).
- Mobile companion real e app Android em dispositivo.
