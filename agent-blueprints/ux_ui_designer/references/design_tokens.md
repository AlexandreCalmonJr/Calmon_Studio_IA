# Referência — Design Tokens, Cor e Tipografia

> **Quando carregar:** o usuário quer definir paleta, escala de texto ou padronizar componentes.
> **Não carregar:** para desenhar tela específica; use `wireframe_spec.md`.

## Índice
1. O que é token
2. Escala de cor
3. Contraste e acessibilidade
4. Escala tipográfica
5. Espaçamento e raio
6. Exemplo de conjunto
7. Checklist de validação

## 1. O que é token
Token é valor nomeado por função, não por aparência: `color-text-primary`, não `azul-escuro`.

Isso permite trocar tema sem reescrever tela.

Categorias: cor, tipografia, espaço, raio, sombra, movimento.

## 2. Escala de cor
Monte por função:

- Fundo: `surface`, `surface-raised`.
- Texto: `text-primary`, `text-secondary`, `text-muted`.
- Ação: `accent`, `accent-hover`, `accent-pressed`.
- Estado: `success`, `warning`, `danger`, `info`.
- Borda: `border-subtle`, `border-strong`.

Uma cor de destaque só. Duas cores de destaque competem e confundem.

## 3. Contraste e acessibilidade
- Texto normal: contraste mínimo 4,5:1.
- Texto grande (24 px ou 18 px em negrito): 3:1.
- Componente de interface: 3:1 contra o fundo.
- Nunca use cor como único sinal. Erro tem ícone ou texto.

Teste com simulador de daltonismo. Vermelho e verde juntos falham para parte das pessoas.

## 4. Escala tipográfica
Escala fixa, não valores soltos:

| Token | Tamanho | Uso |
|---|---|---|
| `text-xs` | 12 px | legenda |
| `text-sm` | 14 px | apoio |
| `text-base` | 16 px | corpo |
| `text-lg` | 20 px | subtítulo |
| `text-xl` | 24 px | título de seção |
| `text-2xl` | 32 px | título de página |

Entrelinha: 1,5 no corpo, 1,2 em título. Duas famílias no máximo.

## 5. Espaçamento e raio
Espaço em múltiplos de 4: 4, 8, 12, 16, 24, 32, 48.

Raio: 4 px em campo, 8 px em cartão, 999 px em pílula. Não misture 6 e 7 px.

Sombra: uma só, sutil. Sombra forte envelhece a interface.

## 6. Exemplo de conjunto
```css
:root {
  --surface: #ffffff;
  --surface-raised: #f6f7f9;
  --text-primary: #12161c;
  --text-secondary: #4a5361;
  --text-muted: #737c8a;
  --accent: #1f6feb;
  --accent-hover: #1858bd;
  --danger: #b3261e;
  --border-subtle: #e3e6ea;
  --space-2: 8px;
  --space-4: 16px;
  --radius-card: 8px;
  --font-body: 16px/1.5 system-ui, sans-serif;
}
```

Contraste de `--text-secondary` sobre `--surface`: 7,1:1. `--accent` sobre branco: 4,6:1.

## Checklist de validação
- [ ] Tokens nomeados por função.
- [ ] Uma cor de destaque.
- [ ] Contraste verificado nos pares principais.
- [ ] Escala tipográfica fechada.
- [ ] Espaçamento em múltiplos de 4.
