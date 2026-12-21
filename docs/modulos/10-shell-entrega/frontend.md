# Shell & Entrega · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | UI compartilhada, design system, frontend novo e shells. |
| **Dono / arquivos** | `src/shared/` (layout, navegação, common, estado `appBus`); `src/styles/` (tokens, temas, módulos CSS); `src/components/ui/` (primitivas `ds-*`); `src/router.ts`; `frontend-server/` (frontend 4.0); `electron/`; `android/` (Capacitor, a sair); `index.html`. |
| **Entradas/saídas** | Shell da aplicação, navegação, design system e empacotamento web. |
| **Depende de / é consumido por** | Todas as APIs dos módulos / ninguém. |
| **Evidência de pronto** | `npm run typecheck`; `npm run lint`; `npm run build`; `npm run test:e2e:desktop`. |
| **Status** | `migrando` · dois frontends convivem (estrangler) · 2026-12-21 |

## Notas

- `frontend-server/` é o frontend 4.0 (Tailwind v4, 179 arquivos); `src/` é o legado (CSS puro + tokens).
- O shell mobile hoje é Capacitor; o alvo é app real.
- `src/services/api/*` concentra os clientes de API: candidato a migrar para junto de cada feature.
