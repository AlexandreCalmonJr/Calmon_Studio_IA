//! Segundo escritor de teste (Fase 5, porta G9).
//!
//! Adquire o lease de escrita do diretório de dados e o mantém por `--ms`
//! (padrão 3000). O contrato `scripts/contract/rust-writes-skills.mjs` o usa
//! para provar que uma segunda instância/sessão que tente escrever `skills`
//! é recusada enquanto o lease está ocupado. Não abre o banco: o lease é
//! exclusivamente sobre os arquivos de controle do `WriterCoordinator`.
//!
//! Uso: `writer-lease-hold --dir <dataDir> [--ms 3000]`

use std::time::Duration;

use calmon_storage::{WriterCoordinator, WriterMode};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut dir: Option<String> = None;
    let mut hold_ms = 3_000u64;
    let mut index = 0;
    while index < args.len() {
        match args[index].as_str() {
            "--dir" => {
                dir = args.get(index + 1).cloned();
                index += 2;
            }
            "--ms" => {
                hold_ms = args
                    .get(index + 1)
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(hold_ms);
                index += 2;
            }
            _ => index += 1,
        }
    }
    let dir = dir.expect("--dir <dataDir> é obrigatório");

    let coordinator = WriterCoordinator::new(&dir);
    let lease = coordinator
        .acquire(WriterMode::Rust)
        .expect("lease de escrita indisponível");
    println!("HELD epoch={} pid={}", lease.epoch(), std::process::id());
    std::thread::sleep(Duration::from_millis(hold_ms));
    lease.release().expect("falha ao liberar o lease");
    println!("RELEASED");
}
