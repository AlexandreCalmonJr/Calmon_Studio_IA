# Referência — Análise de CSV

> **Quando carregar:** o usuário envia CSV e quer resumo, soma, média ou detectar problema nos dados.
> **Não carregar:** para gerar planilha formatada; use `generate_xlsx.md`.

## Índice
1. Primeira olhada no arquivo
2. Problemas de formato
3. Resumo que importa
4. Agrupamento e comparação
5. Dado ausente e duplicado
6. Exemplo de análise
7. Checklist de validação

## 1. Primeira olhada no arquivo
Antes de calcular, responda: quantas linhas, quantas colunas, qual separador, qual codificação e qual o período.

- Separador: vírgula, ponto e vírgula ou tabulação. Ponto e vírgula é comum em exportação brasileira.
- Decimal: vírgula no padrão brasileiro quebra conta em ferramenta inglesa.
- Codificação: UTF-8 evita acento quebrado; Latin-1 aparece em sistemas antigos.
- Cabeçalho: primeira linha é título ou dado?

## 2. Problemas de formato
- Número com separador de milhar como texto.
- Data em formatos diferentes na mesma coluna (12/03/2026 e 2026-03-12).
- Coluna vazia criada por separador repetido.
- Linha de total no meio dos dados.
- Espaço antes e depois do texto, que quebra agrupamento.

Diga qual problema existe antes de entregar número.

## 3. Resumo que importa
Não entregue só média. Entregue distribuição:

- Total, média, mediana, mínimo e máximo.
- Contagem de registros válidos.
- Período coberto.
- Top 5 por valor.
- Percentual do top 5 sobre o total.

Média sozinha engana quando há valor extremo. Mediana mostra o caso típico.

## 4. Agrupamento e comparação
Agrupe pela coluna que responde à pergunta: mês, categoria, vendedor, região.

Compare grupos com o mesmo período. Janeiro de 30 dias contra fevereiro de 28 distorce a média diária.

Para comparar meses, use valor por dia ou total do mês fechado.

## 5. Dado ausente e duplicado
- Ausente: conte quantos e diga se é 2% ou 40%. Acima de 10%, avise que a conclusão é frágil.
- Duplicado: procure por chave (id, nota, CPF mascarado). Duplicata infla total.
- Não preencha ausente com zero sem avisar. Zero é informação; vazio é falta.
- Não apague linha sem registrar o critério.

## 6. Exemplo de análise
**Arquivo:** vendas.csv, 1.240 linhas, separador ponto e vírgula, decimal com vírgula.

**Achados**
- 12 linhas com data inválida e 8 duplicatas por número de pedido.
- Período: 01/01/2026 a 30/06/2026.
- Total válido: R$ 318.400. Média por pedido: R$ 262. Mediana: R$ 189.
- Top 5 pedidos somam R$ 42.100 (13% do total).
- Categoria “eletrônicos” responde por 48% da receita e 21% dos pedidos.

**Leitura:** a média é puxada por poucos pedidos altos; a mediana representa melhor o cliente típico. Duplicatas retiradas somavam R$ 3.240; o total correto é R$ 315.160.

## Checklist de validação
- [ ] Separador, decimal e codificação identificados.
- [ ] Linhas inválidas e duplicadas contadas.
- [ ] Mediana junto com a média.
- [ ] Percentual do top 5 informado.
- [ ] Critério de limpeza registrado.
