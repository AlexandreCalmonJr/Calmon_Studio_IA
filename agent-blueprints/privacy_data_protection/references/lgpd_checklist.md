# Referência — Lista de Verificação LGPD

> **Quando carregar:** o usuário precisa saber se o produto ou o processo está conforme a LGPD.
> **Não carregar:** para ocultar dado pessoal em texto; use `pii_redactor.md`.

## Índice
1. Base legal
2. Finalidade e necessidade
3. Transparência
4. Direito do titular
5. Segurança e incidente
6. Exemplo de verificação
7. Checklist de validação

## 1. Base legal
Todo dado pessoal tratado precisa de base legal: consentimento, execução de contrato, obrigação legal, interesse legítimo, proteção da vida, exercício de direito, saúde ou pesquisa.

Anote a base de cada finalidade. “Precisamos do dado” não é base legal.

## 2. Finalidade e necessidade
- Finalidade específica e informada.
- Dado mínimo para a finalidade.
- Prazo de guarda definido.
- Descarte ao fim do prazo.
- Dado de criança com cuidado reforçado e consentimento do responsável.

Pergunta útil: “se eu não coletar este campo, o serviço ainda funciona?”. Se sim, não colete.

## 3. Transparência
- Aviso de privacidade acessível e em linguagem clara.
- Informar quem trata, para quê, por quanto tempo e com quem compartilha.
- Encarregado de dados com contato visível.
- Aviso curto no formulário, com link para o completo.

## 4. Direito do titular
O titular pode pedir: confirmação de tratamento, acesso, correção, anonimização, portabilidade, eliminação e informação de compartilhamento.

- Canal de pedido fácil de achar.
- Prazo de resposta registrado.
- Processo que localiza o dado em todos os sistemas.
- Registro de cada pedido atendido.

## 5. Segurança e incidente
- Acesso restrito por função.
- Criptografia em trânsito e em repouso para dado sensível.
- Registro de acesso a dado pessoal.
- Plano de resposta a incidente com prazo de comunicação.
- Fornecedor com contrato de tratamento de dados.
- Transferência internacional com base legal.

## 6. Exemplo de verificação
**Produto:** app de agendamento de consultas.

| Item | Estado |
|---|---|
| Base legal por finalidade | falha: contato de emergência sem base descrita |
| Coleta mínima | falha: pede CPF para agenda simples |
| Aviso de privacidade | ok |
| Canal do titular | falha: só e-mail de suporte genérico |
| Prazo de guarda | falha: indefinido |
| Registro de acesso a prontuário | ok |
| Contrato com fornecedor de SMS | ok |
| Plano de incidente | falha: sem prazo de comunicação |

**Ação prioritária:** remover CPF obrigatório, publicar canal do titular, definir prazo de guarda em 5 anos após último atendimento, escrever plano de incidente.

**Revisão:** repetir em 30 dias com evidência de cada item.

## Checklist de validação
- [ ] Base legal por finalidade.
- [ ] Dado mínimo e prazo de guarda.
- [ ] Aviso de privacidade e contato do encarregado.
- [ ] Canal e prazo de resposta ao titular.
- [ ] Plano de incidente e contrato com fornecedor.
