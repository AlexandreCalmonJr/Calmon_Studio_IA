# Auditoria de paridade nativa — Assistant, Maestro e Live

**Estado vigente em 31/12/2026.** Revisão estática na branch `fix/sqlite-quarantine-preserve-original`; nenhum build, teste, formatação, Clippy ou migração de banco foi executado nesta rodada.

## Mudança desta rodada

- O adaptador Rust de Live agora encaminha os campos opcionais `control`, `disambiguation`, `pendingApproval` e `card` do resultado estruturado da rota Maestro, quando presentes.
- O adaptador não fabrica cards, aprovações ou controles a partir do texto da resposta.
- IA Studio e Live continuam usando o mesmo núcleo Rust e não recorrem ao Express para intenção.

## Resultado dos seis blocos

| Bloco | Estado após revisão estática | Evidência / limite |
|---|---|---|
| Persistência Control Plane | **BLOQUEADO** | ApprovalStore e UndoLedger continuam contendo estado/closures em memória. AuditSink é síncrono e não está conectado a repositório durável sob lease. Não há recuperação segura de ações reversíveis serializadas. |
| Contrato Assistant/Live | **PARCIAL** | O transporte encaminha campos estruturados opcionais; o núcleo ainda não produz universalmente control, pendingApproval ou card. |
| ACK desktop Tauri | **PARCIAL** | O frontend interpreta o resultado IPC como `executed`, `unavailable` ou `failed` e só confirma após `ok=true`. Ainda não publica ACK correlacionado ao backend por `commandId`. |
| Modelos locais / Air-Gapped | **IMPLEMENTAÇÃO ESTÁTICA** | O resolvedor consulta `/api/tags` do Ollama em loopback, seleciona um modelo instalado no modo automático e respeita seleção explícita. `AssistantRuntime.is_local` é atribuído pela origem do runtime; o LLM não usa heurística pelo nome. Testes e homologação ainda pendentes. |
| Intents e conectores | **PARCIAL / BLOQUEADO por capacidade** | Cálculo/conversão tem executor determinístico. Timer/lembretes/listas dependem do writer/schema. Volume, apps e mídia dependem do host e ACK. Conectores sem cliente nativo, credenciais e política permanecem indisponíveis. |
| Documentação e rastreabilidade | **ATUALIZADO** | Plano, inventário e esta auditoria registram o estado real, sem promover pendências a paridade. |

## Matriz de intenções vigente

| Intenção | Estado | Condição para paridade |
|---|---|---|
| Cálculo/conversão | PARIDADE estática local | Cobertura de casos e validação executada ainda pendentes |
| Timer/pomodoro | PARCIAL | Writer assistant ativo, schema provisionado com backup e testes de persistência |
| Lembretes/listas | PARCIAL | Writer assistant ativo, schema provisionado e testes de recuperação |
| Volume | PARCIAL | Retorno IPC local é interpretado; falta ACK correlacionado ao backend |
| Abrir aplicativos | PARCIAL | Retorno IPC local é interpretado; falta ACK correlacionado ao backend; allowlist preservada |
| Mídia | PARCIAL | Retorno IPC local é interpretado; falta ACK correlacionado ao backend; Linux depende de MPRIS/playerctl |
| Conversa e especialistas | PARCIAL | Seleção de modelo, política e disponibilidade comprovadas por provedor |
| Pesquisa web | PARCIAL | Credencial válida no cofre, timeout, autorização e erro por provedor |
| Economia, ciência, notícias, clima, saúde, IoT e automações | BLOQUEADO por conector | Cada conector precisa de cliente Axum, credenciais, política, timeout, erros e contrato frontend |
| Workspace e ações de SO | BLOQUEADO quando não houver handler | Handler nativo explícito, escopos e ACK; nunca execução livre por prompt |

## Plano técnico obrigatório para desbloqueio

1. **Persistência:** introduzir repositório de Control Plane com migração versionada e backup, sob writer/lease. Persistir snapshots tipados de aprovações e auditoria. Para Undo, substituir closures por enum de operações reversíveis com payload versionado e executor registrado; operações não serializáveis devem ser marcadas como não recuperáveis e nunca apresentadas como undo durável.
2. **Recuperação:** no startup, carregar somente aprovações ainda pendentes e não expiradas; nunca retomar automaticamente execução interrompida. Restaurar ledger como histórico, mas exigir validação de versão, owner e estado antes de permitir undo.
3. **ACK desktop:** cada ação recebe `commandId`; o frontend executa via Tauri, obtém resultado IPC e publica `desktop.action.ack` com o mesmo id. O backend valida owner/session, deduplica ACK, aplica timeout e finaliza o comando somente após sucesso/erro explícito. Ausência de Tauri vira `unsupported`, não sucesso.
4. **Air-Gapped:** implementação atual usa probe de modelos instalados no Ollama em loopback, marcador de origem no runtime e ausência de fallback externo. Validar com testes de indisponibilidade, seleção explícita e agentes secundários; o catálogo completo de capacidades/provedores continua sendo evolução futura.
5. **Intents/conectores:** manter catálogo allowlisted. Cada intent sem executor permanece informativa ou bloqueada; não criar respostas de sucesso simuladas.
6. **Validação posterior:** após autorização do usuário, executar checks, testes específicos, builds e homologação Windows/Linux. Até lá, a implementação permanece não homologada.

## Decisão

**A Fase 2 permanece ABERTA.** O Air-Gapped ganhou seleção local automática estática e o frontend só confirma ações Tauri após retorno positivo, mas a persistência do Control Plane, ACK correlacionado ao backend, produção universal do envelope Live e conectores ausentes continuam bloqueando o fechamento. Não iniciar Fase 3.
