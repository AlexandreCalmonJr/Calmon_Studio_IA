# Referência — Rodar Testes e Ler Falha

> **Quando carregar:** a suíte falhou, o teste pisca ou a correção não passa.
> **Não carregar:** para planejar cobertura; use `e2e_planner.md`.

## Índice
1. Rode só o que importa
2. Leia a falha inteira
3. Falha real contra teste frágil
4. Falha intermitente
5. Regra de ouro da correção
6. Exemplo de falha
7. Checklist de validação

## 1. Rode só o que importa
Correção local: rode o arquivo afetado. Antes de mesclar: rode a suíte inteira.

Comando por nome do teste reduz tempo de retorno. Rode a suíte completa no fim, uma vez.

## 2. Leia a falha inteira
Ordem: nome do teste, mensagem, primeira linha do seu código na pilha, valor esperado contra recebido.

Se a mensagem for vaga, o problema é do teste, não do código.

## 3. Falha real contra teste frágil
Sinais de teste frágil:

- Depende de horário atual.
- Espera texto que muda com tradução.
- Usa espera fixa de 2 segundos.
- Depende da ordem de execução.
- Compara objeto inteiro quando importa só um campo.

Sinais de falha real: o valor esperado mudou de forma coerente com a mudança de código.

## 4. Falha intermitente
Rode 10 vezes. Se falhar 1 em 10, é intermitente.

Procure: corrida entre requisições, dado compartilhado, serviço externo, timeout curto.

Corrija a causa. Aumentar timeout esconde o problema.

## 5. Regra de ouro da correção
Nunca apague asserção para o teste passar. Nunca marque como `skip` sem registro.

Corrija o código ou corrija o teste com justificativa. As duas coisas são legítimas; esconder, não.

## 6. Exemplo de falha
```
✖ cria pedido com quantidade 1
  AssertionError: expected 422 to equal 201
  at orders.test.ts:31
```

**Leitura:** o servidor devolveu 422 para uma entrada que deveria ser válida.

**Investigação:** a validação nova exige `quantidade > 0` e inteiro. O teste envia `quantidade: "1"` como texto.

**Diagnóstico:** o teste estava errado ao enviar texto; a validação está correta.

**Correção:** enviar número no teste e adicionar um caso separado para texto, esperando 422.

**Resultado:** 3 testes passam, incluindo o novo caso de tipo errado.

## Checklist de validação
- [ ] Teste afetado identificado.
- [ ] Mensagem e pilha lidas por inteiro.
- [ ] Teste frágil separado de falha real.
- [ ] Intermitência reproduzida 10 vezes.
- [ ] Nenhuma asserção removida para passar.
