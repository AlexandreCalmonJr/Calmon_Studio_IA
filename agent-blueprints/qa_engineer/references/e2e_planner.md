# Referência — Plano de Teste Ponta a Ponta

> **Quando carregar:** o usuário quer testar fluxo completo, planejar cobertura ou evitar regressão.
> **Não carregar:** para executar suíte existente; use `run_tests.md`.

## Índice
1. Escolher os fluxos
2. Roteiro de caso
3. Dado de teste
4. Ambiente e ordem
5. Critério de saída
6. Exemplo de plano
7. Checklist de validação

## 1. Escolher os fluxos
Priorize por risco e receita: login, cadastro, pagamento, emissão de documento, exclusão de conta.

Não teste 60 fluxos rasos. Teste 10 profundos nos pontos que mais doem.

## 2. Roteiro de caso
```
ID: E2E-04
Título: comprar plano com cartão aprovado
Pré-condição: usuário logado sem assinatura
Passos: 1..5
Resultado esperado: assinatura ativa e e-mail de confirmação
Dado usado: cartão de teste 4111...
```

## 3. Dado de teste
- Dado criado pelo próprio teste, não copiado de produção.
- Chave única por execução para evitar colisão.
- Limpeza no fim.
- Nunca use dado pessoal real.

## 4. Ambiente e ordem
- Ambiente separado de produção.
- Serviço externo em modo sandbox.
- Teste independente: não dependa do anterior.
- Se precisa de ordem, marque como suíte e rode em sequência.

## 5. Critério de saída
Defina antes: “0 falha nos 10 fluxos críticos e tempo total abaixo de 12 minutos”.

Sem critério, o teste nunca termina.

## 6. Exemplo de plano
| ID | Fluxo | Prioridade | Tempo |
|---|---|---|---|
| E2E-01 | login com senha válida | alta | 20 s |
| E2E-02 | login com senha errada 3 vezes | alta | 40 s |
| E2E-03 | cadastro com e-mail já usado | alta | 30 s |
| E2E-04 | compra com cartão aprovado | alta | 90 s |
| E2E-05 | compra com cartão recusado | alta | 60 s |
| E2E-06 | redefinir senha por e-mail | média | 60 s |
| E2E-07 | cancelar assinatura | alta | 45 s |
| E2E-08 | exportar relatório em CSV | média | 30 s |

**Total:** cerca de 6 minutos.

**Ambiente:** sandbox de pagamento, banco de teste recriado a cada execução.

**Critério de saída:** 8 de 8 aprovados, sem falha intermitente em duas execuções seguidas.

## Checklist de validação
- [ ] Fluxos escolhidos por risco.
- [ ] Roteiro com pré-condição e resultado esperado.
- [ ] Dado criado pelo teste.
- [ ] Ambiente isolado.
- [ ] Critério de saída definido.
