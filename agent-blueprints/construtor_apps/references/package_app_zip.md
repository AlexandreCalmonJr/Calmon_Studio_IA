# Referência — Empacotar Projeto em ZIP

> **Quando carregar:** o usuário quer entregar o projeto, arquivar versão ou enviar para outra pessoa.
> **Não carregar:** para gerar instalador da loja; use `app_release_guide.md`.

## Índice
1. O que entra no pacote
2. O que nunca entra
3. Nome e versão
4. Instruções de uso
5. Verificação
6. Exemplo de pacote
7. Checklist de validação

## 1. O que entra no pacote
- Código-fonte e configuração pública.
- Arquivo de dependência (`package.json` e lock).
- Leia-me com como rodar.
- Arquivo de exemplo de ambiente, sem valor real.
- Licença, se houver.

## 2. O que nunca entra
- `.env` com chave real.
- `node_modules` e pasta de build.
- Banco local com dado de cliente.
- Chave de assinatura.
- Arquivo de log.
- Configuração pessoal da máquina.

Vazamento em ZIP é comum e silencioso. Revise a lista de arquivos antes.

## 3. Nome e versão
`projeto-nome-1.4.0-2026-12-12.zip`

Data no nome evita confusão entre versões baixadas.

## 4. Instruções de uso
Leia-me com: pré-requisito, comando de instalação, comando de execução, como rodar teste e onde configurar ambiente.

Instrução curta e testada. Se o leia-me pede comando que não existe, o pacote está quebrado.

## 5. Verificação
1. Descompacte em pasta nova.
2. Siga o leia-me sem consultar nada.
3. Rode teste.
4. Confirme que nenhum segredo está no pacote.

## 6. Exemplo de pacote
```
controle-despesas-1.0.0-2026-12-12.zip
  src/
  package.json
  package-lock.json
  .env.example
  README.md
  LICENSE
```

**README**
1. Instalar Node 22.
2. `npm ci`
3. Copiar `.env.example` para `.env` e preencher a chave.
4. `npm run dev`
5. `npm test`

**Verificação:** extraído em pasta nova, os 5 passos funcionaram.

## Checklist de validação
- [ ] Código, lock e leia-me no pacote.
- [ ] Nenhum segredo ou dado real.
- [ ] Nome com versão e data.
- [ ] Leia-me testado em pasta limpa.
- [ ] Teste rodando após extrair.
