# Referência — Desenho de KPI

> **Quando carregar:** o usuário quer definir indicador, meta ou acompanhamento de área.
> **Não carregar:** para consulta SQL específica; use `sql_analyst.md`.

## Índice
1. Indicador ligado a decisão
2. Fórmula explícita
3. Meta com base
4. Segmentação
5. Armadilhas de KPI
6. Exemplo de definição
7. Checklist de validação

## 1. Indicador ligado a decisão
Pergunte: que ação muda se o número subir ou cair? Se ninguém age, não é KPI.

Escolha no máximo 3 indicadores por área. Mais que isso dilui a atenção.

## 2. Fórmula explícita
Escreva numerador, denominador, filtros e período.

Exemplo: “taxa de recompra = clientes com 2 ou mais pedidos em 90 dias ÷ clientes com 1 pedido no período”.

Sem fórmula, cada área calcula diferente e a reunião vira discussão de número.

## 3. Meta com base
Meta precisa de linha de base e prazo: “de 18% para 25% em 6 meses”.

Meta sem base é desejo. Meta agressiva sem plano é frustração.

## 4. Segmentação
Um número geral esconde problema. Segmente por canal, região, plano ou tempo de casa.

Cuidado com segmento pequeno: 2 clientes e 1 cancelamento dá 50% de churn e não significa nada.

## 5. Armadilhas de KPI
- Média puxada por valor extremo: use mediana.
- Denominador que muda: comparar períodos desiguais.
- Contagem de evento em vez de cliente único.
- Métrica que sobe por corte de custo e piora o serviço.
- Meta que incentiva comportamento errado: atendente que fecha ticket rápido e mal.

## 6. Exemplo de definição
**Indicador:** tempo de primeira resposta no suporte.

- **Fórmula:** mediana do tempo entre abertura do ticket e primeira resposta humana.
- **Filtro:** tickets de suporte, excluindo fim de semana.
- **Base:** 4h20 no último trimestre.
- **Meta:** 2h em 90 dias.
- **Segmentos:** canal (chat, e-mail) e plano do cliente.
- **Dono:** coordenação de suporte.
- **Frequência:** semanal.
- **Risco:** agente responde “recebido” só para baixar o tempo. Mitigação: medir também resolução em 24h.

## Checklist de validação
- [ ] Indicador ligado a uma decisão.
- [ ] Fórmula com numerador, denominador e filtro.
- [ ] Meta com base e prazo.
- [ ] Segmentação definida.
- [ ] Risco de comportamento errado previsto.
