# Rotação de segredos expostos

**Contexto:** o histórico git continha um `.env` (removido do histórico em 2026-12-14) e
63 arquivos de `.jarvis-brain/` rastreados, incluindo `vault-pin.secret`, `brain.db` e
`.worker-token`. Considere todos os valores antigos **comprometidos**.

Nada aqui é automático: as etapas 1–3 dependem dos provedores e de você.

## 1. Revogar/rotacionar nos provedores

| Segredo | Onde | Ação |
|---|---|---|
| `GEMINI_API_KEY` | Google AI Studio | Revogar a chave antiga e criar outra |
| `GITHUB_TOKEN` | GitHub → Settings → Developer settings | Revogar e emitir novo com escopo mínimo |
| `POSTGRES_PASSWORD` | Postgres local/Docker | Alterar senha e atualizar `DATABASE_URL` |
| `JWT_SECRET` | `.env` local | Gerar novo (invalida sessões — usuários refazem login) |
| `KEYVAULT_MASTER_KEY` | `.env` local | Ver seção 2 antes de trocar |

## 2. Ordem segura para o cofre de credenciais

A chave do cofre é `sha256(KEYVAULT_MASTER_KEY)` com fallback para `JWT_SECRET`
(`server/providers/providerEngine.ts`). Trocar o `JWT_SECRET` **sem** reencriptar torna
ilegíveis as credenciais de provedores já salvas.

1. Faça backup do banco (`/api/v1/brain/backup` ou `VACUUM INTO`).
2. Suba o app com os valores **antigos** ainda configurados.
3. Reabra cada credencial de provedor na UI e salve de novo (re-encripta com a chave atual).
4. Só então troque `KEYVAULT_MASTER_KEY`/`JWT_SECRET`, reinicie e valide abrindo o cofre e uma credencial.

Se preferir não migrar: mantenha a chave antiga do cofre e rotacione apenas as chaves dos
provedores em si.

## 3. Segredos locais do app

- **PIN do cofre:** alteration pela tela de segurança (o PIN é seu, não do git).
  Para regenerar do zero: apague `.calmon-brain/vault-pin.secret` com o app fechado.
- **Token interno Node↔Python:** apague `.calmon-brain/python-worker/.worker-token` e a
  variável `INTERNAL_WORKER_TOKEN`; o supervisor gera um novo no próximo start.
- **Companion devices:** revogue todos os dispositivos pareados na UI (o token é hasheado
  em repouso, mas tokens emitidos antes da correção devem ser tratados como vazados).

## 4. Limpeza do remoto

O `main` reescrito foi enviado com `--force-with-lease`. Ainda assim:

- O GitHub mantém objetos antigos acessíveis por SHA e refs de PR. Para remoção completa,
  abra um chamado no suporte do GitHub pedindo a purga de objetos órfãos.
- Outras branches remotas (`feat/*`, `security/*`, `freebuff/*`) ainda apontam para o
  histórico antigo. Elas precisam ser rebaseadas no novo `main` ou excluídas.
- Tags antigas (`v3.0.1`, `v3.2.0`) foram reescritas localmente; atualize-as no remoto com
  `git push --force --tags` somente após confirmar com a equipe.

## 5. Critério de conclusão

- [ ] Chaves antigas revogadas nos provedores
- [ ] `git log --all -- .env` vazio
- [ ] `git ls-files` sem `*.secret`, `*.db`, `.worker-token`
- [ ] App inicia, login funciona, cofre abre e uma credencial é lida
- [ ] Companion devices revogados e re-pareados
