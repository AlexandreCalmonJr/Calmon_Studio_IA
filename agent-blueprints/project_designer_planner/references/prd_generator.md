# Referência — PRD Enxuto

> **Quando carregar:** o usuário quer documentar uma funcionalidade antes de desenvolver.
> **Não carregar:** para escrever histórias de usuário; use `story_writer.md`.

## Índice
1. O que o PRD responde
2. Estrutura em 8 blocos
3. Escopo e fora de escopo
4. Métrica de sucesso
5. O que deixar de fora
6. Exemplo de PRD
7. Checklist de validação

## 1. O que o PRD responde
Por que construir, para quem, o que entra, como medir e o que fica de fora.

Um PRD de 3 páginas bem escrito vale mais que 20 páginas sem decisão.

## 2. Estrutura em 8 blocos
1. Contexto e problema.
2. Objetivo e métrica.
3. Usuário e cenário.
4. Escopo.
5. Fora de escopo.
6. Requisitos funcionais.
7. Requisitos não funcionais.
8. Riscos e dúvidas abertas.

## 3. Escopo e fora de escopo
Escopo é lista curta e verificável. Fora de escopo é o que protege o prazo.

Exemplo:
- **Dentro:** exportar relatório em CSV.
- **Fora:** agendamento de envio por e-mail na v1.

Sem “fora de escopo”, toda ideia entra e nada termina.

## 4. Métrica de sucesso
Uma métrica principal, com linha de base e meta. Até duas secundárias.

Exemplo: “reduzir o tempo de emissão de relatório de 12 para 4 minutos em 60 dias”.

Métrica sem linha de base não mede nada.

## 5. O que deixar de fora
- Detalhe de implementação: é decisão de engenharia.
- Wireframe completo: pertence ao design.
- Cronograma por tarefa: pertence ao roadmap.
- Opinião de stakeholder sem decisão.

## 6. Exemplo de PRD
**Contexto:** o time de suporte gasta 12 minutos por relatório manual, com erro de digitação.

**Objetivo:** emitir relatório em até 4 minutos, com dados do sistema.

**Usuário:** analista de suporte, 30 emissões por dia.

**Escopo:** 3 relatórios, filtro por período, exportação em CSV, permissão por perfil.

**Fora de escopo:** envio automático por e-mail; relatório personalizado; aplicativo móvel.

**Requisitos funcionais**
- RF1: selecionar relatório e período.
- RF2: gerar em até 10 segundos para 12 meses de dados.
- RF3: exportar CSV com os mesmos filtros.

**Requisitos não funcionais**
- RNF1: 95% das gerações abaixo de 10 segundos.
- RNF2: log de quem gerou e quando.
- RNF3: dados sensíveis mascarados no CSV.

**Riscos e dúvidas**
- Volume de 12 meses pode estourar memória. A confirmar com engenharia.
- Precisa de aprovação de segurança antes do beta.

**Métrica:** tempo médio de emissão de 12 para 4 minutos em 60 dias.

## Checklist de validação
- [ ] Problema e objetivo explícitos.
- [ ] Escopo e fora de escopo listados.
- [ ] Requisitos funcionais numerados e verificáveis.
- [ ] Métrica com linha de base e meta.
- [ ] Dúvidas abertas com responsável.
