# Referência — Arquitetura de ETL e ELT

> **Quando carregar:** o usuário quer mover dados entre sistemas, montar camadas ou escolher entre ETL e ELT.
> **Não carregar:** para sincronização incremental de tabela; use `sync_designer.md`.

## Índice
1. ETL ou ELT
2. Camadas de dados
3. Ingestão: lote ou fluxo
4. Transformação e idempotência
5. Custo e operação
6. Exemplo de arquitetura
7. Checklist de validação

## 1. ETL ou ELT
- **ETL:** transforma antes de carregar. Bom quando o destino é rígido ou o dado é sensível.
- **ELT:** carrega cru e transforma no destino. Padrão em armazém analítico moderno.

ELT é mais simples de manter, mas exige governança: o dado bruto fica acessível.

## 2. Camadas de dados
- **Bruto:** cópia fiel da origem, sem regra.
- **Padronizado:** tipo corrigido, nome padronizado, sem duplicata.
- **Analítico:** tabelas por assunto, prontas para consulta.
- **Apresentação:** visão para painel e área de negócio.

Cada camada tem dono e contrato. Pular camada cria retrabalho.

## 3. Ingestão: lote ou fluxo
- **Lote:** agendado, barato, tolera atraso. Bom para relatório diário.
- **Fluxo:** contínuo, mais caro, latência baixa. Bom para operação e alerta.

A maioria dos casos é lote. Fluxo só quando a decisão precisa de minutos.

## 4. Transformação e idempotência
Toda transformação precisa poder rodar duas vezes com o mesmo resultado.

- Use chave e `MERGE` ou sobrescrita de partição.
- Nomeie etapa e versione a regra.
- Reprocesso por data, não por “tudo de novo”.
- Teste a transformação com 3 casos conhecidos.

## 5. Custo e operação
- Dado bruto cresce; defina retenção.
- Consulta pesada em tabela grande custa tempo e dinheiro.
- Particione por data.
- Monitore tempo de carga e volume processado.
- Documente dono, origem e frequência de cada tabela.

## 6. Exemplo de arquitetura
**Cenário:** loja online com 3 fontes: banco transacional, planilha de custos e API de pagamento.

1. Bruto: cópia diária do banco, planilha convertida em CSV e API em JSON.
2. Padronizado: datas em ISO, valores numéricos, status em lista fechada.
3. Analítico: tabela de pedidos, tabela de custos e tabela de pagamentos.
4. Apresentação: visão de receita, margem e inadimplência.

**Frequência:** banco de hora em hora, planilha 1 vez ao dia, API a cada 15 minutos.

**Retenção:** bruto por 90 dias; analítico por 24 meses.

**Falha:** se a API falhar, o dado de pagamento fica atrasado e a visão de receita mostra aviso de “dados parciais”.

## Checklist de validação
- [ ] ETL ou ELT escolhido com motivo.
- [ ] Camadas com dono e contrato.
- [ ] Frequência por fonte definida.
- [ ] Transformação idempotente e versionada.
- [ ] Retenção e alerta de atraso previstos.
