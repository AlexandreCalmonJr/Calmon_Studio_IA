# Núcleo · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Primitivas de storage do kernel e rotas Axum de auth/system. |
| **Dono / arquivos** | `src-rust/crates/calmon-storage/src/{vault,vault_crypto,path,query,recovery,write_support,writer_lease,error}.rs`; `src-rust/crates/calmon-api/src/routes/{auth,system}.rs`; contratos compartilhados em `calmon-contracts`. |
| **Entradas/saídas** | API interna de storage (abrir banco, consulta, recuperação, lease de escrita, cofre) e rotas de auth espelhadas do Node. |
| **Depende de / é consumido por** | `calmon-contracts` / `calmon-api`, `calmon-services` e todos os domínios de storage. |
| **Evidência de pronto** | `cargo test --manifest-path src-rust/Cargo.toml`; `contract:axum:auth`; `contract:vault-crypto`; `contract:sqlite:security`. |
| **Status** | `paridade` nas primitivas de cofre e lease; rotas de auth em migração · 2026-12-21 |

## Notas

- O lease (`writer_lease.rs`) implementa o ADR-008: `writer.lock`, `writer.json` atômico, epoch monotônico, handoff explícito e `StaleEpoch` para guarda antiga.
- O cofre (`vault_crypto.rs`) é o par do Node: AES-256-GCM, envelope `v1:<iv>:<tag>:<ct>`, IV 12 B, tag 16 B.
- `CALMON_SQLITE_PATH` é aceito aqui e **não** é lido pelo Node (`SQLITE_DATA_DIR` é o do Node) — dívida registrada no backend-map.
