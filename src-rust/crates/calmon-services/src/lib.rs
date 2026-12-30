//! Serviços de aplicação do Calmon Studio em Rust (ADR-017).
//!
//! O grupo "runtime de IA/streaming" é o último a migrar do Express. Cada
//! serviço é portado por fatias com contrato de equivalência: o comportamento
//! observável do Node (`server/providers/providerEngine.ts`) é a referência,
//! mas o desenho em Rust é tipado e testável offline.

pub mod provider;
pub mod python_worker;
pub mod web_search;
