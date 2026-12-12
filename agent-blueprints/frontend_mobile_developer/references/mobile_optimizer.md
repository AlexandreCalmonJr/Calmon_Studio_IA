# Referência — Desempenho e Acessibilidade no Mobile

> **Quando carregar:** a tela demora, trava no celular ou precisa ser legível em tela pequena.
> **Não carregar:** para criar tela nova; use o fluxo de patch do agente.

## Índice
1. Medir antes de otimizar
2. Imagem e fonte
3. Lista longa
4. Toque e área clicável
5. Acessibilidade
6. Exemplo de ajuste
7. Checklist de validação

## 1. Medir antes de otimizar
Meça em celular intermediário, com rede 4G simulada.

- Tempo até aparecer conteúdo útil.
- Quadros por segundo ao rolar.
- Tamanho do pacote inicial.
- Número de requisições na abertura.

Sem medida, otimização é chute.

## 2. Imagem e fonte
- Imagem no tamanho em que é exibida, não 3 vezes maior.
- Formato moderno e carregamento sob demanda.
- Use `srcset` para telas de densidade diferente.
- Fonte: no máximo duas famílias e apenas os pesos usados.
- Ícone em SVG, não em PNG grande.

## 3. Lista longa
- Virtualize lista com mais de 50 itens.
- Pagine ou carregue mais ao rolar; não renderize 1.000 itens.
- Evite sombra e filtro por item; pesa na rolagem.
- Mantenha altura fixa por item quando possível.

## 4. Toque e área clicável
- Área mínima de 44 × 44 px.
- Espaço de 8 px entre alvos.
- Botão principal ao alcance do polegar.
- Feedback visual em até 100 ms no toque.

## 5. Acessibilidade
- Texto mínimo de 14 px; corpo de 16 px.
- Contraste de 4,5:1 no texto.
- Rótulo em todo campo. Placeholder não é rótulo.
- Ordem de foco lógica e foco visível.
- Não use só cor para indicar erro.
- Respeite o tamanho de fonte do sistema.

## 6. Exemplo de ajuste
**Problema:** lista de pedidos trava ao rolar em celular de 4 GB.

**Medidas:** 12 fps na rolagem, pacote inicial de 3,8 MB, 240 imagens de 1.200 px na tela.

**Ações**
1. Virtualizar lista: renderizar 12 itens visíveis.
2. Reduzir imagem para 320 px e carregar sob demanda.
3. Trocar sombra por borda de 1 px.
4. Remover filtro de desfoque no cabeçalho.

**Resultado:** 58 fps, pacote inicial de 1,1 MB.

## Checklist de validação
- [ ] Medição em aparelho intermediário.
- [ ] Imagem no tamanho de exibição.
- [ ] Lista longa virtualizada.
- [ ] Área de toque de 44 px.
- [ ] Contraste e rótulo em todos os campos.
