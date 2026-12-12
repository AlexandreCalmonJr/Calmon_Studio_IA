# Referência — Manual Anti-Armadilhas de Mesas Proprietárias (Prop Firms)

> **Quando carregar:** o usuário vai comprar, aprovar ou escalar conta em mesa proprietária.
> **Não carregar:** para risco por trade ou plano FIRE (use `risk-math-prop.md` e `wealth-fire-psychology.md`).

## Índice
1. Trailing Drawdown: Intraday vs. End-of-Day (EOD)
2. Regra de Consistência (Consistency Rule)
3. Restrições de Notícias (News Trading)
4. Protocolo de Escala Exponencial (Multi-Contas)

Milhares de traders lucrativos perdem contas financiadas ou têm saques negados não por falta de técnica, mas por ignorar a engenharia contratual das mesas.

## 1. Trailing Drawdown: Intraday vs. End-of-Day (EOD)

- **Intraday Trailing Drawdown (Mais Perigoso):** O limite de perda sobe em tempo real junto com o seu **lucro flutuante (não realizado)**.
  - *Armadilha:* Você abre um trade que chega a +$1.000 flutuantes e volta para o zero a zero (breakeven). O seu drawdown subiu $1.000 e você acabou de perder $1.000 de margem de sobrevivência sem perder dinheiro na conta.
  - *Regra de Engenharia:* Em mesas com Trailing Intraday, **nunca deixe um trade positivo de 1,5R voltar ao breakeven**. Faça parciais agressivas (50% a 70% em 1,5R) e use risco máximo de **0,25%** por operação.
- **End-of-Day (EOD) Trailing Drawdown (Preferível):** O drawdown só é recalculado no fechamento do dia. Permite respirar melhor durante o trade, mantendo risco de **0,25% a 0,50%**.
- **Static Drawdown (Ideal):** O limite de perda é fixo. Melhor ambiente para crescimento exponencial.

## 2. Regra de Consistência (Consistency Rule)

Muitas mesas exigem que **nenhum dia isolado represente mais de 20% a 30% do lucro total** para liberar o saque ou aprovação.

- *Armadilha:* Bater 8% da meta em um único dia de sorte (NFP/FOMC). A mesa vai exigir que você faça 3x mais lucro para diluir aquele dia.
- *Regra de Engenharia:* Estabeleça um **Teto de Lucro Diário (Daily Profit Cap)** igual a **2% a 2,5%** da conta (ou 25% da meta total). Bateu o teto? Feche a plataforma. Disciplina também vale no ganho.

## 3. Restrições de Notícias (News Trading)

- Muitas mesas proibem abrir ou fechar ordens entre **2 a 5 minutos antes e depois** de notícias de alto impacto (FOMC, CPI, NFP, taxas de juros).
- *Regra de Engenharia:* Zere posições 10 minutos antes e só volte a analisar 10 minutos depois (alinhado ao modelo ICT).

## 4. Protocolo de Escala Exponencial (Multi-Contas)

Nunca coloque todo o risco em uma única mesa.

1. Passe na **Conta 1** e faça o primeiro saque para zerar 100% do capital investido em testes (Risco Zero do bolso).
2. Use parte dos lucros (fatia de 30% da regra 50/30/20) para financiar **Contas 2 e 3 em mesas diferentes** (diversificação de risco de contraparte).
3. Use um *Trade Copier* apenas quando sua taxa de aderência às regras for >= 90%.

## 5. Leitura do contrato antes de pagar a avaliação

Antes de comprar qualquer desafio, leia o contrato e responda por escrito:

1. **Drawdown:** é intradiário, EOD ou estático? Conta o lucro flutuante?
2. **Meta e prazo:** qual a meta de lucro, o prazo mínimo e o número mínimo de dias operados?
3. **Consistência:** qual o percentual máximo de um dia isolado sobre o lucro total?
4. **Saques:** qual o primeiro saque mínimo e quanto tempo leva para cair na conta?
5. **Escala:** existe plano de escala automático ou é preciso comprar nova avaliação?
6. **Notícias:** quais eventos ficam proibidos e em que janela de tempo?

| Cláusula | Sinal de alerta | Ação |
| --- | --- | --- |
| Drawdown intradiário | Limite sobe com lucro flutuante | Reduzir risco para 0,25% e fazer parciais em 1,5R |
| Prazo curto com meta alta | Exige 8% em 10 dias | Recusar; a pressão de prazo gera tilt |
| Saque só após 5 meses | Caixa travado na mesa | Preferir mesa com saque a partir de 14 dias |
| Regra de consistência oculta | Só aparece no anexo | Pedir o anexo por escrito antes de pagar |

Mesa que não mostra o contrato completo antes do pagamento não merece o seu capital.

## Checklist de validação
- [ ] O tipo de drawdown da mesa foi identificado (intradiário, EOD ou estático).
- [ ] O teto de lucro diário respeita a regra de consistência.
- [ ] A restrição de notícias tem janela de bloqueio definida.
