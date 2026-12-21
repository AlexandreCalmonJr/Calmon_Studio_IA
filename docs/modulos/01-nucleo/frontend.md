# Núcleo · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | Entrada e sessão do usuário (login/cadastro) e base de configuração/perfil no cliente. |
| **Dono / arquivos** | `src/features/auth/{AuthGate,AuthLoginScreen,authStyles}.tsx`; `src/services/api/{client,profile,system}.ts` (partes de auth/sessão); `src/services/security/{localSecurity,secureVaultCrypto,accountScope,firebase}.ts`. No frontend novo (`frontend-server/`), o shell de sessão equivalente. |
| **Entradas/saídas** | Telas de login/cadastro/Google, guarda de sessão, cofre local do navegador (Web Crypto AES-GCM), escopo de conta e perfil do usuário. |
| **Depende de / é consumido por** | API do Núcleo / consumido pelo módulo 10 (Shell). |
| **Evidência de pronto** | `AuthLoginScreen.test.tsx`; `npm run typecheck`; `npm run lint:a11y`. |
| **Status** | `migrando` para o frontend 4.0, com o antigo ainda em produção · 2026-12-21 |

## Notas

- Regra de cliente: nenhuma decisão de permissão acontece aqui; o cliente só reflete o que o servidor decide.
- O cofre do navegador guarda apenas metadados criptografados (`secureVaultCrypto`); chave em claro nunca entra em `localStorage`.
- O Sentinel (tela de segurança) é do módulo 9a, não do Núcleo.
