# Referência — Guia de Refatoração

> **Quando carregar:** o código funciona, mas está difícil de manter, testar ou mudar.
> **Não carregar:** para corrigir bug específico.

## Índice
1. Sinal de que precisa refatorar
2. Pré-requisito: teste
3. Passo pequeno
4. Padrões que resolvem
5. Quando parar
6. Exemplo de refatoração
7. Checklist de validação

## 1. Sinal de que precisa refatorar
- Mudança pequena exige editar 5 arquivos.
- Função com mais de 60 linhas e vários níveis de if.
- Nome que não diz o que faz.
- Duplicação de regra em dois lugares.
- Teste difícil de escrever.

Refatorar sem esses sinais é gosto pessoal.

## 2. Pré-requisito: teste
Antes de mexer, cubra o comportamento atual. Refatoração não muda resultado.

Se não há teste, escreva um teste de caracterização que registra o comportamento de hoje, inclusive o estranho.

## 3. Passo pequeno
Cada passo mantém o sistema funcionando e os testes verdes.

Sequência: extrair função, renomear, mover para módulo, remover duplicata.

Não faça os quatro de uma vez.

## 4. Padrões que resolvem
- **Extrair função:** bloco com nome próprio.
- **Guard clause:** retorno cedo em vez de if aninhado.
- **Substituir condicional por mapa:** muitos if com mesma forma.
- **Introduzir parâmetro:** tirar valor fixo de dentro da função.
- **Mover regra para o domínio:** tirar cálculo da rota.

## 5. Quando parar
Pare quando o código ficou fácil de mudar para a próxima tarefa.

Refatoração infinita não entrega valor. Marque o que ficou para depois.

## 6. Exemplo de refatoração
**Antes**
```
function processar(pedido) {
  if (pedido) {
    if (pedido.itens && pedido.itens.length > 0) {
      let total = 0;
      for (const item of pedido.itens) {
        if (item.quantidade > 0) {
          total += item.preco * item.quantidade;
        }
      }
      if (total > 0) {
        return { ok: true, total };
      } else return { ok: false, erro: 'total_invalido' };
    } else return { ok: false, erro: 'sem_itens' };
  } else return { ok: false, erro: 'pedido_ausente' };
}
```

**Depois**
```
const calcularTotal = (itens = []) =>
  itens.filter((i) => i.quantidade > 0).reduce((s, i) => s + i.preco * i.quantidade, 0);

function processar(pedido) {
  if (!pedido) return { ok: false, erro: 'pedido_ausente' };
  if (!pedido.itens?.length) return { ok: false, erro: 'sem_itens' };
  const total = calcularTotal(pedido.itens);
  if (total <= 0) return { ok: false, erro: 'total_invalido' };
  return { ok: true, total };
}
```

**Ganho:** cálculo testável isolado, leitura linear, mesmo resultado.

## Checklist de validação
- [ ] Sinal de refatoração identificado.
- [ ] Teste de comportamento antes de mexer.
- [ ] Passos pequenos com suíte verde.
- [ ] Duplicação removida.
- [ ] Parada definida.
