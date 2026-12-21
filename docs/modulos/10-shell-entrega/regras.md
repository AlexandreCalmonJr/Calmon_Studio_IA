# Shell & Entrega · Regras

ID: `RN-SHL-<n>`. Fontes: `DESIGN_SYSTEM_CONTRACT.md`, `PLANO_FRONTEND_V4.md` e `.opencode/agents/frontend.md`. Atualizado 2026-12-21.

## UI & código

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-SHL-001 | Só tokens: sem cor literal, `!important` ou `style={{}}` de layout | Componente com cor hardcoded → `lint:tokens`/`lint:css` falham | `src/styles/`, componentes | `npm run lint:css`, `npm run lint:tokens` | implementada · testada |
| RN-SHL-002 | Limites de tamanho: componente ≤ ~200 linhas, arquivo ≤ ~300, hook ≤ ~120; um componente por arquivo, export nomeado, sem `any` | Arquivo acima do limite/`any` → revisão recusa | `src/components/ui`, `src/features` | `npm run typecheck` + revisão | implementada · parcial (não automatizada) |
| RN-SHL-003 | Zero regra de negócio no cliente | Cálculo de permissão/quota no React → recusado | todo `src/` | revisão + `contract` de API | implementada · parcial |
| RN-SHL-004 | Acessibilidade em todo interativo: foco visível, label, teclado, contraste AA | Componente sem label/foco → `lint:a11y` falha | `src/**/*.tsx` | `npm run lint:a11y` | implementada · testada |
| RN-SHL-005 | Toda chamada de API passa por cliente tipado | `fetch` ad-hoc em componente → recusado | `src/services/api/*` | revisão | implementada · parcial |
| RN-SHL-006 | Tailwind v4 só no frontend novo; CSS Modules no legado | Misturar os dois no mesmo arquivo → recusado | `frontend-server/`, `src/` | revisão | implementada · parcial |
| RN-SHL-007 | `appBus` é o barramento tipado | Evento ad-hoc entre features → recusado | `src/shared/state/appBus.ts` | revisão | implementada · parcial |
| RN-SHL-008 | Nenhum segredo em `localStorage` | Chave/token em claro no navegador → recusado | `src/services/security` | `secureVaultCrypto` + revisão | implementada · testada |

## Entrega & migração

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-SHL-009 | Frontend novo só substitui o antigo com paridade aprovada | Rota nova sem gate de paridade → não aposenta a antiga | `PLANO_FRONTEND_V4.md` | revisão | implementada · parcial |
| RN-SHL-010 | Build é reprodutível | Lockfile divergente/build quebrado → gate falha | `package.json`, `vite.config.ts` | `npm run build`, `npm run build:server` | implementada · parcial |
| RN-SHL-011 | Shell desktop: Electron hoje, Tauri alvo | Empacotar sem contrato do shell → recusado | `electron/`, `src-tauri/` | E2E Electron | implementada · parcial |
| RN-SHL-012 | Mobile: Capacitor sai; app real entra | Nova rota mobile no shell Capacitor → desencorajada | `android/`, `capacitor.config.ts` | revisão | decisão pendente |

## Dívidas expostas

- Só 001, 004 e 008 são automatizadas; o resto depende de revisão humana.
- RN-SHL-012 ainda não tem decisão técnica (Tauri mobile × nativo).
