# Referência — Matriz de Riscos

> **Quando carregar:** o projeto tem prazo, dependência ou incerteza e é preciso priorizar risco.
> **Não carregar:** para cronograma detalhado; use `roadmap_builder.md`.

## Índice
1. O que é risco de verdade
2. Probabilidade e impacto
3. Matriz 3×3
4. Plano de resposta
5. Dono e revisão
6. Exemplo de matriz
7. Checklist de validação

## 1. O que é risco de verdade
Risco é evento futuro incerto com efeito no projeto. Problema já aconteceu; risco pode acontecer.

Formato: “se <evento>, então <consequência>”. Sem consequência, não é risco.

Exemplo: “se o fornecedor atrasar a API, então o beta atrasa duas semanas”.

## 2. Probabilidade e impacto
Use três níveis, não porcentagem inventada.

- **Probabilidade:** baixa, média, alta.
- **Impacto:** baixo (retrabalho pequeno), médio (atrasa entrega), alto (compromete prazo ou custo).

Justifique cada nível em uma frase. “Alta porque a dependência já atrasou antes” vale mais que “alta”.

## 3. Matriz 3×3
| | Impacto baixo | Impacto médio | Impacto alto |
|---|---|---|---|
| **Prob. alta** | monitorar | agir agora | agir agora |
| **Prob. média** | aceitar | monitorar | agir agora |
| **Prob. baixa** | aceitar | monitorar | plano de contingência |

Zona vermelha: probabilidade alta com impacto alto, ou impacto alto com probabilidade média.

## 4. Plano de resposta
Quatro respostas possíveis:

- **Evitar:** mudar o plano para o risco não existir.
- **Mitigar:** reduzir probabilidade ou impacto.
- **Transferir:** seguro, contrato, fornecedor com SLA.
- **Aceitar:** registrar e monitorar.

Cada risco vermelho precisa de ação com data. “Ficar de olho” não é plano.

## 5. Dono e revisão
Todo risco tem um dono, uma pessoa, não um time. Revisão semanal nos projetos curtos, quinzenal nos longos.

Risco sem atualização por 30 dias é risco esquecido. Marque a data da última revisão.

## 6. Exemplo de matriz
| Risco | Prob. | Impacto | Resposta | Dono | Prazo |
|---|---|---|---|---|---|
| Fornecedor atrasa API | alta | alto | mitigar: contrato com multa e plano B de mock | Bruno | 20/12 |
| Time perde 1 pessoa | média | alto | mitigar: documentar e treinar 2 pessoas | Ana | 15/01 |
| Escopo cresce no beta | alta | médio | evitar: critério de entrada fechado | Ana | 05/01 |
| Cliente beta desiste | baixa | médio | aceitar: 5 clientes convidados | Diego | 15/01 |
| Bug crítico no lançamento | média | alto | contingência: rollback em 1 hora | Bruno | 05/02 |

**Leitura:** dois riscos vermelhos no início do projeto. O contrato com multa reduz a probabilidade de atraso; o plano B de mock reduz o impacto.

## Checklist de validação
- [ ] Riscos escritos como evento e consequência.
- [ ] Probabilidade e impacto justificados.
- [ ] Zona vermelha com ação e data.
- [ ] Um dono por risco.
- [ ] Data de revisão definida.
