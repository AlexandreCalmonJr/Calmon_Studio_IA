# Referência — Inspecionar PDF com Segurança

> **Quando carregar:** o usuário recebeu PDF desconhecido, quer extrair texto ou conferir risco.
> **Não carregar:** para revisar contrato ou conteúdo jurídico.

## Índice
1. Risco de PDF
2. Inspeção sem abrir
3. Metadado
4. Texto e imagem
5. Script e anexo embutido
6. Exemplo de inspeção
7. Checklist de validação

## 1. Risco de PDF
PDF pode conter: script, arquivo embutido, link para site malicioso, formulário que envia dado, imagem com conteúdo ativo.

Visualizador atualizado reduz risco, mas não elimina. Inspecione antes.

## 2. Inspeção sem abrir
1. Copie para pasta isolada.
2. Calcule hash e consulte em base pública.
3. Leia metadado com ferramenta de linha de comando.
4. Extraia texto sem renderizar.
5. Só abra em visualizador atualizado, com proteção ligada.

Hash antes de qualquer abertura é a regra.

## 3. Metadado
Verifique: autor, ferramenta que gerou, data de criação e modificação, versão do formato.

Sinal de alerta: ferramenta incomum, data futura, autor vazio em documento oficial, versão muito antiga.

Metadado também é dado pessoal. Não publique PDF com autor e caminho interno.

## 4. Texto e imagem
- Extraia texto para conferir conteúdo sem renderizar.
- PDF só com imagem exige leitura visual; trate como desconhecido até conferir.
- Procure texto branco sobre branco e fonte de 1 ponto: técnica de esconder conteúdo.
- Confira se o texto extraído bate com o que aparece na tela.

## 5. Script e anexo embutido
Procure marcador de JavaScript, ação automática ao abrir, formulário e arquivo anexado.

Documento legítimo de nota fiscal e contrato raramente precisa de script.

Se houver script: não abra, avise o remetente por outro canal e descarte.

## 6. Exemplo de inspeção
**Arquivo:** `comprovante.pdf`, 2,1 MB, recebido por e-mail não solicitado.

**Metadado:** gerado por ferramenta de edição de imagem, autor vazio, data de 2031.

**Texto:** extração retornou apenas “clique para visualizar”.

**Estrutura:** contém JavaScript e um link para domínio recém-criado.

**Avaliação:** malicioso provável. Não abrir.

**Ação:** não abrir, registrar hash, bloquear remetente, avisar o usuário e descartar o arquivo.

**Se fosse legítimo:** abrir em visualizador atualizado, com proteção, e conferir o texto extraído.

## Checklist de validação
- [ ] Hash calculado antes de abrir.
- [ ] Metadado lido.
- [ ] Texto extraído sem renderizar.
- [ ] Script e anexo verificados.
- [ ] Arquivo suspeito descartado, não aberto.
