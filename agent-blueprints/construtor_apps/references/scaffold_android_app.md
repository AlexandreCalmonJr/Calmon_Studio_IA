# Referência — App Android com Capacitor

> **Quando carregar:** o usuário quer transformar app web em app Android ou criar projeto novo.
> **Não carregar:** para publicar na loja; use `app_release_guide.md`.

## Índice
1. Pré-requisitos
2. Estrutura do projeto
3. Configuração do Capacitor
4. Permissão e plugin
5. Diferenças do navegador
6. Exemplo de projeto
7. Checklist de validação

## 1. Pré-requisitos
- Node e gerenciador de pacote instalados.
- Android Studio com SDK, JDK 17 e emulador.
- App web compilado gerando pasta estática.

Sem build web funcionando, o Capacitor não tem o que empacotar.

## 2. Estrutura do projeto
```
app/
  src/            código web
  dist/           build web
  android/        projeto nativo gerado
  capacitor.config.ts
```

`android/` é gerado. Não edite arquivo dentro dele sem necessidade.

## 3. Configuração do Capacitor
```
appId: com.empresa.app
appName: Nome do App
webDir: dist
bundledWebRuntime: false
```

`appId` não muda depois de publicado. Erro aqui exige app novo na loja.

## 4. Permissão e plugin
- Câmera, arquivo, notificação exigem plugin e permissão declarada.
- Peça permissão no contexto de uso, não na abertura.
- Explique o motivo em uma frase antes do pedido.
- Teste negar permissão: o app não pode quebrar.

## 5. Diferenças do navegador
- Sem `window.open` confiável; use navegador interno.
- Armazenamento pode ser limpo pelo sistema; use armazenamento seguro para token.
- Voltar do Android precisa de tratamento.
- Teclado cobre campo no fim da tela.
- Requisição HTTP em claro é bloqueada por padrão.

## 6. Exemplo de projeto
**App:** lista de tarefas offline.

1. Build web em `dist`.
2. `npx cap add android`.
3. `npx cap sync`.
4. Configurar armazenamento local para tarefas.
5. Testar em emulador com modo avião.
6. Testar botão voltar em cada tela.

**Resultado esperado:** tarefa criada offline aparece ao reabrir o app.

**Erro comum:** branco na tela por caminho errado em `webDir`.

## Checklist de validação
- [ ] Build web funcionando.
- [ ] `appId` definitivo.
- [ ] Permissão no contexto e com motivo.
- [ ] Teste com permissão negada.
- [ ] Teste offline e botão voltar.
