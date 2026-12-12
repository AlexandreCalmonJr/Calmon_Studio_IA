# Referência — Desenhar Papéis e Permissões

> **Quando carregar:** o usuário precisa definir quem pode fazer o quê no sistema.
> **Não carregar:** para analisar sessão e acesso já feito; use `session_auditor.md`.

## Índice
1. Recurso, ação e escopo
2. Papel contra pessoa
3. Menor privilégio
4. Herança e conflito
5. Revisão de acesso
6. Exemplo de desenho
7. Checklist de validação

## 1. Recurso, ação e escopo
Permissão é tripla: recurso, ação e escopo.

Exemplo: `pedido:ler:proprio`, `pedido:ler:equipe`, `pedido:apagar:empresa`.

Sem escopo, o papel vira “acesso total” com outro nome.

## 2. Papel contra pessoa
Papel descreve função: atendente, gerente, financeiro, auditor.

Não crie papel por pessoa. Com 40 pessoas, você terá 40 papéis e nenhum controle.

## 3. Menor privilégio
Dê o mínimo para a tarefa. Amplie quando houver pedido com motivo.

Perguntas úteis:

- Essa pessoa precisa apagar ou só corrigir?
- Precisa ver valor ou só status?
- Precisa de dado de toda empresa ou só da própria equipe?

## 4. Herança e conflito
- Herança simples: gerente inclui atendente.
- Herança profunda esconde permissão. Limite a dois níveis.
- Proibição vence permissão. Exemplo: auditor não exporta, mesmo com leitura total.
- Papel acumulado: some as permissões, mas respeite a proibição.

## 5. Revisão de acesso
- Revisão trimestral de quem tem o quê.
- Remova acesso no desligamento, no mesmo dia.
- Acesso temporário com data de fim.
- Registro de quem mudou permissão e por quê.
- Alerta para papel com permissão de apagar em mais de 5 pessoas.

## 6. Exemplo de desenho
**Sistema:** help desk com pedidos de clientes.

| Papel | Permissões |
|---|---|
| atendente | pedido:ler:equipe, pedido:comentar:equipe |
| gerente | herda atendente, pedido:atribuir:equipe, pedido:fechar:equipe |
| financeiro | pedido:ler:valor, fatura:ler:empresa, fatura:reenviar:empresa |
| auditor | pedido:ler:empresa, log:ler:empresa, proibido exportar |
| admin | usuario:gerenciar:empresa, papel:gerenciar:empresa |

**Regras**
1. Ninguém apaga pedido; usa status cancelado.
2. Exportação só para financeiro e admin.
3. Acesso a dado de outra equipe exige pedido aprovado com prazo.
4. Atendente não vê valor da fatura.

**Teste:** atendente tenta ler pedido de outra equipe: 403. Auditor tenta exportar: 403.

## Checklist de validação
- [ ] Permissão com recurso, ação e escopo.
- [ ] Papéis por função, não por pessoa.
- [ ] Menor privilégio aplicado.
- [ ] Proibição explícita onde precisa.
- [ ] Revisão de acesso agendada.
