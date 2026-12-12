# Aviso de licença — pacote do Senhor X

## Origem

- Pacote recebido de fora: `senhor-x-financial-advisor-v4.zip` (arquivo de 2026-11-30), com `SKILL.md` e 10 referências.
- O pacote não traz `LICENSE`, aviso de copyright, nome de autor nem contato. Não existe concessão de licença.

## Decisão (2026-12-12)

- Situação: **obra sem licença declarada**; todos os direitos ficam com o autor original.
- Uso permitido no Calmon Studio: **interno e privado**, pelo dono da instalação que recebeu o pacote.
- Redistribuição, publicação em catálogo público, venda ou sublicença: **proibidas** até o autor original conceder uma licença por escrito.
- O `SKILL.md` do agente usa `license: Proprietário` para deixar a situação explícita, sem o marcador "confirmar".
- Os textos foram editados apenas para acentuação e para o contrato do pacote (título, “Quando carregar”, índice e checklist). O conteúdo técnico não mudou.

## O que fazer para mudar

1. Obter do autor original uma licença por escrito (por exemplo, MIT ou CC BY 4.0).
2. Trocar `license:` no `SKILL.md` e apagar este aviso.
3. Rodar `npm run build:agent-blueprints` e `npm run audit:agents`.

Se o repositório passar a ser público antes disso, remova esta pasta do histórico ou publique-a apenas com autorização do autor.
