# Referência — App Windows com Electron

> **Quando carregar:** o usuário quer app desktop para Windows a partir de app web.
> **Não carregar:** para publicar instalador assinado; use `app_release_guide.md`.

## Índice
1. Estrutura Electron
2. Processo principal e renderer
3. Segurança da janela
4. Arquivo local e atualização
5. Empacotamento
6. Exemplo de projeto
7. Checklist de validação

## 1. Estrutura Electron
```
main.js         processo principal
preload.js      ponte segura
src/            interface web
dist/           build web
package.json
```

## 2. Processo principal e renderer
O principal abre janela e acessa o sistema. O renderer mostra a interface.

Comunicação por IPC com canais nomeados. Exponha funções específicas, não o módulo inteiro.

## 3. Segurança da janela
```
webPreferences: {
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  preload: path.join(__dirname, 'preload.js')
}
```

- Nunca habilite `nodeIntegration` com conteúdo remoto.
- Valide todo canal IPC no principal.
- Bloqueie navegação para domínio desconhecido.
- Use `shell.openExternal` para link externo.

## 4. Arquivo local e atualização
- Dado do usuário em pasta de aplicação, não ao lado do executável.
- Atualização assinada; sem assinatura, o Windows alerta.
- Guarde versão no arquivo de configuração para migração.

## 5. Empacotamento
- Ferramenta de build gera instalador `.exe`.
- Defina ícone, nome, versão e fabricante.
- Teste em máquina limpa, sem Node instalado.
- Tamanho típico: 80 a 150 MB.

## 6. Exemplo de projeto
**App:** controle de despesas offline.

1. Build web em `dist`.
2. `main.js` cria janela 1200 × 800, mínimo 900 × 600.
3. `preload.js` expõe `salvarArquivo` e `abrirArquivo`.
4. Dados em `%APPDATA%/ControleDespesas`.
5. Empacotar instalador com ícone.
6. Testar em máquina sem Node.

**Erro comum:** tela branca por caminho errado do `dist` no pacote.

**Teste de segurança:** confirmar que `require` não existe no renderer.

## Checklist de validação
- [ ] Estrutura com principal, preload e renderer.
- [ ] `contextIsolation` e `sandbox` ligados.
- [ ] IPC com canais nomeados e validados.
- [ ] Dado em pasta do usuário.
- [ ] Instalador testado em máquina limpa.
