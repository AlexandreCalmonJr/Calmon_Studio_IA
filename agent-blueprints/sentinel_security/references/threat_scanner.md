# Referência — Varredura de Ameaças Locais

> **Quando carregar:** o usuário quer conferir arquivo, processo ou conexão da máquina.
> **Não carregar:** para revisar código-fonte; use o agente de auditoria de código.

## Índice
1. Antes de varrer
2. Arquivo suspeito
3. Processo e serviço
4. Conexão de saída
5. Resultado e ação
6. Exemplo de varredura
7. Checklist de validação

## 1. Antes de varrer
Confirme que a máquina é do usuário ou que ele tem autorização. Não varrer rede de terceiro.

Registre o que será verificado e o horário. Sem registro, o resultado não vale como prova.

## 2. Arquivo suspeito
Sinais: extensão dupla (`.pdf.exe`), ícone genérico, tamanho estranho para o tipo, veio de anexo não solicitado, executa ao abrir.

Passos seguros: copie o arquivo para pasta isolada, calcule o hash e consulte o hash em base pública. Não abra o arquivo.

## 3. Processo e serviço
- Processo com nome parecido com serviço do sistema (`svch0st`).
- Processo sem assinatura em pasta de usuário.
- Serviço criado nos últimos 7 dias.
- Inicialização automática desconhecida.

Liste nome, caminho, dono, assinatura e hora de início.

## 4. Conexão de saída
- Destino desconhecido em porta incomum.
- Volume alto de envio de dado para fora.
- Conexão persistente fora do horário de uso.
- Destino em lista de bloqueio pública.

Conexão suspeita sozinha não prova invasão; combine com processo e arquivo.

## 5. Resultado e ação
Classifique: limpo, suspeito, malicioso confirmado, inconclusivo.

- **Suspeito:** isole e colete mais evidência.
- **Confirmado:** desconecte da rede, preserve evidência, remova e troque credenciais.
- **Inconclusivo:** diga o que falta para decidir.

Nunca apague arquivo antes de registrar hash e caminho.

## 6. Exemplo de varredura
**Relato:** “o ventilador liga sozinho e a internet fica lenta”.

| Item | Achado | Avaliação |
|---|---|---|
| Processo `updater.exe` em pasta temporária | sem assinatura, iniciado hoje | suspeito |
| Serviço `WinUpdateSvc` criado ontem | caminho fora do sistema | suspeito |
| Conexão de saída para IP desconhecido na porta 8443 | 120 MB enviados em 10 min | suspeito |
| Arquivo `nota_fiscal.pdf.exe` no download | hash sem resultado em base pública | suspeito |
| Restante do sistema | assinatura válida | limpo |

**Ação:** desconectar da rede, copiar os três itens para pasta isolada, registrar hash, remover serviço, trocar senhas usadas na máquina, rodar varredura completa.

**Depois:** monitorar conexões por 48 horas.

## Checklist de validação
- [ ] Autorização e registro inicial.
- [ ] Arquivo analisado por hash, sem abrir.
- [ ] Processo com caminho e assinatura.
- [ ] Conexão de saída avaliada com contexto.
- [ ] Evidência preservada antes da remoção.
