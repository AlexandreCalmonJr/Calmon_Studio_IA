# Núcleo · Regras de negócio

Regras extraídas do código e dos testes existentes em 2026-12-21. ID estável: `RN-NUC-<n>`. Nenhuma regra é inventada: cada uma cita onde está e o que a prova.

**Status:** `testada` · `prova parcial` · `sem prova` · `paridade` (Node e Rust)

---

## Sessão & identidade

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-NUC-001 | Sessão expira em 24 h | Cookie `calmon_session` com idade > `SESSION_TTL_MS` (86 400 000 ms) → 401 e cookie limpo | `server/state/authSessionManager.ts` | `authSessionSecurity.test.ts` | implementada · prova parcial |
| RN-NUC-002 | Cookie de sessão é `HttpOnly`; `SameSite=Lax` em HTTP, `None; Secure; Partitioned` em HTTPS; `Max-Age=86400` | Login/logout → `Set-Cookie` com esses atributos | `authSessionManager.ts` | — | implementada · sem prova |
| RN-NUC-003 | CSRF double-submit | Método mutável → exige cookie `calmon_csrf` + header `X-CSRF-Token` iguais, e origem válida | `authSessionManager.ts`, `server/security/csrfOriginGuard.ts` | `csrfOriginGuard.test.ts` | implementada · testada |
| RN-NUC-004 | Token admin default é proibido | `CALMON_ADMIN_TOKEN` não definido → token default rejeitado | `authSessionManager.ts` | `authSessionSecurity.test.ts` | implementada · testada |
| RN-NUC-005 | Escopo de dono | Toda leitura/escrita de recurso → filtrada por `ownerUserId` da sessão | `server/state/serverState.ts`, repositórios de `server/brain/repos/` | `ownerScope.test.ts`, `workspaceOwnerScope.test.ts` | implementada · testada |

## Cofre & criptografia

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-NUC-006 | Cofre usa AES-256-GCM | Envelope `v1:<iv>:<tag>:<ciphertext>` (base64), IV de 12 B aleatório, tag de 16 B, chave derivada com prefixo `calmon-provider-vault-v1:`, segredo mínimo de 16 caracteres | `server/security/vaultSecret.ts`, `src-rust/crates/calmon-storage/src/vault_crypto.rs` | `vaultSecret.test.ts`, `contract:vault-crypto` | implementada · paridade |
| RN-NUC-007 | Precedência do segredo do cofre | `calmon_VAULT_PIN` (env) > `vault-pin.secret` persistido > gera e persiste | `server/security/vaultSecret.ts` | `vaultSecret.test.ts` | implementada · testada |
| RN-NUC-008 | Caminho do segredo respeita `SQLITE_DATA_DIR` | Diretório com `~` expandido para o home; relativo resolvido contra o cwd | `vaultSecret.ts` (`resolveVaultDataDir`) | `vaultSecret.test.ts` | implementada · testada |
| RN-NUC-009 | Cookie do cofre de provedores | `calmon_provider_vault`, `Path=/api/v1`, `Max-Age` 30 dias | `vault_crypto.rs` | `contract:vault-crypto` | implementada · paridade |
| RN-NUC-010 | Segredo nunca aparece em claro | Resposta/log com chave, PIN ou token → redigido | `server/security/redaction.ts` (`redactSecrets`, `redactDeep`) | — | implementada · sem prova |

## Persistência & concorrência

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-NUC-011 | Um escritor por vez no SQLite | Escrita → exige lease válido; lock `writer.lock` + `writer.json` atômico, epoch monotônico, heartbeat; lease sem heartbeat expira em 10 s; guarda com epoch antigo falha `StaleEpoch`; troca só por release/handoff explícito | `src-rust/crates/calmon-storage/src/writer_lease.rs`, `server/brain/sqliteBrainStore.ts` | testes do `writer_lease`, `contract:sqlite:*` | implementada · testada (Rust) |

## Entrada & abuso

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-NUC-012 | Limite de corpo | JSON acima de 2 MB (8 MB nas rotas grandes) → erro de payload padronizado | `server/security/bodyLimits.ts` | `bodyLimits.test.ts` | implementada · testada |
| RN-NUC-013 | Rate limit por rota | Login 10/min/IP · senha 5/min/IP · registro 5/h/IP · chat 60/min/usuário · transcrição 20/min · TTS 30/min → 429 `RATE_LIMITED` + `Retry-After` | `server/security/rateLimiter.ts` (`RATE_LIMITS`) | `rateLimiter.test.ts`, `assistantRateLimit.test.ts` | implementada · testada |
| RN-NUC-014 | IP do cliente só é confiável via proxy conhecido | `X-Forwarded-For` → usado apenas se a conexão vier de loopback ou de `CALMON_TRUSTED_PROXIES` | `rateLimiter.ts` (`getClientIp`) | `rateLimiter.test.ts` | implementada · prova parcial |
| RN-NUC-015 | CORS por allowlist | Origem fora da allowlist → sem cabeçalho de CORS | `server/security/corsAllowlist.ts` | `corsAllowlist.test.ts` | implementada · testada |
| RN-NUC-016 | Headers de segurança em toda resposta | Qualquer resposta → CSP, `X-Content-Type-Options`, `Referrer-Policy`, etc. | `server/security/securityHeaders.ts` | `securityHeaders.test.ts` | implementada · testada |

---

## Dívidas expostas por este documento

- RN-NUC-002 (atributos do cookie) e RN-NUC-010 (redação) estão no código sem teste dedicado.
- RN-NUC-001 e RN-NUC-014 têm prova parcial.
- `systemRouter` ainda não foi cortado entre Núcleo e `9b`.
