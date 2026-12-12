# Referência — Inferência Local e Dado Sensível

> **Quando carregar:** o usuário quer rodar modelo na própria máquina para não enviar dado para fora.
> **Não carregar:** para mascarar texto antes de enviar para nuvem; use `pii_redactor.md`.

## Índice
1. Quando usar local
2. Preparação da máquina
3. Escolha do modelo
4. Limite de contexto
5. O que ainda sai da máquina
6. Exemplo de uso
7. Checklist de validação

## 1. Quando usar local
Use quando o texto tem dado pessoal, informação de cliente, contrato ou segredo, e a política não permite sair da rede.

Custo: qualidade menor, tempo maior, manutenção sua.

Nuvem com mascaramento pode ser melhor quando o dado pode ser generalizado.

## 2. Preparação da máquina
- Modelo em disco local, baixado de fonte oficial.
- Serviço preso ao endereço local (`127.0.0.1`), nunca à rede aberta.
- Sem telemetria do serviço de modelo.
- Pasta de modelo com permissão do usuário.
- Registro local habilitado, sem dado sensível.

Serviço aberto em `0.0.0.0` expõe o modelo para a rede inteira.

## 3. Escolha do modelo
- Tarefa simples de extração: modelo pequeno de 3 a 4 bilhões de parâmetros, quantizado.
- Redação e resumo: 7 a 12 bilhões.
- Código: modelo treinado em código.
- Meça tempo de primeira resposta e uso de memória antes de decidir.

Modelo grande que não cabe na memória fica lento e usa disco como memória.

## 4. Limite de contexto
- Documento longo precisa de divisão em partes.
- Cada parte perde contexto entre si; resuma por seção.
- Contexto grande consome memória e tempo.
- Registre o tamanho da entrada junto do resultado.

## 5. O que ainda sai da máquina
- Atualização do modelo e do serviço.
- Ferramenta que chama API externa sem você notar.
- Log enviado para servidor de terceiro.
- Extensão de editor com telemetria.

Verifique a configuração do serviço e desligue telemetria.

## 6. Exemplo de uso
**Cenário:** resumir 40 páginas de contrato com nome de cliente.

1. Converter para texto e mascarar nome, CPF e valor.
2. Rodar modelo local de 7 bilhões quantizado em 4 bits.
3. Dividir em blocos de 4 mil tokens, com resumo por seção.
4. Gerar resumo final a partir dos resumos de seção.
5. Revisar à mão as 3 cláusulas de risco.

**Medida:** 12 minutos no total, 6,2 GB de memória, primeira resposta em 8 segundos.

**Comparação:** na nuvem, 40 segundos, mas o texto sairia da rede.

**Verificação:** nenhuma conexão de saída do serviço durante a execução.

## Checklist de validação
- [ ] Motivo para local registrado.
- [ ] Serviço preso a endereço local.
- [ ] Telemetria desligada.
- [ ] Modelo adequado à tarefa e à memória.
- [ ] Documento longo dividido e resumido por parte.
