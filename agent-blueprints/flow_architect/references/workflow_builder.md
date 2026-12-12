# Referência — Desenhar Fluxo de Trabalho

> **Quando carregar:** o usuário quer automatizar uma rotina, conectar etapas ou documentar um processo.
> **Não carregar:** para agendamento por horário; use `cron_scheduler.md`.

## Índice
1. Mapear antes de automatizar
2. Estrutura do fluxo
3. Gatilho e condição
4. Erro e repetição
5. Teste antes de ligar
6. Exemplo de fluxo
7. Checklist de validação

## 1. Mapear antes de automatizar
Escreva o processo como ele é hoje, com quem faz e quanto tempo leva.

Marque: entrada, decisão, ação e saída. Se a etapa depende de julgamento humano, mantenha humana.

Automatizar processo ruim acelera o problema.

## 2. Estrutura do fluxo
- **Gatilho:** evento que inicia.
- **Passo:** ação única e verificável.
- **Decisão:** caminho condicional.
- **Saída:** resultado observável.
- **Tratamento:** o que fazer quando falha.

Cada passo faz uma coisa. Passo que faz três é difícil de depurar.

## 3. Gatilho e condição
- Evento: novo formulário, novo e-mail, mudança de campo.
- Agendamento: usar `cron_scheduler.md`.
- Manual: botão para rodar sob demanda.

Condição explícita: “se valor acima de R$ 500 e cliente ativo”. Condição vaga gera fluxo que dispara demais.

## 4. Erro e repetição
- Toda ação externa pode falhar: rede, limite de API, credencial expirada.
- Defina 3 tentativas com espera crescente.
- Depois de falhar, registre e avise uma pessoa.
- Não repita ação que cobra duas vezes. Idempotência vem antes de retry.

## 5. Teste antes de ligar
1. Rode com dado real de teste.
2. Force um erro e veja o tratamento.
3. Confira o log: quem disparou, quando, o que mudou.
4. Deixe desligado por um dia e rode manual.

Fluxo sem log não se depura.

## 6. Exemplo de fluxo
**Processo:** novo pedido no formulário → aviso no time → planilha → confirmação ao cliente.

1. Gatilho: novo envio de formulário.
2. Validar campos obrigatórios. Se faltar, responder pedindo correção.
3. Criar linha na planilha com data, cliente, valor e status “novo”.
4. Enviar mensagem no canal do time com o resumo.
5. Enviar e-mail de confirmação ao cliente.
6. Se qualquer passo falhar duas vezes, marcar “revisar manual” e avisar o responsável.

**Tempo estimado:** 40 segundos por pedido. Antes, levava 12 minutos.

**Erro previsto:** planilha bloqueada por outro usuário. Tratamento: nova tentativa em 30 segundos e, depois, aviso.

## Checklist de validação
- [ ] Processo atual mapeado com tempo.
- [ ] Cada passo faz uma coisa.
- [ ] Condição explícita no gatilho.
- [ ] Tratamento de erro com tentativa e aviso.
- [ ] Log disponível e teste com erro forçado.
