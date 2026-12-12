# Referência — Previsão e Modelo

> **Quando carregar:** o usuário quer prever demanda, vendas, churn ou avaliar um modelo.
> **Não carregar:** para entender a base antes de modelar; use `eda_analyzer.md`.

## Índice
1. Previsão de série contra classificação
2. Base de treino e teste
3. Métricas por tipo
4. Modelo simples primeiro
5. Erro aceitável
6. Exemplo de previsão
7. Checklist de validação

## 1. Previsão de série contra classificação
Série temporal prevê valor no tempo: demanda por mês. Classificação prevê categoria: churn sim ou não.

Cada tipo tem métrica própria. Trocar confunde a avaliação.

## 2. Base de treino e teste
- Série temporal: treino no passado, teste no futuro. Nunca embaralhe.
- Classificação: separação aleatória, com validação cruzada de 5 dobras.
- Mantenha a proporção de classes no treino e no teste.
- Guarde um conjunto final que só é usado uma vez.

## 3. Métricas por tipo
**Previsão:** MAE (erro médio absoluto), RMSE (penaliza erro grande) e MAPE (percentual).

MAPE falha quando o valor real é zero ou muito baixo.

**Classificação:** acurácia não basta com classe desbalanceada. Use precisão, recall, F1 e AUC.

Diga qual métrica importa para o negócio: falso positivo custa o quê? falso negativo custa o quê?

## 4. Modelo simples primeiro
Comece com média móvel, regressão simples ou árvore pequena. Compare com o modelo complexo.

Se o simples empata, fique com o simples. É mais fácil de explicar e manter.

## 5. Erro aceitável
Defina antes de treinar. Sem isso, qualquer resultado parece bom.

Exemplo: “previsão de demanda com erro de até 12% serve para comprar estoque”.

Compare o modelo com o método atual da empresa. Ganho de 3% pode não pagar a manutenção.

## 6. Exemplo de previsão
**Objetivo:** prever vendas mensais dos próximos 3 meses.

- Base: 36 meses, sazonalidade em dezembro.
- Modelo base: média móvel de 3 meses.
- Modelo candidato: regressão com mês e tendência.
- Treino: 30 meses. Teste: 6 meses finais.

**Resultado:** média móvel com MAE de R$ 8.400; regressão com R$ 7.100. Melhora de 15%.

**Leitura:** a regressão captura a alta de dezembro. Para janeiro, a previsão é de queda de 9% contra dezembro.

**Ressalva:** base curta. Reavaliar depois de mais 12 meses.

## Checklist de validação
- [ ] Tipo de problema definido.
- [ ] Treino e teste separados sem embaralhar série.
- [ ] Métrica adequada ao tipo e ao negócio.
- [ ] Modelo simples como referência.
- [ ] Erro aceitável declarado antes do resultado.
