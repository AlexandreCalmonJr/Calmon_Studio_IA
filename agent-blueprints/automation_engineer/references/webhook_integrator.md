# Referência — Integração por Webhook

> **Quando carregar:** o usuário quer conectar dois sistemas por evento, como pagamento aprovado ou formulário enviado.
> **Não carregar:** para rotina por horário; use o agente de fluxos.

## Índice
1. Como o webhook funciona
2. Receber com segurança
3. Responder rápido
4. Retentativa e duplicata
5. Teste local
6. Exemplo de integração
7. Checklist de validação

## 1. Como o webhook funciona
O sistema de origem chama uma URL sua quando algo acontece. Você responde 2xx e processa.

Diferença de API: no webhook, o outro sistema inicia a conversa.

## 2. Receber com segurança
- Verifique assinatura ou token do remetente.
- Aceite só método e tipo de conteúdo esperados.
- Valide o corpo contra o schema.
- Limite o tamanho do corpo.
- Use HTTPS. Nunca aceite webhook em HTTP público.
- Registre o identificador do evento para idempotência.

## 3. Responder rápido
Responda em menos de 5 segundos. Processamento longo vai para fila.

Se demorar, o remetente considera falha e reenvia. Isso gera duplicata.

## 4. Retentativa e duplicata
- Guarde o id do evento e ignore repetição.
- Falha 5xx faz o remetente tentar de novo; 4xx normalmente não.
- Trate fora de ordem: evento de cancelamento pode chegar antes da criação.
- Tenha endpoint de reprocessamento manual por id.

## 5. Teste local
Use túnel para receber na máquina de desenvolvimento, ou simule a chamada com `curl`.

Envie três casos: payload válido, payload inválido e evento repetido.

## 6. Exemplo de integração
**Origem:** gateway de pagamento. **Destino:** planilha e e-mail.

1. Receber `POST /webhooks/pagamento`.
2. Verificar assinatura no cabeçalho.
3. Validar campos: id, status, valor, cliente.
4. Se `id` já processado, responder 200 e sair.
5. Registrar pagamento aprovado na planilha.
6. Enviar e-mail de confirmação.
7. Responder 200.

**Falha:** planilha indisponível → enfileirar e responder 200 para não gerar reenvio em cascata; reprocessar em 1 minuto.

**Alerta:** se 3 eventos falharem no mesmo minuto, avisar o responsável.

## Checklist de validação
- [ ] Assinatura verificada.
- [ ] Corpo validado e limitado.
- [ ] Resposta em menos de 5 segundos.
- [ ] Evento repetido ignorado por id.
- [ ] Teste com payload inválido e repetido.
