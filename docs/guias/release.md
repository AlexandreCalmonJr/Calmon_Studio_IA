# Release & Auto-Update — Calmon Studio Desktop

Este documento descreve o fluxo de geração e publicação de releases do Calmon Studio.
O auto-update usa `electron-updater` com feed GitHub Releases (`package.json > build.publish`).

## Pré-requisitos

- `GH_TOKEN` (ou `GITHUB_TOKEN`) com permissão de escrita em `AlexandreCalmonJr/Frontend_JarvisHub`.
- Versão atualizada em `package.json` (`version`).
- Build limpo: `npm ci` e `npm run typecheck`.

## Gerar instaladores

```bash
# Windows (NSIS + portable)
npm run desktop:win

# Linux (AppImage)
npm run desktop:linux

# macOS (dmg + zip)
npm run desktop:mac
```

Os artefatos são gerados em `dist-desktop/` (ou no diretório configurado em `build.directories.output`).

## Publicar no GitHub Releases

Com `GH_TOKEN` definido no ambiente:

```bash
npx electron-builder --publish always --win nsis portable
```

O `electron-builder` publica automaticamente:

- instalador (`Calmon-Studio-<versao>-x64-nsis.exe`)
- pacote portable
- `latest.yml` (Windows), `latest-linux.yml` / `latest-mac.yml` conforme plataforma
- arquivos `.blockmap` para download incremental

## Verificações de segurança

- O feed deve ser estritamente HTTPS (GitHub Releases atende).
- `electron-updater` valida o `sha512` presente no `latest.yml`; não publique arquivos editados manualmente após o build.
- O prompt de atualização é não intrusivo: “Reiniciar e Atualizar” ou “Depois”.
- A verificação automática ocorre na inicialização e a cada 6 horas em background.

## Rollback

1. Remova/desmarque o release problemático no GitHub.
2. Publique uma versão superior com a correção (`version` maior).
3. Nunca reutilize a mesma versão: o `latest.yml` aponta para o artefato mais recente.
