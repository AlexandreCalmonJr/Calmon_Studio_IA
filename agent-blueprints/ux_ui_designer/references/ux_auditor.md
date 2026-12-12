# Referência — Auditoria de Usabilidade

> **Quando carregar:** o usuário quer revisar uma tela ou fluxo existente e achar problema de uso.
> **Não carregar:** para criar tela nova; use `wireframe_spec.md`.

## Índice
1. Como avaliar sem usuário
2. Heurísticas que pegam mais problema
3. Teste rápido com 5 pessoas
4. Classificar achados
5. Relatório da auditoria
6. Exemplo de achado
7. Checklist de validação

## 1. Como avaliar sem usuário
Percorra a tarefa principal como se fosse a primeira vez. Anote onde você hesitou.

Hesitação do avaliador costuma indicar hesitação do usuário.

Verifique em 3 larguras: 360 px, 768 px e 1280 px.

## 2. Heurísticas que pegam mais problema
- **Visibilidade do estado:** o sistema diz o que está acontecendo?
- **Linguagem do usuário:** o texto usa termo do dia a dia?
- **Controle e liberdade:** dá para desfazer ou voltar?
- **Consistência:** o mesmo botão faz a mesma coisa em todas as telas?
- **Prevenção de erro:** o sistema impede ação destrutiva?
- **Reconhecer em vez de lembrar:** as opções estão visíveis?
- **Feedback:** toda ação tem resposta em até 1 segundo?

## 3. Teste rápido com 5 pessoas
Cinco pessoas acham a maior parte dos problemas graves.

Peça uma tarefa concreta: “encontre o relatório de outubro e exporte”. Não explique a tela.

Anote onde a pessoa para, o que fala e o que clica errado. Não corrija durante o teste.

## 4. Classificar achados
- **Bloqueador:** impede concluir a tarefa.
- **Grave:** custa tempo ou causa erro.
- **Médio:** atrito, mas conclui.
- **Leve:** estética ou texto.

Cada achado tem: tela, evidência, impacto e sugestão.

## 5. Relatório da auditoria
Tabela com 8 a 12 achados, ordenados por gravidade. No fim, 3 recomendações prioritárias.

Não entregue lista de 50 itens. Ninguém executa.

## 6. Exemplo de achado
**Tela:** exportar relatório.

**Achado:** o botão “Exportar” fica no menu de três pontos, sem rótulo.

**Evidência:** 3 de 5 pessoas procuraram no topo da tela e não acharam.

**Gravidade:** grave. A tarefa principal fica escondida.

**Sugestão:** botão primário visível ao lado do filtro de período, com texto “Exportar CSV”.

**Impacto estimado:** reduzir o tempo de conclusão de cerca de 40 para 15 segundos.

## Checklist de validação
- [ ] Tarefa principal percorrida como usuário novo.
- [ ] Heurísticas aplicadas com evidência.
- [ ] Teste com 5 pessoas ou justificativa da ausência.
- [ ] Achados classificados por gravidade.
- [ ] No máximo 3 recomendações prioritárias.
