# Referência — Publicar App Android e Windows

> **Quando carregar:** o app está pronto e o usuário quer publicar na loja ou distribuir instalador.
> **Não carregar:** para criar o projeto base; use os guias de scaffold.

## Índice
1. Antes de publicar
2. Versão e assinatura
3. Ficha da loja
4. Revisão e rejeição comum
5. Instalador Windows
6. Exemplo de publicação
7. Checklist de validação

## 1. Antes de publicar
- Fluxo principal sem erro em aparelho real.
- Permissão justificada e testada negada.
- Política de privacidade publicada.
- Textos sem erro de digitação.
- Ícone e capturas finais.

## 2. Versão e assinatura
- Android: `versionCode` inteiro crescente e `versionName` legível.
- Chave de assinatura guardada em local seguro; sem ela não há atualização.
- Windows: assinatura de código evita alerta do SmartScreen.
- Registre qual chave assinou qual versão.

## 3. Ficha da loja
- Título curto com função principal.
- Descrição em 3 parágrafos: problema, solução, benefício.
- 4 a 6 capturas mostrando o fluxo real.
- Categoria correta.
- Classificação de conteúdo honesta.

## 4. Revisão e rejeição comum
Motivos frequentes:

- Permissão sem uso claro.
- Link quebrado na política de privacidade.
- Captura que não corresponde ao app.
- Conteúdo de teste visível.
- Dado pessoal coletado sem aviso.

Corrija e reenvie com nota explicando a mudança.

## 5. Instalador Windows
- Instalador com nome e versão no arquivo.
- Teste em máquina limpa, sem dependência instalada.
- Desinstalação remove programa; dados do usuário ficam.
- Aviso de nova versão dentro do app.

## 6. Exemplo de publicação
**App:** controle de despesas.

1. Versão 1.0.0, versionCode 1.
2. Assinatura com chave guardada no cofre.
3. Ficha: título “Controle de Despesas”, descrição com problema e solução.
4. 5 capturas: início, lançamento, gráfico, filtro, resumo.
5. Política de privacidade em página pública.
6. Envio para revisão; retorno em 2 dias.
7. Instalador Windows publicado no site com hash.

**Rejeição evitada:** permissão de câmera removida do manifesto, porque o app não fotografa recibo nesta versão.

## Checklist de validação
- [ ] Fluxo principal testado em aparelho real.
- [ ] Versão e assinatura registradas.
- [ ] Ficha com captura real.
- [ ] Política de privacidade acessível.
- [ ] Instalador testado em máquina limpa.
