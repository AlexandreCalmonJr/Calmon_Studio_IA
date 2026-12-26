# Kit de beta — visão do distribuidor

> Como preparar, enviar e acompanhar o beta fechado para amigos.
> Guia do amigo: [`GUIA_BETA.md`](./GUIA_BETA.md) · Gate: [`GATE_BETA.md`](./GATE_BETA.md) · Roteiro detalhado: [`ROTEIRO_GATE_BETA.md`](./ROTEIRO_GATE_BETA.md) · Feedback: [`TEMPLATE_FEEDBACK.md`](./TEMPLATE_FEEDBACK.md)

## 1. Antes de gerar o instalador

- [ ] Versão alinhada em `package.json`, `src-tauri/Cargo.toml` e `src-tauri/tauri.conf.json` (ex.: `3.2.0`).
- [ ] Nenhuma chave, `.env` ou pasta `.calmon-brain` sua vai dentro do pacote.
- [ ] `npm ci` e `npm ci --prefix frontend-server` limpos.
- [ ] O Release Gate já rodou (ou pelo menos o gate de beta em [`GATE_BETA.md`](./GATE_BETA.md)).
- [ ] Banco de teste com backup feito antes de qualquer caso destrutivo.

## 2. Gerar o instalador (Windows)

```powershell
npm run desktop:win
```

Saída típica:
```
src-tauri\target\release\bundle\nsis\Calmon Studio_3.2.0_x64-setup.exe
src-tauri\target\release\bundle\msi\Calmon Studio_3.2.0_x64_en-US.msi
```

- **NSIS** é o mais amigável para amigos.
- O updater está desligado: cada versão nova é um instalador novo.
- Sem assinatura de código, o Windows vai mostrar o SmartScreen. O guia já explica o "Executar assim mesmo".

## 3. Gerar o hash e conferir

```powershell
Get-FileHash ".\caminho\Calmon Studio_3.2.0_x64-setup.exe" -Algorithm SHA256
```

Envie o hash junto do instalador. O amigo confere com:
```
certutil -hashfile "Calmon Studio_3.2.0_x64-setup.exe" SHA256
```

## 4. Validar em máquina limpa (não pule)

Em um Windows sem Node/Python/Git (ou VM):
- [ ] Instalar com usuário comum.
- [ ] Abrir e passar pelo primeiro uso.
- [ ] Configurar modelo/chave.
- [ ] Conversar, criar projeto, salvar arquivo.
- [ ] Fechar e reabrir: dados persistem.
- [ ] Desinstalar e reinstalar: dados continuam (ou o comportamento é conhecido e documentado).
- [ ] Ver o que acontece sem internet e com o worker desligado.

Se falhar aqui, corrija antes de enviar.

## 5. O que enviar para cada amigo

1. O instalador.
2. O SHA-256.
3. [`GUIA_BETA.md`](./GUIA_BETA.md).
4. [`GATE_BETA.md`](./GATE_BETA.md) (20 casos).
5. [`TEMPLATE_FEEDBACK.md`](./TEMPLATE_FEEDBACK.md).
6. Canal de feedback combinado.

## 6. Acompanhamento

Registre para cada pessoa: nome, versão enviada, data, Windows, feedback recebido, bugs abertos.

Triagem:
- **S0/S1** (não abre, perde dados, trava): responder na hora e pausar novos envios.
- **S2** (atrapalha): entrar na próxima versão.
- **S3/S4** (incômodo/visual): backlog.

## 7. Próxima versão

1. Suba a versão nos três arquivos.
2. Atualize as notas da versão.
3. Regenere o instalador.
4. Reexecute o gate de beta (20 casos).
5. Envie com o mesmo kit.

## 8. O que não fazer

- Não distribua a sua pasta de dados nem as suas chaves.
- Não peça o banco de dados do amigo para "investigar": peça print, mensagem e log com dados sensíveis redigidos.
- Não prometa atualização automática enquanto o updater não estiver configurado.
- Não envie para muita gente de uma vez: 3–5 amigos por rodada rende feedback melhor.
