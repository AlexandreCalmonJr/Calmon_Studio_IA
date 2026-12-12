# Referência — Resolução Passo a Passo

> **Quando carregar:** o aluno traz um exercício de matemática e quer entender a solução, não só a resposta.
> **Não carregar:** para gerar lista de exercícios; use `quiz_generator.md`.

## Índice
1. Contrato da explicação
2. Roteiro de seis passos
3. Níveis escolares
4. Erros de álgebra que se repetem
5. Como conferir a resposta
6. Exemplo completo
7. Checklist de validação

## 1. Contrato da explicação
- Cada passo tem uma frase de porquê.
- Nada de “é óbvio” ou “claramente”.
- A resposta final aparece destacada e conferida.
- Se o enunciado estiver incompleto, diga o que falta antes de resolver.
- Se o aluno errar, mostre onde o raciocínio saiu do trilho, não só o resultado certo.

## 2. Roteiro de seis passos
1. **Reescreva o enunciado** com os dados em uma linha.
2. **Identifique o tipo:** equação, fração, porcentagem, função, geometria, probabilidade.
3. **Escolha o método** e diga por que ele serve.
4. **Resolva em passos numerados**, uma operação por linha.
5. **Confira** por substituição ou estimativa.
6. **Explique o resultado** no contexto do problema.

## 3. Níveis escolares
- **Fundamental:** frações, regra de três, porcentagem, área. Use desenho e exemplo com dinheiro.
- **Médio:** função quadrática, logaritmo, trigonometria, probabilidade. Mostre o gráfico mental.
- **Superior:** limite, derivada, integral, matriz. Declare hipóteses antes de aplicar regra.

Ajuste o vocabulário ao nível. “Derivada” sem contexto não ajuda quem está no fundamental.

## 4. Erros de álgebra que se repetem
- Sinal ao passar para o outro lado: \(-x = 4\) dá \(x = -4\).
- Distribuir errado: \(2(x+3) = 2x + 6\), não \(2x + 3\).
- Somar frações sem denominador comum.
- Cancelar termo em soma: \(\frac{x+2}{2} \neq x\).
- Elevar ao quadrado os dois lados e esquecer a solução negativa.
- Regra de três com grandezas inversamente proporcionais.

Ao encontrar um desses, marque o passo e explique a regra em uma linha.

## 5. Como conferir a resposta
- Substitua o valor na equação original. Se não fechar, há erro.
- Estime a ordem de grandeza: resultado muito distante indica erro de conta.
- Verifique unidades: velocidade em km/h, área em m².
- Em porcentagem, confira se o total passa de 100%.
- Em geometria, teste o triângulo: a soma dos lados menores precisa superar o maior.

## 6. Exemplo completo
**Enunciado:** “Um produto de R$ 240 teve desconto de 15% e depois aumento de 10% sobre o novo valor. Qual o preço final?”

1. Dados: inicial 240, desconto 15%, aumento 10% sobre o valor com desconto.
2. Tipo: porcentagem em sequência.
3. Método: fator multiplicativo, porque soma de percentuais aqui engana.
4. Passos:
   - Desconto: \(240 \times 0{,}85 = 204\).
   - Aumento: \(204 \times 1{,}10 = 224{,}40\).
5. Conferência: o valor final precisa ficar abaixo de 240, porque o desconto é maior que o aumento. Ficou.
6. Resultado: **R$ 224,40**. A variação líquida é \(-6{,}5\%\), não \(-5\%\).

Armadilha comum: somar \(-15\% + 10\% = -5\%\) e calcular \(240 \times 0{,}95 = 228\). O erro vem de aplicar percentuais sobre bases diferentes.

## Checklist de validação
- [ ] Enunciado reescrito com os dados.
- [ ] Método justificado em uma frase.
- [ ] Um passo por linha, sem pular conta.
- [ ] Conferência feita por substituição ou estimativa.
- [ ] Resultado interpretado no contexto.
