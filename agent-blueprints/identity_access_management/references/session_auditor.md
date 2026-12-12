# Referência — Auditar Sessão e Acesso

> **Quando carregar:** o usuário suspeita de acesso indevido, sessão roubada ou conta compartilhada.
> **Não carregar:** para desenhar papéis; use `rbac_designer.md`.

## Índice
1. Linha do tempo
2. Sinal de sessão roubada
3. Sinal de conta compartilhada
4. Evidência que se guarda
5. Ação imediata
6. Exemplo de auditoria
7. Checklist de validação

## 1. Linha do tempo
Monte a linha do tempo do acesso: login, ação, saída.

Campos: horário, IP, aparelho, local aproximado, ação feita.

Compare com o padrão do usuário nos últimos 30 dias.

## 2. Sinal de sessão roubada
- Login de país diferente em menos de 2 horas.
- Token usado de dois IPs ao mesmo tempo.
- Ação sensível logo após login novo.
- Aparelho desconhecido sem desafio de verificação.
- Sessão ativa depois de troca de senha.

Dois sinais juntos justificam encerrar sessão e pedir nova senha.

## 3. Sinal de conta compartilhada
- Login de 4 IPs em um dia, todos válidos.
- Mesma conta em dois turnos sem troca.
- Ação em horário fora do padrão da pessoa.
- Vários aparelhos no mesmo minuto.

Conta compartilhada quebra a auditoria: você não sabe quem fez.

## 4. Evidência que se guarda
- Registro de login com resultado.
- Id de sessão e horário de criação e fim.
- Ação sensível com usuário e recurso.
- IP e aparelho.
- Nunca senha, token completo ou dado pessoal desnecessário.

Guarde pelo prazo definido pela política. Registro apagado não ajuda em incidente.

## 5. Ação imediata
1. Encerrar as sessões ativas da conta.
2. Exigir nova senha e dois fatores.
3. Revisar permissões e chaves de API da conta.
4. Avisar o dono da conta por canal fora do sistema.
5. Registrar horário e decisão.

Não exclua a conta antes de guardar a evidência.

## 6. Exemplo de auditoria
**Relato:** “recebi alerta de login em outro estado”.

**Linha do tempo**
- 09:12 login de São Paulo, aparelho conhecido.
- 09:40 ação normal.
- 23:05 login de outro país, aparelho novo, sem dois fatores.
- 23:07 tentativa de alterar e-mail da conta, bloqueada.
- 23:09 tentativa de exportar lista de clientes, bloqueada.

**Diagnóstico:** senha vazada em outro serviço; dois fatores ausente na conta.

**Ação:** sessões encerradas às 23:14, senha trocada, dois fatores ativado, dono avisado.

**Prevenção:** exigir dois fatores para todos e alertar login de país novo.

## Checklist de validação
- [ ] Linha do tempo com horário, IP e aparelho.
- [ ] Comparação com padrão do usuário.
- [ ] Sessão encerrada antes de qualquer exclusão.
- [ ] Evidência guardada pelo prazo da política.
- [ ] Prevenção definida após o caso.
