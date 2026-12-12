# Referência — Registro de Decisão Arquitetural (ADR)

> **Quando carregar:** o time tomou ou precisa tomar decisão de arquitetura que afeta várias pessoas.
> **Não carregar:** para decisão pequena e reversível dentro de uma tarefa.

## Índice
1. Quando abrir um ADR
2. Estrutura mínima
3. Opções e critérios
4. Consequências
5. Ciclo de vida
6. Exemplo de ADR
7. Checklist de validação

## 1. Quando abrir um ADR
Abra quando a decisão: muda contrato entre times, escolhe tecnologia base, afeta custo, ou é difícil de reverter.

Não abra para escolher nome de variável. ADR em excesso vira burocracia.

## 2. Estrutura mínima
```
# ADR 0007 — Fila para processamento de relatórios
Status: aceito
Data: 2026-12-12

## Contexto
## Decisão
## Alternativas consideradas
## Consequências
```

Uma página. Se passar de duas, a decisão não está clara.

## 3. Opções e critérios
Liste no mínimo duas alternativas reais. Uma opção só indica decisão já tomada.

Critérios explícitos: custo, complexidade operacional, prazo, equipe, reversibilidade.

Dê peso e diga por que a opção escolhida venceu.

## 4. Consequências
Escreva o que melhora e o que piora. Toda decisão tem custo.

- **Positivas:** o que fica mais simples.
- **Negativas:** o que fica mais caro ou exige treinamento.
- **Riscos:** o que pode dar errado e como detectar.

ADR sem consequência negativa é propaganda.

## 5. Ciclo de vida
- `proposto`: em discussão.
- `aceito`: vale.
- `substituído`: aponta o ADR novo.
- `descartado`: registra o motivo.

Nunca apague ADR antigo. O histórico explica o presente.

## 6. Exemplo de ADR
```
# ADR 0007 — Fila para processamento de relatórios
Status: aceito
Data: 2026-12-12

## Contexto
Relatórios grandes travam a API por 40 segundos. O time de suporte relata timeout em 8% das tentativas.

## Decisão
Gerar relatório em fila assíncrona. A API responde com id e o cliente consulta o status.

## Alternativas
1. Aumentar timeout da API — simples, mas mantém o bloqueio.
2. Fila assíncrona — mais complexa, resolve o bloqueio.
3. Pré-gerar relatório todo dia — não cobre pedido sob demanda.

## Consequências
+ API responde em menos de 200 ms.
+ Suporta pico sem perder pedido.
- Precisa de worker e monitoramento de fila.
- Cliente muda para consultar status.
Risco: fila acumular. Alerta quando passar de 100 itens.
```

## Checklist de validação
- [ ] Contexto com problema medido.
- [ ] Pelo menos duas alternativas.
- [ ] Critério de escolha explícito.
- [ ] Consequências positivas e negativas.
- [ ] Status e data registrados.
