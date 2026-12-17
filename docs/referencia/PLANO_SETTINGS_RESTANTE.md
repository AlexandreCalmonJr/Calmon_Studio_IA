# Plano — portar o restante de Configurações para o frontend novo

Alvo: `frontend-server/` (`SettingsPage.tsx` + um painel por entrada, kit em `components/ui/`, dados em `lib/`).
Regra: um assunto por entrada de Configurações; nada de duplicar campo entre abas; sem mudar contrato de API.

## Ordem e escopo

### 1. Sobre & Atualizações (mais barato)
- **Objetivo**: versão atual, checagem de atualização e informações da plataforma.
- **Backend**: `GET /system/update-check`; versão do app (`package.json`).
- **Novo**: entrada "Sobre & Atualizações" + `AboutUpdatesPanel` (versão, resultado do check com estados loading/erro/disponível).
- **Aceite**: mostra versão real; update-check com erro não quebra a página; badge quando há atualização.

### 2. Segurança Local
- **Objetivo**: definir PIN/credencial local, bloquear e desbloquear o cofre.
- **Backend**: `GET /auth/local-security`, `POST /auth/local-security/setup`, `POST /auth/local-security/unlock`; estado do cofre via `/security/sentinel`.
- **Novo**: seção no painel Segurança existente (`SecurityKeysPanel`): setup (senha/PIN com confirmação), bloqueio e desbloqueio.
- **Aceite**: PIN nunca aparece em texto depois de salvo; lock/unlock refletem no badge do cofre; erro do backend exibido inline.

### 3. Celular & Mobile
- **Objetivo**: parear o celular por código (QR se houver lib) e abrir o projeto Android.
- **Backend**: `/mobile/pair` (pairing engine), rota `/mobile-companion` já existente.
- **Novo**: entrada "Celular & Mobile" + `MobilePanel` (gerar código, expiração, passo a passo).
- **Aceite**: código gerado visível e copiável; expiração exibida; nenhuma credencial persistida no navegador.

### 4. Servidor & Cérebro
- **Objetivo**: diagnóstico read-only do runtime.
- **Backend**: `GET /system/health`, `/system/resources`, `/system/sidecar`, `/system/onboarding`; MCP via rotas do cérebro.
- **Novo**: entrada "Servidor & Cérebro" + `ServerPanel` (componentes de saúde, sidecar, workers Python, MCP).
- **Aceite**: nenhuma escrita; estados de indisponibilidade explícitos (sem números fictícios).

### 5. Arquitetura e Uso do computador (por último)
- **Arquitetura**: análise estrutural do projeto (endpoint pesado) — rodar sob demanda com estado de progresso.
- **Uso do computador**: permissões de computer use por agente (`/agents` PUT) com confirmação explícita.
- **Aceite**: ação pesada só por clique; permissões exigem confirmação e deixam trilha.

## Critérios de conclusão
- `npm run build` no `frontend-server` verde e `typecheck` do repo verde.
- Smoke Playwright por página nova (padrão usado nas páginas já portadas).
- Nenhuma duplicação entre abas; `INTEGRATIONS_CATALOG`/menus atualizados quando um item mudar de lugar.
