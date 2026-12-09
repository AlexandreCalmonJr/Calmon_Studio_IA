# Plano de tratativa de erros — 09/12/2026

Base: [auditoria de páginas](AUDITORIA_PAGINAS_2026-12-09.md).
Meta: fechar os erros conhecidos em 3 ondas, do bloqueio ao polimento.

## Regras

- Prioridade: **P0** quebra função, **P1** quebra leitura ou layout, **P2**
  inconsistência visível, **P3** prevenção de regressão.
- Cada item só fecha com: correção aplicada, uma verificação executada e
  critério de aceite conferido.
- Uma onda por vez. Nada de misturar correção de layout com mudança de
  segurança no mesmo commit.

## Resumo das ondas

| Onda | Tema | Itens | Depende de |
| --- | --- | --- | --- |
| 1 | Destravar escrita e ambiente | P0.1, P0.2, P0.3 | — |
| 2 | Layout das páginas citadas | P1.1, P1.2 | — |
| 3 | Consistência e regressão | P2.1, P2.2, P3.1, P3.2 | ondas 1 e 2 |

---

## Onda 1 — destravar escrita e ambiente

### P0.1 Verificação de origem da sessão (feito)

- **Problema:** toda escrita autenticada devolvia 403 atrás de proxy.
- **Causa:** o proxy reescreve `Host`; a lista de origens nascia só de `Host`.
- **Ação feita:** `server/state/authSessionManager.ts` lê `x-forwarded-host` e
  exige o token double-submit.
- **Falta:** teste de regressão (ver P3.1) e commit.
- **Aceite:** `POST` autenticado atrás do proxy de preview responde 2xx.

### P0.2 Provedor de IA ausente (bloqueado)

- **Problema:** o chat envia a mensagem, mas a inferência para com
  "Provedor de IA indisponível". Nenhum modelo responde.
- **Causa:** o Ollama não está instalado e não há chave de provedor no cofre.
- **Estado:** tentativa de instalar o Ollama falhou. O container roda com
  `no_new_privileges`, então `sudo` não funciona, e `/usr/local` é só de
  leitura. Os downloads `ollama.com/download/*` e o release do GitHub
  devolvem 404 neste ambiente.
- **Ação:** cadastrar uma chave em Configurações → Provedores & API Keys.
  Sem isso, este item fica parado.
- **Aceite:** uma mensagem no `/chat` recebe resposta de texto do modelo.
- **Arquivos:** `src/features/settings/sections/ModelsAndBehaviorSection.tsx`,
  `server/providers/`.
- **Risco:** sem provedor, agentes, fluxos e tarefas ficam sem execução real.

### P0.3 Sidecar Python (feito)

- **Problema:** voz e companion ficam "offline".
- **Causa:** ambiente virtual ausente; `uvicorn` não instalado.
- **Ação feita:** `npm run sidecar:install` criou o `.venv` e instalou
  FastAPI/uvicorn. O supervisor subiu o worker em `127.0.0.1:8001`.
- **Verificação:** `/health` responde `online` (versão 2.1.0) e `/companion`,
  `/remote` não mostram mais estado de serviço indisponível.
- **Pendente:** perfil `full` (chromadb e sentence-transformers) fica para
  quando a busca vetorial for necessária.
- **Arquivos:** `scripts/sidecar-install.mjs`, `server/python_sidecar/`.

---

## Onda 2 — layout

### P1.1 `/models` — cabeçalho comprimido (feito)

- **Problema:** título e subtítulo ficam em ~130px e quebram a cada palavra.
- **Causa:** `PageHeader` recebe três abas em `actions`; o bloco de título
  encolhe sem largura mínima.
- **Ação feita:** `.calmon-page-header__main` em `features.css` ganhou
  `min-width: min(320px, 100%)` e `flex: 1 1 320px`. Com espaço curto, o bloco
  de ações desce para a linha seguinte.
- **Arquivos:** `src/styles/features.css`, `src/shared/layout/PageHeader.tsx`.
- **Verificação:** título em 1 linha, bloco de texto com 659px. `/tasks` (507px)
  e `/agents` (946px) seguem sem quebra nem rolagem horizontal.
- **Aceite:** conferido.

### P1.2 `/store` — cartões (feito)

- **Problema 1:** títulos longos cortam cedo na grade de 2 colunas.
- **Problema 2:** o botão "Instalar Segurança, Auditoria & Governança" encosta
  em "Detalhes", sem espaço.
- **Causa:** título com `ellipsis` sem largura mínima; linha de ações sem `gap`
  suficiente e sem quebra.
- **Ação feita:** título com `-webkit-line-clamp: 2`, e o botão principal do
  cartão com `white-space: normal` + `text-align: left` para o rótulo longo
  quebrar dentro do próprio botão.
- **Arquivos:** `src/styles/features.css` (cartão de pacote).
- **Verificação:** os 4 títulos medem 2 linhas sem corte; botão e "Detalhes"
  ficam separados pelo `gap` de 8px.
- **Aceite:** conferido.

---

## Onda 3 — consistência e regressão

### P2.1 `/tasks` — vazio por modo (feito)

- **Problema:** Lista, Quadro e Tabela mostram o mesmo texto vazio.
- **Ação feita:** texto e ícone próprios por modo (`Lista`, `Quadro vazio`,
  `Tabela vazia`) em `TaskManagerView.tsx`.
- **Arquivos:** `src/features/tasks/TaskManagerView.tsx`.
- **Verificação:** `taskManagerView.test.tsx` passa; `npm run lint` exit 0.
- **Aceite:** conferido.

### P2.2 "Módulo sob demanda" — conferir o caminho de liberação (feito)

- **Situação:** 9 rotas bloqueadas por pacote não instalado. Isso é o desenho
  esperado, não um defeito.
- **Ação feita:** teste no navegador com `/approvals`: cartão bloqueado,
  botão `Instalar Segurança, Auditoria & Governança` instala o pacote e a tela
  `Centro de Aprovações` abre sem recarregar manualmente.
- **Arquivos:** `src/App.tsx` (cartão `calmon-locked-module-card`),
  `src/features/store/PackStoreView.tsx`.
- **Verificação:** fluxo completo validado no navegador de preview.
- **Aceite:** conferido. Nenhum defeito encontrado; não virou P0.

### P3.1 Teste da verificação de origem (feito)

- **Ação feita:** `server/security/csrfOriginGuard.test.ts` com três casos:
  origem igual ao `Host`, origem pública com `x-forwarded-host`, e token
  errado.
- **Verificação:** `npx tsx --test server/security/csrfOriginGuard.test.ts`:
  3 pass, 0 fail.
- **Aceite:** conferido (dois primeiros passam; o terceiro falha).

### P3.2 Varredura automática das rotas (feito)

- **Ação feita:** `scripts/audit-pages.mjs` criado e registrado em
  `npm run audit:pages`. Abre as 35 rotas, coleta API ≥ 400, `pageerror`,
  `button.btn` legado e banner de bloqueio.
- **Verificação:** executado em navegador Playwright na nuvem: 35/35 rotas
  passaram (sem API ≥ 400, `pageerror`, `.btn` legado ou banner de bloqueio).
  O seletor de banner foi refinado para `[role="alert"]` para não marcar texto
  antigo do chat como falha. `node --check` e `npm run lint` passam.
- **Aceite:** conferido.

---

## Fora deste plano

- Tema escuro e telas pequenas: cobertura separada.
- Erro antigo gravado no histórico do chat ("Requisição bloqueada"): é registro
  de uma tentativa anterior. Sem ação.
- Mobile companion em aparelho real e APK Android.

## Ordem de execução

1. P0.2 ou P0.3 (depende do acesso a modelo ou a rede).
2. P1.1 e P1.2, com uma captura antes e depois.
3. P3.1 e P3.2, para travar a regressão.
4. P2.1 e P2.2.
