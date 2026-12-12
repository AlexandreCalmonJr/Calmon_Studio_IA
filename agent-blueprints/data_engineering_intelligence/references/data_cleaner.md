# Referência — Limpeza de Dados

> **Quando carregar:** a base tem ausente, duplicata, formato inconsistente ou texto solto.
> **Não carregar:** para definir regra de qualidade; use `quality_rules.md`.

## Índice
1. Ordem da limpeza
2. Ausente: quando preencher
3. Duplicata
4. Texto e categoria
5. Número e data
6. Exemplo de limpeza
7. Checklist de validação

## 1. Ordem da limpeza
1. Tipo da coluna.
2. Duplicata.
3. Ausente.
4. Padronização de texto.
5. Valor extremo.

Limpar antes de corrigir tipo gera retrabalho. “1.200” em texto não é número.

## 2. Ausente: quando preencher
- Não preencha se o dado não existe. Zero é informação; vazio é falta.
- Preencha com mediana quando a falta é pequena e aleatória.
- Crie coluna “era_ausente” quando a ausência pode explicar o alvo.
- Acima de 30% de ausente, avalie descartar a coluna.

Nunca preencha com média sem avisar no relatório.

## 3. Duplicata
Chave de negócio: nota fiscal, pedido, combinação de data e valor.

- Conte duplicata por chave, não por linha inteira.
- Duplicata com valor diferente é caso de revisão, não de remoção automática.
- Registre quantas linhas saíram e qual valor foi afetado.

## 4. Texto e categoria
- Remova espaço no início e no fim.
- Padronize maiúscula e minúscula.
- Unifique sinônimos: “SP”, “S. Paulo”, “São Paulo”.
- Cuidado com acento; pode haver duas grafias.
- Nunca altere nome próprio de cliente sem registro.

## 5. Número e data
- Remova separador de milhar antes de converter.
- Troque vírgula decimal por ponto.
- Data em formato ISO (AAAA-MM-DD) evita ambiguidade.
- Valide intervalo: idade entre 0 e 120, valor não negativo onde faz sentido.
- Marque data impossível em vez de corrigir por suposição.

## 6. Exemplo de limpeza
**Base:** 10.000 linhas de pedidos.

- 240 linhas com valor em texto “1.200,50” → convertidas para número.
- 18 duplicatas por nota fiscal, R$ 12.400 → removidas após conferência.
- 6% de ausente em “telefone” → mantido vazio, com coluna de contato preferido.
- 320 linhas com estado “SP”, “sp”, “S.Paulo” → unificadas para “SP”.
- 4 linhas com data 31/02 → marcadas como inválidas, sem correção automática.

**Resultado:** 9.982 linhas válidas, 4 marcadas para revisão.

**Registro:** planilha de log com o que mudou em cada etapa.

## Checklist de validação
- [ ] Tipos corrigidos antes da limpeza.
- [ ] Duplicata contada por chave de negócio.
- [ ] Ausente tratado com critério e registro.
- [ ] Texto padronizado sem perder informação.
- [ ] Log da limpeza com linhas afetadas.
