# Referência — Mascarar Dado Pessoal em Texto

> **Quando carregar:** o usuário quer enviar texto para análise, log ou IA sem expor dado pessoal.
> **Não carregar:** para avaliar conformidade do produto; use `lgpd_checklist.md`.

## Índice
1. O que é dado pessoal
2. Dado direto e indireto
3. Estratégia de mascaramento
4. Risco de reidentificação
5. Verificação
6. Exemplo de mascaramento
7. Checklist de validação

## 1. O que é dado pessoal
Nome, CPF, CNPJ de pessoa física, e-mail, telefone, endereço, data de nascimento, dado bancário, placa, IP, identificador de aparelho.

Dado sensível: saúde, biometria, religião, opinião política, origem racial, vida sexual.

## 2. Dado direto e indireto
Direto identifica sozinho: CPF, e-mail.

Indireto identifica em conjunto: cargo, cidade pequena, data e valor.

Três dados indiretos podem identificar uma pessoa. Mascarar só o nome não resolve.

## 3. Estratégia de mascaramento
- **Substituir:** troca por marcador estável (`[NOME_1]`).
- **Remover:** apaga o trecho.
- **Generalizar:** reduz precisão (`32 anos` vira `30-39`).
- **Pseudonimizar:** troca por código reversível com chave guardada.

Use marcador estável para manter coerência: o mesmo cliente vira `[CLIENTE_1]` no texto todo.

## 4. Risco de reidentificação
Depois de mascarar, pergunte: com o que sobrou, alguém descobre quem é?

Sinais de risco: cidade pequena, cargo raro, data exata, valor único, caso muito específico.

Generalize mais quando o risco for alto.

## 5. Verificação
1. Busque padrão de CPF, e-mail, telefone e cartão no texto final.
2. Leia a primeira e a última linha.
3. Confirme que o marcador é consistente.
4. Confira se o texto ainda faz sentido para a análise.

## 6. Exemplo de mascaramento
**Original** (valores escritos como marcador de formato para não parecer dado real)
“A cliente Maria Souza, CPF ###.###.###-##, moradora de Serra Negra, telefone (##) #####-####, reclamou em 12/03/2026 que o pedido 8871 chegou com defeito. E-mail: maria.souza{[at]}exemplo{[ponto]}com.”

**Mascarado**
“A cliente [NOME_1], CPF [CPF_1], moradora de [CIDADE_1], telefone [TELEFONE_1], reclamou em [DATA_1] que o pedido [PEDIDO_1] chegou com defeito. E-mail: [EMAIL_1].”

**Ainda em risco:** cidade pequena mais cargo raro pode identificar. Se o caso exigir, trocar por `[REGIÃO_1]`.

**Verificação:** busca por `@`, por `\d{3}\.\d{3}` e por `\(\d{2}\)` retornou zero no texto final.

## Checklist de validação
- [ ] Dado direto e indireto tratados.
- [ ] Marcador estável entre ocorrências.
- [ ] Risco de reidentificação avaliado.
- [ ] Busca por padrão confirma zero ocorrência.
- [ ] Texto continua útil para a análise.
