# Referência — Limite de Requisição e Proteção contra Abuso

> **Quando carregar:** a API sofre pico, força bruta, raspagem ou custo alto por chamada.
> **Não carregar:** para auditar autorização; use `api_sec_audit.md`.

## Índice
1. O que limitar
2. Chave do limite
3. Números iniciais
4. Resposta ao excesso
5. Força bruta e automação
6. Exemplo de política
7. Checklist de validação

## 1. O que limitar
- Login e redefinição de senha: alvo de força bruta.
- Busca e listagem: alvo de raspagem.
- Envio de e-mail e mensagem: alvo de spam.
- Chamada de IA: custo alto.
- Upload: disco e banda.

Limite só na rota principal deixa o resto aberto.

## 2. Chave do limite
- Por usuário autenticado.
- Por IP para rota anônima.
- Por IP e conta juntos no login.
- Por chave de API para integração.

IP sozinho falha com rede compartilhada. Conta sozinha falha com muitas contas criadas.

## 3. Números iniciais
| Rota | Limite | Janela |
|---|---|---|
| login | 5 tentativas | 15 min por conta e IP |
| redefinir senha | 3 pedidos | 1 hora por conta |
| busca | 60 | 1 min por usuário |
| envio de e-mail | 20 | 1 hora por conta |
| chamada de IA | 30 | 1 min por usuário |

Ajuste com dado real de uso. Comece restritivo e libere com medida.

## 4. Resposta ao excesso
- Código 429 com `Retry-After`.
- Mensagem clara: “muitas tentativas, tente em 60 segundos”.
- Sem bloquear conta permanente por erro de digitação.
- Registre bloqueio por chave, rota e horário.
- Alerta quando a mesma chave bate no limite 20 vezes seguidas.

## 5. Força bruta e automação
- Atraso crescente após tentativa falha.
- Desafio humano só quando há suspeita, não em toda requisição.
- Notificação ao dono da conta após 5 falhas.
- Bloqueio temporário, não exclusão de conta.
- Verifique origem de tráfego em pico anormal.

## 6. Exemplo de política
**API:** login e envio de relatório.

1. Login: 5 tentativas por conta e IP em 15 minutos. Depois, 429 com espera de 15 minutos.
2. Após 3 falhas, atraso de 1, 2 e 4 segundos.
3. Aviso por e-mail ao dono da conta na quinta falha.
4. Envio de relatório: 10 por hora por usuário e 200 por hora por IP.
5. Chamada de IA: 30 por minuto por usuário; 429 com `Retry-After: 60`.
6. Alerta no canal quando um IP soma 500 respostas 429 em 10 minutos.

**Medida:** 12 mil tentativas de login por dia; 0,3% bloqueadas, todas de conta com senha errada repetida.

## Checklist de validação
- [ ] Rotas sensíveis com limite.
- [ ] Chave do limite adequada.
- [ ] Número inicial definido e justificado.
- [ ] 429 com espera informada.
- [ ] Alerta de abuso configurado.
