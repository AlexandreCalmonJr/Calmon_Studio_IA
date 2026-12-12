# Referência — Triagem de Alerta e Log

> **Quando carregar:** a fila de alertas está cheia e é preciso decidir o que investigar.
> **Não carregar:** para conduzir incidente confirmado; use `incident_playbook.md`.

## Índice
1. Ler o alerta por inteiro
2. Contexto em 3 perguntas
3. Falso positivo comum
4. Prioridade
5. Escalonamento
6. Exemplo de triagem
7. Checklist de validação

## 1. Ler o alerta por inteiro
Veja: regra que disparou, horário, ativo, usuário, contagem e duração.

Alerta sem ativo ou sem usuário precisa de ajuste na regra.

## 2. Contexto em 3 perguntas
1. Esse comportamento é normal para este usuário ou ativo?
2. Ocorreu mudança recente: deploy, viagem, novo aparelho?
3. Há segundo sinal independente?

Um sinal isolado raramente confirma. Dois sinais independentes sobem a prioridade.

## 3. Falso positivo comum
- Ferramenta de backup lendo muitos arquivos.
- Varredura de inventário gerando conexões.
- Administrador usando VPN.
- Script de teste com credencial válida.
- Atualização automática em horário estranho.
- Robô de monitoramento externo.

Marque como falso positivo com motivo. Sem motivo, o mesmo alerta volta amanhã.

## 4. Prioridade
- **Agora:** acesso a dado, conta administrativa, execução de comando remoto.
- **Hoje:** falha repetida de login, acesso fora do padrão.
- **Fila:** alerta de configuração e ruído conhecido.

Tempo de espera é decisão consciente, não esquecimento.

## 5. Escalonamento
Escale quando: dois sinais concordam, há dado de cliente envolvido, ou você não consegue decidir em 15 minutos.

Ao escalar, entregue: alerta, contexto, o que já verificou e o que falta.

## 6. Exemplo de triagem
**Alerta 1:** 42 falhas de login para `admin` em 5 minutos, de 1 IP.

Contexto: conta administrativa existe; IP de país sem operação. Segundo sinal: sucesso de login às 03:41 do mesmo IP.

Decisão: **agora**. Conta bloqueada, sessão encerrada, incidente aberto.

**Alerta 2:** leitura de 3.000 arquivos por `backup-agent`.

Contexto: mesmo volume diário às 02:00. Nenhum segundo sinal.

Decisão: **falso positivo**. Regra ajustada para ignorar o agente.

**Alerta 3:** acesso de administrador de IP novo.

Contexto: viagem registrada; dois fatores usado; nenhum dado fora do padrão.

Decisão: **fila**, com nota. Sem ação.

## Checklist de validação
- [ ] Alerta lido com ativo, usuário e horário.
- [ ] Contexto do usuário verificado.
- [ ] Segundo sinal procurado.
- [ ] Falso positivo com motivo registrado.
- [ ] Escalonamento com resumo do que já foi feito.
