# Referência — Rede, DNS, TLS e Acesso Remoto

> **Quando carregar:** o usuário quer configurar domínio, certificado, VPN ou acesso remoto.
> **Não carregar:** para diagnosticar queda de conexão; use `net_diagnose.md`.

## Índice
1. Domínio e DNS
2. Certificado TLS
3. Portas e firewall
4. Acesso remoto seguro
5. Backup e documentação
6. Exemplo de configuração
7. Checklist de validação

## 1. Domínio e DNS
- Registro A aponta para IPv4; AAAA para IPv6.
- CNAME só para nome, nunca para a raiz quando o provedor não suporta.
- TTL baixo durante migração; alto depois.
- Propagação leva de minutos a 24 horas.
- Registro temporário de teste evita derrubar o e-mail.

## 2. Certificado TLS
- Certificado válido no nome exato do domínio.
- Renovação automática e alerta 15 dias antes do vencimento.
- Redirecione HTTP para HTTPS.
- Use protocolo moderno; desative versão antiga.
- HSTS só depois de confirmar que tudo funciona em HTTPS.

## 3. Portas e firewall
- Abra só a porta necessária.
- Banco de dados nunca exposto à internet.
- Acesso administrativo restrito por IP ou VPN.
- Teste de fora, não só na rede local.

## 4. Acesso remoto seguro
- VPN antes de expor serviço.
- Chave em vez de senha para SSH.
- Desative login de root.
- Autenticação em dois fatores no painel.
- Registre quem acessou e quando.
- Nunca use porta padrão com senha fraca.

## 5. Backup e documentação
- Backup de configuração de rede, não só de dado.
- Documento com IP, domínio, portas, dono e contato.
- Guarde credencial em cofre, não em documento compartilhado.

## 6. Exemplo de configuração
**Cenário:** publicar app em `app.exemplo.com` com acesso administrativo restrito.

1. Registro A para o IP do servidor, TTL 300 durante migração.
2. Certificado automático para `app.exemplo.com` e `www`.
3. HTTP redireciona para HTTPS.
4. Firewall: 80 e 443 abertos; 22 apenas do IP do escritório.
5. SSH com chave, root desabilitado.
6. Painel administrativo com dois fatores.
7. Backup semanal de configuração.

**Teste externo:** portas 80 e 443 respondem; 22 recusa de fora.

**Alerta:** certificado a 15 dias do vencimento avisa no canal do time.

## Checklist de validação
- [ ] Registro DNS correto e TTL adequado.
- [ ] Certificado no nome certo, com renovação.
- [ ] Portas mínimas abertas.
- [ ] Acesso administrativo restrito.
- [ ] Configuração documentada e com backup.
