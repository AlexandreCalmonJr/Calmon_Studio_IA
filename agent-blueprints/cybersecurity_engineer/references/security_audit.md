# Referência — Auditoria de Segurança de Sistema

> **Quando carregar:** o usuário quer revisar a postura de segurança de máquina, servidor ou app.
> **Não carregar:** para aplicar a correção de configuração; use `hardening_guide.md`.

## Índice
1. Escopo e permissão
2. Superfície exposta
3. Conta e acesso
4. Atualização e configuração
5. Registro e monitoramento
6. Exemplo de auditoria
7. Checklist de validação

## 1. Escopo e permissão
Escreva o que será testado e até onde. Só teste sistema seu ou com autorização escrita.

Separar: revisão de configuração (segura), teste de carga, teste de invasão.

## 2. Superfície exposta
- Portas abertas e serviço de cada uma.
- Painel administrativo acessível da internet.
- Serviço de banco exposto.
- Serviço antigo sem correção.
- Nome de host que revela versão.

Cada porta aberta precisa de dono e motivo.

## 3. Conta e acesso
- Usuário padrão com senha padrão.
- Conta de serviço com privilégio alto.
- Autenticação em dois fatores no acesso administrativo.
- Chave SSH antiga ainda válida.
- Ex-funcionário com acesso ativo.

## 4. Atualização e configuração
- Versão do sistema e das bibliotecas.
- Correção de segurança pendente.
- Redirecionamento para HTTPS.
- Cabeçalho de segurança.
- Depuração ligada em produção.
- Backup testado (restaurar, não só gerar).

## 5. Registro e monitoramento
- Login falho registrado.
- Alerta de acesso fora do horário.
- Retenção de log definida.
- Log protegido contra alteração.
- Nenhum dado sensível no log.

## 6. Exemplo de auditoria
**Alvo:** servidor web pequeno com API e banco no mesmo host.

| Item | Estado | Gravidade |
|---|---|---|
| SSH aberto para toda internet com senha | falha | crítico |
| Banco na porta 5432 exposto | falha | crítico |
| Sistema 8 meses sem atualização | falha | alto |
| HTTPS com redirecionamento | ok | — |
| Depuração ligada na API | falha | alto |
| Dois fatores no painel | ok | — |
| Backup semanal, nunca restaurado | risco | médio |
| Log de login falho | ok | — |

**Ação prioritária:** fechar 5432, desabilitar senha no SSH, atualizar sistema, desligar depuração.

**Teste de restauração:** agendar restauração do backup em ambiente separado.

**Reauditoria:** repetir a tabela em 14 dias e comparar.

## Checklist de validação
- [ ] Escopo e autorização registrados.
- [ ] Portas e serviço mapeados.
- [ ] Conta padrão e privilégio revisados.
- [ ] Correção de segurança pendente listada.
- [ ] Restauração de backup testada.
