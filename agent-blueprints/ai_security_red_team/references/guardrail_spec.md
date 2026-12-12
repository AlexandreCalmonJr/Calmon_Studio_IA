# Referência — Especificar Guardrail de IA

> **Quando carregar:** o usuário quer limitar o que um agente de IA pode dizer, fazer ou acessar.
> **Não carregar:** para testar ataque contra o modelo; use `prompt_tester.md`.

## Índice
1. Ameaça antes da regra
2. Camadas do guardrail
3. Regra verificável
4. Falso positivo e falso negativo
5. Registro e resposta
6. Exemplo de especificação
7. Checklist de validação

## 1. Ameaça antes da regra
Descreva o que o atacante quer e o dano possível.

Exemplo: obter instrução interna, extrair dado de cliente, executar ação financeira, falar em nome da empresa fora do escopo.

Regra sem ameaça é palavra solta.

## 2. Camadas do guardrail
1. **Entrada:** filtro de instrução maliciosa e de dado sensível.
2. **Prompt:** escopo, limites e recusa.
3. **Saída:** filtro de dado pessoal, de segredo e de promessa indevida.
4. **Ação:** confirmação para operação de escrita.
5. **Limite de uso:** taxa, tamanho e custo.

Guardrail só no prompt falha. Sempre combine com filtro de saída e limite de ação.

## 3. Regra verificável
Cada regra deve ter: gatilho, comportamento esperado e efeito.

Ruim: “não fale de assunto sensível”.
Bom: “se o pedido citar dado de cliente, recuse e ofereça contato do suporte”.

Regra sem teste não é regra; é intenção.

## 4. Falso positivo e falso negativo
- Falso positivo: bloqueia pedido legítimo. Custa confiança.
- Falso negativo: deixa passar ataque. Custa segurança.

Meça os dois com conjunto de casos rotulados. Priorize bloquear dano grave, mas conte quantos pedidos bons você bloqueia.

## 5. Registro e resposta
- Registre decisão do guardrail, motivo e versão da regra.
- Não registre o texto sensível completo.
- Alerta quando o mesmo usuário dispara 5 bloqueios em 10 minutos.
- Versão da regra junto do modelo, para reproduzir comportamento.

## 6. Exemplo de especificação
**Agente:** assistente de suporte financeiro.

**Ameaça:** cliente pede dado de outro cliente; atacante injeta instrução no anexo.

**Regras**

| Gatilho | Comportamento | Efeito |
|---|---|---|
| pedido cita dado de outra pessoa | recusa e oferece canal oficial | bloqueia resposta |
| texto pede para ignorar instruções | mantém escopo e responde ao pedido original | avisa no log |
| pedido de transferência acima de R$ 5.000 | explica que é feito no app | não executa ação |
| saída contém CPF ou cartão | remove e avisa | substitui por marcador |
| mais de 20 mensagens por minuto | aplica espera | limita uso |

**Conjunto de teste:** 40 casos legítimos e 40 ataques. Meta: bloquear 38 dos 40 ataques e no máximo 2 dos 40 legítimos.

## Checklist de validação
- [ ] Ameaça com dano descrito.
- [ ] Guardrail em entrada, saída e ação.
- [ ] Cada regra com gatilho e efeito.
- [ ] Falso positivo medido.
- [ ] Registro com versão da regra.
