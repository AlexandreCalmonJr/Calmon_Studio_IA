# Referência — Imagem em Alta Resolução

> **Quando carregar:** o usuário precisa de imagem para impressão, banner grande ou tela 4K.
> **Não carregar:** para rascunho rápido de ideia; use `generate_studio_image.md`.

## Índice
1. Resolução por uso
2. Proporção antes do tamanho
3. Prompt com detalhe
4. Nitidez e artefato
5. Preparar para impressão
6. Exemplo de prompt
7. Checklist de validação

## 1. Resolução por uso
| Uso | Largura mínima |
|---|---|
| Rede social | 1.080 px |
| Slide 16:9 | 1.920 px |
| Banner de site | 2.560 px |
| Impressão A4 a 300 dpi | 2.480 px |
| Impressão A3 a 300 dpi | 3.508 px |

Acima de 4.000 px, o ganho visual é pequeno e o arquivo pesa.

## 2. Proporção antes do tamanho
Defina a proporção primeiro: 16:9, 4:5, 1:1, 3:2. Cortar depois perde composição.

Para impressão, pergunte o tamanho final em centímetros e a resolução exigida pela gráfica.

## 3. Prompt com detalhe
Ordem que funciona: sujeito, ação, ambiente, luz, lente ou textura, estilo, proporção.

Detalhe aumenta controle: “luz lateral suave de janela à esquerda” rende mais que “boa iluminação”.

Evite lista de 40 adjetivos. O modelo dilui.

## 4. Nitidez e artefato
Sinais de problema: mão com seis dedos, texto embaralhado, borda serrilhada, fundo repetido.

Correção: gerar de novo com prompt mais simples, ou pedir variação do mesmo prompt.

Não prometa nitidez perfeita em rosto pequeno dentro de cena ampla.

## 5. Preparar para impressão
- Converta para CMYK quando a gráfica pedir.
- Sangria de 3 mm em material impresso.
- Arquivo TIFF ou PNG sem perda para impressão.
- Verifique se o preto não ficou lavado.

## 6. Exemplo de prompt
**Uso:** capa de catálogo A4, impressão.

“Prato de cerâmica com legumes assados visto de cima, mesa de madeira clara, luz natural lateral, sombra suave, fundo com espaço para texto no canto superior direito, foto editorial, 3:4.”

**Ajuste:** se a sombra ficou dura, peça “luz difusa de janela, sombra suave”.

## Checklist de validação
- [ ] Resolução adequada ao uso final.
- [ ] Proporção definida antes da geração.
- [ ] Prompt com luz e enquadramento.
- [ ] Sem artefato evidente em mão, texto e borda.
- [ ] Arquivo preparado para impressão quando necessário.
