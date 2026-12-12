# Referência — Gerar Planilha Pronta

> **Quando carregar:** o usuário pede planilha de controle, modelo de orçamento ou arquivo para baixar.
> **Não carregar:** para analisar CSV existente; use `csv_analyzer.md`.

## Índice
1. Estrutura em abas
2. Cabeçalho e formato
3. Fórmulas e validação
4. Dados de exemplo
5. Nomes e versões
6. Exemplo de modelo
7. Checklist de validação

## 1. Estrutura em abas
Uma função por aba. Mais de 4 abas confunde.

- **Entrada:** onde o usuário digita.
- **Base:** listas de apoio (categorias, contas).
- **Cálculo:** fórmulas, protegida.
- **Resumo:** números finais e gráfico.

Se a planilha tem só uma tabela, uma aba basta.

## 2. Cabeçalho e formato
- Linha 1 com títulos curtos e claros.
- Formato de moeda nas colunas de valor; data em dd/mm/aaaa.
- Largura de coluna ajustada; sem célula mesclada na área de dados.
- Congelar a primeira linha.
- Cores com significado fixo: azul para entrada, cinza para cálculo.

Célula mesclada impede filtro e quebra tabela dinâmica.

## 3. Fórmulas e validação
- Use tabela nomeada em vez de intervalo fixo.
- Lista suspensa na coluna de categoria, a partir da aba Base.
- Validação de número positivo em valor de despesa.
- `SEERRO` nas buscas.
- Proteja a aba de cálculo sem senha, para evitar edição acidental.

## 4. Dados de exemplo
Inclua 3 a 5 linhas de exemplo e apague antes da entrega? Não: mantenha com marca “exemplo” e diga como remover.

Dados de exemplo ajudam a pessoa a entender o formato. Sem eles, a planilha parece vazia e quebrada.

## 5. Nomes e versões
- Nome do arquivo: `controle-financeiro-2026-12.xlsx`.
- Aba com data da última alteração.
- Versão no canto: v1, v2.
- Não sobrescreva o arquivo do usuário; entregue novo nome.

## 6. Exemplo de modelo
**Pedido:** controle financeiro mensal.

**Aba Lançamentos**
| Data | Descrição | Categoria | Tipo | Valor |
|---|---|---|---|---|
| 01/12/2026 | Salário | Renda | Entrada | 4.000,00 |
| 03/12/2026 | Aluguel | Moradia | Saída | 1.200,00 |
| 05/12/2026 | Mercado | Alimentação | Saída | 480,00 |

- Categoria com lista suspensa.
- Tipo com lista Entrada/Saída.
- Valor com formato de moeda.

**Aba Resumo**
- Total de entradas: `=SOMASE(Tipo;"Entrada";Valor)`.
- Total de saídas: `=SOMASE(Tipo;"Saída";Valor)`.
- Saldo: entradas − saídas.
- Maior gasto por categoria: tabela dinâmica ou `SOMASE` por categoria.

**Aba Base**
- Categorias: moradia, alimentação, transporte, saúde, lazer, dívida, futuro.
- Contas: banco, cartão, dinheiro.

**Leitura:** o usuário só digita na aba Lançamentos. O resto calcula sozinho.

## Checklist de validação
- [ ] Abas com função única.
- [ ] Títulos claros e formato de moeda correto.
- [ ] Lista suspensa e validação configuradas.
- [ ] Dados de exemplo identificados.
- [ ] Arquivo entregue com nome e versão.
