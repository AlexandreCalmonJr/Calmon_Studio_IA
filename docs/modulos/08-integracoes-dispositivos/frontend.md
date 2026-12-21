# Integrações & Dispositivos · Frontend

| Campo | Conteúdo |
|---|---|
| **Escopo** | Telas de dispositivos, companion e controle remoto. |
| **Dono / arquivos** | `src/features/mobile/`; `src/features/remote/`; `src/services/mobile/`; `src/services/api/{integrations,companionPhase6}.ts`. |
| **Entradas/saídas** | Parear celular, ver dispositivos, revogar token, abrir sessão remota, configurar canais. |
| **Depende de / é consumido por** | API do 8 / consumido pelo 10 Shell (inclusive o shell mobile). |
| **Evidência de pronto** | `npm run typecheck`; `npm run lint:a11y`. |
| **Status** | `estável` no legado; port para o frontend 4.0 pendente · 2026-12-21 |

## Notas

- O HUD do Live é do 2; aqui é só a conexão do dispositivo.
- O app mobile futuro (Tauri mobile ou nativo) é shell do 10 e cliente deste módulo.
