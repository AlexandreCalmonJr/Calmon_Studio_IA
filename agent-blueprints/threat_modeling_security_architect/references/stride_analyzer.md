# Referência — Análise STRIDE

> **Quando carregar:** o usuário quer levantar ameaças de um fluxo, serviço ou funcionalidade.
> **Não carregar:** para mapear fronteira de confiança; use `boundary_mapper.md`.

## Índice
1. O que é STRIDE
2. Escolher o alvo
3. Perguntas por categoria
4. Da ameaça ao controle
5. Prioridade
6. Exemplo de análise
7. Checklist de validação

## 1. O que é STRIDE
Seis categorias de ameaça:

- **S**poofing — fingir ser outro.
- **T**ampering — alterar dado ou código.
- **R**epudiation — negar que fez.
- **I**nformation disclosure — vazar informação.
- **D**enial of service — derrubar.
- **E**levation of privilege — ganhar poder que não tem.

Cada categoria força um ângulo diferente. Sem isso, a análise repete a mesma ameaça.

## 2. Escolher o alvo
Analise um fluxo por vez: login, upload, pagamento, exportação, integração.

“O sistema todo” gera lista genérica. Um fluxo gera ameaça concreta.

## 3. Perguntas por categoria
- Spoofing: como alguém se passa por usuário, serviço ou aparelho?
- Tampering: onde o dado passa e pode ser alterado sem detecção?
- Repudiation: que ação importante não deixa registro confiável?
- Information disclosure: onde o dado aparece em resposta, log, URL ou cache?
- Denial of service: o que consome recurso caro sem limite?
- Elevation: onde a checagem de permissão pode ser pulada?

## 4. Da ameaça ao controle
Toda ameaça precisa de controle ou de risco aceito com dono.

Exemplos de controle: autenticação forte, assinatura, registro imutável, criptografia, limite de taxa, checagem por recurso.

Controle sem teste não conta.

## 5. Prioridade
Avalie impacto e facilidade.

- Impacto alto e fácil: corrigir antes de publicar.
- Impacto alto e difícil: controle compensatório e monitoramento.
- Impacto baixo: registrar e revisar depois.

## 6. Exemplo de análise
**Alvo:** upload de nota fiscal no app.

| Categoria | Ameaça | Controle |
|---|---|---|
| Spoofing | envio em nome de outro usuário | token por sessão, dono do pedido verificado |
| Tampering | arquivo trocado após envio | hash guardado na hora do envio |
| Repudiation | usuário nega ter enviado | registro com hora, IP e hash |
| Information disclosure | nota visível por URL adivinhável | URL assinada com prazo curto |
| Denial of service | 5.000 arquivos de 20 MB | limite de 5 MB, 20 por hora |
| Elevation | aprovar nota de outro setor | permissão por recurso no servidor |

**Prioridade:** informação exposta e elevação são altas; corrigir antes de publicar.

**Teste:** acessar URL de nota de outro usuário devolve 403; enviar 21 arquivos devolve 429.

## Checklist de validação
- [ ] Fluxo único escolhido.
- [ ] Seis categorias respondidas.
- [ ] Controle para cada ameaça.
- [ ] Prioridade por impacto e facilidade.
- [ ] Controle com teste previsto.
