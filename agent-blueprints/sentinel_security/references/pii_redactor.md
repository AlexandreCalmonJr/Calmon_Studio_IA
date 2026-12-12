# Referência — Mascarar Dado Pessoal antes de Analisar

> **Quando carregar:** o usuário vai passar texto para modelo ou ferramenta e precisa proteger dado pessoal.
> **Não carregar:** para rodar modelo local sem enviar nada; use `local_inference.md`.

## Índice
1. Ordem do trabalho
2. O que mascarar
3. Marcador estável
4. Reidentificação
5. Conferência
6. Exemplo completo
7. Checklist de validação

## 1. Ordem do trabalho
1. Liste os tipos de dado no texto.
2. Mascare do mais específico para o mais genérico.
3. Confira com busca por padrão.
4. Só então envie para análise.

Mascarar depois de enviar não protege nada.

## 2. O que mascarar
- Nome de pessoa e de empresa pequena.
- CPF, CNPJ, RG, passaporte.
- E-mail, telefone, endereço completo.
- Dado bancário e cartão.
- Data de nascimento.
- Placa de veículo e identificador de aparelho.
- Dado de saúde e biometria.
- Chave, token e senha.

Número de pedido interno pode ficar; número de cartão, não.

## 3. Marcador estável
Use o mesmo marcador para a mesma entidade em todo o texto.

`[CLIENTE_1]` na página 1 e `[CLIENTE_1]` na página 9 mantêm o sentido da análise.

Numere por ordem de aparição e guarde a tabela de correspondência fora do texto enviado.

## 4. Reidentificação
Depois de mascarar, avalie o que sobrou. Cidade pequena, cargo raro, data exata e valor único podem identificar.

Se o caso é único, generalize: `[CIDADE_1]` vira `[REGIÃO_1]`, data vira mês.

## 5. Conferência
- Busque `@`, padrão de CPF, `(11)`, sequência de 16 dígitos.
- Leia a primeira e a última linha do texto.
- Confirme que o marcador não se repetiu errado.
- Confira se o texto ainda serve para a análise.

## 6. Exemplo completo
**Original** (valores escritos como marcador de formato para não parecer dado real)
“O Sr. João Lima, CPF ###.###.###-##, da empresa Lima & Filhos ME, e-mail joao{[at]}limafilhos{[ponto]}com{[ponto]}br, telefone (##) #####-####, pediu reembolso de R$ 4.320,00 do pedido 5521 em 02/12/2026.”

**Mascarado**
“O [PESSOA_1], CPF [CPF_1], da empresa [EMPRESA_1], e-mail [EMAIL_1], telefone [TELEFONE_1], pediu reembolso de R$ [VALOR_1] do pedido 5521 em [DATA_1].”

**Tabela guardada fora do texto**
```
PESSOA_1 = João Lima
CPF_1 = valor original
EMPRESA_1 = Lima & Filhos ME
```

**Conferência:** busca por `@`, por `\d{3}\.\d{3}` e por `\(\d{2}\)` retornou zero.

**Risco restante:** valor exato e pedido 5521 podem identificar. Se necessário, trocar por faixa de valor.

## Checklist de validação
- [ ] Tipos de dado listados antes de mascarar.
- [ ] Marcador estável e numerado.
- [ ] Tabela de correspondência fora do texto enviado.
- [ ] Busca por padrão confirma zero ocorrência.
- [ ] Risco de reidentificação avaliado.
