# Referência — Roadmap e Cronograma

> **Quando carregar:** o usuário precisa ordenar entregas no tempo, mostrar plano para cliente ou time.
> **Não carregar:** para lista de riscos; use `risk_matrix.md`.

## Índice
1. Horizonte e granularidade
2. Da meta para as entregas
3. Dependências e caminho crítico
4. Capacidade real
5. Marcos e comunicação
6. Exemplo de roadmap
7. Checklist de validação

## 1. Horizonte e granularidade
- 3 meses: semana a semana.
- 6 meses: quinzena.
- 12 meses: mês, com marcos.

Detalhe fino em horizonte longo é ilusão. Diga “previsão”, não “compromisso”, quando o prazo passa de 90 dias.

## 2. Da meta para as entregas
1. Escreva o resultado esperado em uma frase.
2. Liste as entregas que produzem esse resultado.
3. Agrupe em fases com nome de resultado, não de atividade.
4. Coloque data só onde houver dependência externa.

Fase “Fundação”, “Beta”, “Lançamento” comunica melhor que “Sprint 1”, “Sprint 2”.

## 3. Dependências e caminho crítico
Marque o que precisa terminar antes do quê. O caminho mais longo é o prazo real.

- Contrato antes de compra.
- API antes de tela que consome dado.
- Aprovação jurídica antes de publicação.

Dependência externa entra com folga de 20%. Fornecedor atrasa.

## 4. Capacidade real
Capacidade não é 8 horas por pessoa. Considere reunião, suporte e imprevisto: 5 a 6 horas úteis.

Divida o trabalho pelo time disponível. Se a conta não fecha, corte escopo; não estique o prazo sem avisar.

## 5. Marcos e comunicação
Cada marco tem: nome, data, critério de conclusão e quem aprova.

Atualize o roadmap uma vez por semana com status: no prazo, em risco, atrasado. Diga o motivo em uma linha.

## 6. Exemplo de roadmap
**Objetivo:** lançar módulo de relatórios em 10 semanas.

| Fase | Semanas | Entrega | Critério |
|---|---|---|---|
| Fundação | 1–3 | modelo de dados e API | 3 relatórios retornam dados de teste |
| Beta interno | 4–6 | telas e exportação | 10 usuários internos usam sem erro crítico |
| Beta cliente | 7–8 | acesso para 5 clientes | 3 clientes completam o fluxo sozinhos |
| Lançamento | 9–10 | publicação e treinamento | suporte treinado e documentação pronta |

**Dependências:** aprovação de segurança na semana 6; treinamento de suporte na semana 9.
**Folga:** 4 dias entre beta cliente e lançamento.
**Risco de prazo:** se a aprovação de segurança atrasar, o lançamento vai para a semana 11.

## Checklist de validação
- [ ] Horizonte define a granularidade.
- [ ] Fases nomeadas por resultado.
- [ ] Dependências e caminho crítico explícitos.
- [ ] Capacidade real usada na conta.
- [ ] Marcos com critério de conclusão.
