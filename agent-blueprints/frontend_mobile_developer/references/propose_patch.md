# Referência — Propor Patch de Front-end

> **Quando carregar:** o usuário pede correção ou melhoria em tela, componente ou estilo.
> **Não carregar:** para revisão de diff já feito; use o agente de revisão.

## Índice
1. Ler antes de mudar
2. Escopo mínimo
3. Formato do patch
4. Estado e efeito
5. Acessibilidade e responsivo
6. Exemplo de patch
7. Checklist de validação

## 1. Ler antes de mudar
Localize o componente, o estilo e quem usa. Mudança em componente compartilhado afeta outras telas.

Procure teste existente. Se há, rode antes e depois.

## 2. Escopo mínimo
Corrija o problema pedido. Refatoração grande vai em outro patch.

Não renomeie arquivo, não troque biblioteca e não reformate o arquivo inteiro no mesmo patch.

## 3. Formato do patch
1. O que muda e por quê, em duas frases.
2. Arquivos tocados.
3. Diff por arquivo.
4. Como testar em 3 passos.
5. Risco e como reverter.

## 4. Estado e efeito
- Estado derivado não precisa de `useState`.
- Efeito só para sincronizar com fora do React.
- Limpe timer e listener no retorno do efeito.
- Evite estado duplicado; uma fonte de verdade.

## 5. Acessibilidade e responsivo
- Todo botão com rótulo acessível.
- Foco visível.
- Layout em 360 px sem rolagem horizontal.
- Imagem com texto alternativo.
- Teste com teclado.

## 6. Exemplo de patch
**Problema:** botão “Salvar” fica desabilitado sem explicar o motivo.

**Mudança:** o botão continua desabilitado, mas mostra texto de apoio quando falta campo obrigatório.

```
Arquivos: src/features/form/SaveButton.tsx, SaveButton.test.tsx
```

**Antes**
```
<button disabled={!valid}>Salvar</button>
```

**Depois**
```
<button disabled={!valid} aria-describedby="save-hint">Salvar</button>
<span id="save-hint">{valid ? '' : 'Preencha nome e e-mail para salvar.'}</span>
```

**Testar**
1. Abrir formulário vazio e conferir o texto.
2. Preencher os dois campos e ver o botão ativo.
3. Navegar por teclado e confirmar o foco.

**Risco:** baixo. Reverter é remover o texto de apoio.

## Checklist de validação
- [ ] Componente e usos verificados.
- [ ] Escopo mínimo respeitado.
- [ ] Patch com arquivos, diff e teste.
- [ ] Efeito com limpeza.
- [ ] Rótulo acessível e layout em 360 px.
