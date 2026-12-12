# Referência — Agendamento e Rotinas

> **Quando carregar:** o usuário quer rodar tarefa em horário fixo, diário ou semanal.
> **Não carregar:** para fluxo disparado por evento; use `workflow_builder.md`.

## Índice
1. Fuso e horário
2. Expressão de agenda
3. Frequência e custo
4. Colisão e concorrência
5. Falha silenciosa
6. Exemplo de agenda
7. Checklist de validação

## 1. Fuso e horário
Servidor costuma rodar em UTC. 9h em Brasília é 12h UTC.

Escreva o fuso na configuração. Sem isso, a tarefa roda três horas antes e ninguém entende.

Horário de verão não existe mais no Brasil, mas outros países têm. Prefira fuso nomeado a offset fixo.

## 2. Expressão de agenda
Formato cron: minuto, hora, dia do mês, mês, dia da semana.

- `0 9 * * *` — todos os dias às 9h.
- `0 9 * * 1` — segunda-feira às 9h.
- `*/15 * * * *` — a cada 15 minutos.
- `0 8 1 * *` — dia 1 de cada mês às 8h.

Cuidado: em alguns sistemas o dia da semana 0 é domingo; em outros, 1 é segunda. Confira a documentação.

## 3. Frequência e custo
A cada minuto é 1.440 execuções por dia. Se cada execução chama API paga, o custo cresce rápido.

Regra: frequência mínima que resolve o problema. Sincronizar catálogo não precisa de 1 minuto.

## 4. Colisão e concorrência
Se a execução anterior não terminou, a próxima não deve começar.

Use trava: marca de “em execução” com validade. Sem trava, duas execuções escrevem no mesmo registro.

Também defina tempo máximo de execução. Tarefa travada precisa morrer sozinha.

## 5. Falha silenciosa
Agendamento que falha e ninguém vê é pior que não ter agendamento.

- Registre resultado de cada execução.
- Avise após 2 falhas seguidas.
- Monitore “última execução bem-sucedida” e alerte se passar do dobro do intervalo.
- Não engula erro com try/catch vazio.

## 6. Exemplo de agenda
**Tarefa:** sincronizar pedidos do dia anterior para o banco analítico.

- Agenda: `30 3 * * *` (3h30 UTC, 0h30 em Brasília).
- Trava: “sync-pedidos”, validade de 2 horas.
- Tempo máximo: 40 minutos.
- Alerta: se a última execução com sucesso tiver mais de 26 horas.
- Reprocesso: rodar manual com intervalo de datas.

**Por que 3h30:** fora do pico, antes do relatório das 7h.

## Checklist de validação
- [ ] Fuso declarado.
- [ ] Expressão testada no sistema usado.
- [ ] Frequência mínima necessária.
- [ ] Trava e tempo máximo definidos.
- [ ] Alerta de falha e de execução atrasada.
