# Fase 4 — Migração gradual do backend Express para Axum (plano de entrada)

**Regra:** migrar **um domínio por vez**, preservando integralmente os contratos `/api/v1/*`. Nenhuma rota pode desaparecer ou mudar de resposta silenciosamente.

## Arquitetura de transição

```
[desktop/web] → Express (porta pública, como hoje)
                  ├─ domínios migrados  → proxy interno → Axum (127.0.0.1:<porta interna>)
                  └─ domínios restantes → handlers Express atuais
```

- **Fase 4a (baixo risco):** Express continua sendo a porta de entrada; ele delega apenas os domínios migrados ao Axum interno. Nada muda para o cliente.
- **Fase 4b (virada):** quando a maioria das rotas estiver no Axum, o Axum vira a porta de entrada e delega o restante ao Express.
- Durante toda a Fase 4, **o escritor do SQLite continua sendo o Node** (ver Fase 5).

## Crates propostos

```
src-rust/            (workspace Cargo próprio, fora de src-tauri para não misturar shell e API)
├─ calmon-api        # binário Axum: routers, middlewares, compat proxy
├─ calmon-contracts  # tipos serde dos envelopes e DTOs compartilhados
├─ calmon-core       # regras puras
├─ calmon-security   # auth, CSRF, origin allowlist, RBAC
├─ calmon-runtime    # config, tracing, lifecycle
└─ calmon-services   # integrações externas
```

## Primeiro domínio: `system` (somente leitura/estado)

Por que: inclui rotas sem banco (`/system/health`, versão, métricas básicas), alto tráfego de diagnóstico e baixo acoplamento. `sync`/`intelligence` vêm depois.

Passos por domínio:

1. Ler a implementação Express e listar rotas, métodos, parâmetros, respostas, erros e auth.
2. Criar testes de contrato contra o Express (golden JSON, códigos HTTP).
3. Implementar o mesmo em Axum (`calmon-api`).
4. Rodar o contrato contra os dois backends e comparar byte a byte (normalizando campos voláteis: timestamp, id, uptime).
5. Validar autenticação, autorização e envelope de erro `{detail,error,code}`.
6. Ligar o proxy de compatibilidade.
7. Executar a suíte de regressão do frontend contra a versão mista.
8. Documentar e só então seguir ao próximo domínio.

## Ordem sugerida dos domínios

1. `system` (health/diagnóstico)
2. `sync` (2 rotas)
3. `intelligence` (3)
4. `skills` (8)
5. `notebooks`, `maestro`, `media` (baixo acoplamento)
6. `workspace`, `knowledge`, `workflows`
7. `chat`, `agents`, `assistant`, `control-plane` (alto acoplamento; por último)
8. `auth`, `security` (só após contratos de segurança completos)

## Critérios de aceite por domínio

- [ ] Mesmo conjunto de rotas (método + caminho), verificado por script.
- [ ] Mesmos códigos HTTP e corpos JSON nos casos de sucesso e erro.
- [ ] Mesma autenticação/autorização (401/403 idênticos).
- [ ] Testes de contrato verdes nos dois backends.
- [ ] Nenhuma duplicação de regra de negócio.
- [ ] Frontend funciona sem reescrita.

## Riscos

| Risco | Mitigação |
|---|---|
| Divergência de contrato | Golden tests Express × Axum |
| Duas implementações ativas | Domínio migrado some do Express após o gate |
| Concorrência de escrita SQLite | Rust só lê até a Fase 5 |
| Latência do proxy interno | Medir com o harness; comparar p95 |
