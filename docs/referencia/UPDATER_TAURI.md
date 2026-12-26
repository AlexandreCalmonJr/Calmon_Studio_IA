# Updater Tauri 2 (Fase 8)

**Estado (2026-12-26):** scaffolding implementado e **desligado por padrão**. `createUpdaterArtifacts` está falso porque ainda não há chave de assinatura nem endpoint de release configurados. O app compila, abre e
funciona normalmente com `plugins.updater.pubkey` vazia; nenhuma chave é exigida para desenvolver.
A ativação real depende de gerar o par de chaves, configurar a pública e publicar um `latest.json`
assinado.

## 1. Como funciona

| Situação | Comportamento |
|---|---|
| `pubkey` vazia (ou só espaços) **ou** `endpoints` vazio | Updater **desativado** em runtime. Loga `Updater desativado: ...` no setup, sem panic. O item de tray não aparece e o comando `check_for_updates` responde `{ "status": "disabled" }`. |
| `pubkey` real + endpoint(s) | Updater **habilitado**: aparece "Verificar atualizações" no tray e o comando `check_for_updates` consulta o manifest. |

Fluxo de uma atualização (sempre com consentimento):

1. Consulta o endpoint (`check`), comparando a versão do app (`tauri.conf.json`) com a anunciada.
2. Valida o manifest cru (`version`, `url`, `signature`) antes de baixar qualquer byte.
3. Se houver versão **estritamente maior**, abre um diálogo nativo: **Baixar e instalar** / **Agora não**.
4. Só após o "sim", baixa o artefato e verifica a **assinatura minisign** com a chave pública.
5. Encerra o sidecar Node com shutdown gracioso (checkpoint WAL + close do SQLite) para preservar o banco.
6. Entrega ao instalador. No Windows o plugin lança o instalador e sai (`std::process::exit(0)`); no
   Linux/macOS o app reinicia para carregar a versão nova.

Nunca há instalação silenciosa, downgrade nem instalação de artefato sem assinatura válida.

Código:

- `src-tauri/src/runtime/update.rs` — política pura (config habilitada, versão, manifest, mensagem) e testes.
- `src-tauri/src/commands/updater.rs` — comando `check_for_updates`, ação do tray, diálogos e instalação.
- `src-tauri/src/commands/system.rs` — item "Verificar atualizações" no tray (só quando habilitado).
- `src-tauri/capabilities/default.json` — apenas `updater:allow-check`; baixar/instalar não é exposto ao frontend.

## 2. Configuração (`src-tauri/tauri.conf.json`)

```json
"bundle": { "createUpdaterArtifacts": false },
"plugins": {
  "updater": {
    "endpoints": [
      "https://github.com/OWNER/Calmon_Studio_IA/releases/latest/download/latest.json"
    ],
    "pubkey": ""
  }
}
```

- `OWNER` continua como placeholder: preencher com o dono real do repositório quando o updater for ativado.
- `createUpdaterArtifacts: false` mantém os bundles sem arquivos `.sig` até configurar assinatura e publicação.
- `pubkey` é a chave **pública** (uma linha só, sem quebras). Vazia = desligado.

## 3. Gerar as chaves

Na raiz do repositório (Tauri CLI já está em `devDependencies`):

```powershell
npx tauri signer generate -w "$env:USERPROFILE\.tauri\calmon-updater.key"
```

> Se o PowerShell bloquear `npx.ps1` (execution policy), use
> `node node_modules/@tauri-apps/cli/tauri.js signer generate -w "$env:USERPROFILE\.tauri\calmon-updater.key"`.

- Pedirá uma senha (pode ser vazia em desenvolvimento, mas **use senha** em produção).
- Gera a privada (`calmon-updater.key`) e a pública (`calmon-updater.key.pub`).
- `-w` grava a privada fora do repositório; sem `-w` o CLI imprime as chaves no terminal.

## 4. Onde guardar a chave privada (NUNCA no repo)

- Local de desenvolvimento: `%USERPROFILE%\.tauri\calmon-updater.key` (fora do repo).
- Produção: **segredo do CI** (`TAURI_SIGNING_PRIVATE_KEY`) e cópia de backup em cofre de senhas
  ou storage cifrado da organização. Nunca em `src-tauri/`, nunca em commit, nunca em log.
- Se a privada vazar, qualquer um consegue assinar updates que os clientes aceitariam: revogar,
  gerar novo par e publicar uma versão intermediária assinada com a chave antiga antes de trocar a
  pública (clientes antigos só confiam na pública embutida neles).

## 5. Configurar a pública

Cole o conteúdo do arquivo `.pub` em `plugins.updater.pubkey` (uma linha). Para CI sem editar o
repositório, dá para sobrescrever a config via variável `TAURI_CONFIG` (merge JSON) antes do build.

## 6. CI (build assinado)

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = "<conteúdo ou caminho da privada>"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<senha>"
npm run desktop:tauri:build
```

- Os dois segredos vêm do cofre do CI, nunca do `tauri.conf.json`.
- `TAURI_SIGNING_PRIVATE_KEY` aceita o conteúdo da chave ou um caminho de arquivo.
- O build gera instalador + `.sig` (NSIS/MSI no Windows, AppImage/deb no Linux, dmg no macOS).

## 7. Publicar o `latest.json`

O endpoint acima aponta para o asset `latest.json` da release mais recente. Formato (manifest
estático por plataforma):

```json
{
  "version": "0.2.0",
  "notes": "Correções e melhorias",
  "pub_date": "2026-12-16T00:00:00Z",
  "platforms": {
    "windows-x86_64": {
      "signature": "<conteúdo do .sig do instalador NSIS>",
      "url": "https://github.com/OWNER/Calmon_Studio_IA/releases/download/v0.2.0/Calmon.Studio_0.2.0_x64-setup.exe"
    },
    "linux-x86_64": {
      "signature": "<conteúdo do .sig do AppImage>",
      "url": "https://github.com/OWNER/Calmon_Studio_IA/releases/download/v0.2.0/calmon-studio_0.2.0_amd64.AppImage"
    }
  }
}
```

- A chave de plataforma segue `{os}-{arch}` (`windows-x86_64`, `linux-x86_64`, `darwin-aarch64`…).
- O `version` do `latest.json` deve ser igual à versão do build; o updater só aceita versão maior.
- A `signature` é o **conteúdo** do arquivo `.sig`, não o caminho.
- Publique o `latest.json` como asset da release (o endpoint usa `/releases/latest/download/latest.json`).
- O endpoint é HTTPS; HTTP só em dev, com `dangerousInsecureTransportProtocol` (nunca em produção).

## 8. Política de atualização

- **Não instalar silenciosamente**: todo download/instalação passa pelo diálogo de consentimento;
  o `--force`/silent do instalador do Windows não é usado para iniciar a atualização.
- **Assinatura obrigatória**: o artefato só é instalado após verificação minisign com a pública.
- **Sem downgrade**: só versão estritamente maior (comparação semver oficial).
- **Preservar dados**: banco SQLite, `calmon-brain` e configurações ficam em `app_data_dir`, fora do
  diretório de instalação; o sidecar é encerrado com checkpoint/close antes do instalador rodar.
- **Consentimento e reinício**: o usuário vê a versão nova e as notas antes de aceitar; o app reinicia
  para concluir.
- **Capabilities mínimas**: o frontend só recebe `updater:allow-check`; instalar é exclusivo do Rust.

## 9. Testes e verificação

```powershell
cd src-tauri
cargo check
cargo test
```

Cobertura atual dos testes do updater (fakes, sem rede):

- parsing de versão (`1.2.3`, `v1.2.3`, pré-release) e rejeição de vazio/inválido;
- decisão: versão maior → atualizar; igual, menor ou pré-release → não atualizar;
- manifest estático (`platforms`), dinâmico (`url`/`signature`), JSON inválido, versão ausente/inválida,
  sem artefato e artefato sem url/assinatura;
- configuração: sem config, pubkey vazia/em branco e sem endpoints → desligado; pubkey + endpoint → ligado;
- serialização do contrato do comando e exclusão mútua da trava de execução.

Teste manual (quando houver chave): subir um servidor local HTTPS (ou HTTP em dev com a flag) com
`latest.json` apontando para um build assinado de versão maior e conferir tray + comando.

## 10. Riscos e pendências

| Risco / pendência | Observação |
|---|---|
| Chave privada comprometida | Rotação é dolorosa (pública embutida); cofre + backup são obrigatórios. |
| Endpoint placeholder (`OWNER`) | Precisa do repositório real antes de ativar. |
| `pubkey` vazia em release | Updater fica desligado e loga; não quebra o app, mas não atualiza. |
| Artefatos maiores | `createUpdaterArtifacts` gera `.sig`/pacotes extras no build. |
| Teste real de atualização | Pendente: publicar duas versões assinadas e validar Windows/Linux. |
| Runtime Python no pacote | Pendência separada da Fase 8 (ver plano consolidado). |
| Linux/macOS | Instalação sem sair do processo; o código reinicia via `app.restart()`. |
