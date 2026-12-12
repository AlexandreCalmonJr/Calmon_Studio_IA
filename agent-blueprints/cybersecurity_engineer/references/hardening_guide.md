# Referência — Endurecimento de Servidor

> **Quando carregar:** o usuário vai expor servidor ou quer reduzir risco de invasão.
> **Não carregar:** para levantar achados de auditoria; use `security_audit.md`.

## Índice
1. Princípio: menos superfície
2. Acesso administrativo
3. Serviço e porta
4. Aplicação e banco
5. Atualização contínua
6. Exemplo de endurecimento
7. Checklist de validação

## 1. Princípio: menos superfície
Desligue o que não usa. Cada serviço ligado é uma porta de entrada.

Ordem: sistema mínimo, um serviço por função, conta com privilégio mínimo.

## 2. Acesso administrativo
```
PermitRootLogin no
PasswordAuthentication no
AllowUsers deploy
```

- Chave SSH de 4096 bits ou ed25519.
- Porta administrativa restrita por IP ou VPN.
- Dois fatores no painel do provedor.
- Sessão expira por inatividade.
- Registre quem entrou e quando.

Teste a chave nova antes de desligar a senha. Ordem errada tranca você fora.

## 3. Serviço e porta
- Firewall com lista de permitidos, não lista de bloqueados.
- 80 e 443 abertos; o resto fechado.
- Banco em rede interna, nunca na interface pública.
- Serviço de arquivo e painel atrás de VPN.
- Serviço sem uso desinstalado, não só parado.

## 4. Aplicação e banco
- Execução como usuário sem privilégio.
- Depuração desligada em produção.
- Segredo em variável de ambiente protegida.
- Consulta parametrizada.
- Conta de banco da aplicação sem permissão de criar ou apagar tabela.
- Cópia de segurança criptografada e fora do host.

## 5. Atualização contínua
- Correção de segurança aplicada em até 7 dias.
- Atualização automática para sistema base.
- Aviso de versão nova de dependência.
- Revisão mensal de conta e chave ativa.
- Registro de mudança de configuração.

## 6. Exemplo de endurecimento
**Servidor:** 2 vCPU, 4 GB, API Node e banco no mesmo host.

1. Sistema mínimo, apenas SSH e firewall.
2. SSH com chave, root desabilitado, acesso só do IP do escritório.
3. Firewall: 80, 443 abertos; 5432 só em loopback.
4. API como usuário `app`, sem privilégio.
5. Banco com conta `app` limitada a leitura e escrita nas tabelas do app.
6. Depuração desligada; segredo em arquivo com permissão 600.
7. Backup diário criptografado para armazenamento externo.
8. Atualização automática de segurança e revisão mensal de acesso.

**Verificação externa:** apenas 80 e 443 respondem. SSH recusa de fora.

## Checklist de validação
- [ ] Serviço sem uso desinstalado.
- [ ] Root e senha desabilitados no SSH.
- [ ] Firewall com lista de permitidos.
- [ ] Banco fora da interface pública.
- [ ] Atualização e revisão periódica agendadas.
