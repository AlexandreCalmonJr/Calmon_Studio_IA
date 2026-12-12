# Referência — Vulnerabilidade em Dependência

> **Quando carregar:** o usuário vê alerta de dependência vulnerável ou quer revisar o que usa.
> **Não carregar:** para gerar lista de componentes; use `sbom_helper.md`.

## Índice
1. Inventário antes do alerta
2. Ler a vulnerabilidade
3. É explorável no meu uso?
4. Correção possível
5. Quando não há correção
6. Exemplo de triagem
7. Checklist de validação

## 1. Inventário antes do alerta
Mantenha lista de dependência direta e indireta com versão exata.

Use arquivo de lock no repositório. Sem lock, cada instalação traz versão diferente.

## 2. Ler a vulnerabilidade
- Qual componente e versão afetada.
- Que tipo de falha: execução, leitura de arquivo, negação de serviço, injeção.
- Precisa de interação? Precisa de rede?
- Existe prova pública de exploração?
- Qual versão corrige.

Gravidade alta sem caminho de exploração no seu uso é prioridade menor.

## 3. É explorável no meu uso?
Perguntas:

1. A função vulnerável é chamada no meu código?
2. A entrada vem de fora ou só de dado interno?
3. O componente roda em produção ou só em build?
4. Há proteção na frente?

Dependência de desenvolvimento com falha de execução local é risco baixo.

## 4. Correção possível
- Atualizar para versão corrigida: caminho preferido.
- Atualizar dependência que carrega a vulnerável.
- Substituir o componente.
- Aplicar correção temporária com registro e prazo.

Atualização grande pode quebrar contrato. Rode teste antes e depois.

## 5. Quando não há correção
- Isole a função vulnerável atrás de validação.
- Restrinja a entrada aceita.
- Adicione detecção no registro.
- Defina prazo de revisão.
- Registre o risco aceito com dono e data.

Risco aceito sem prazo é risco esquecido.

## 6. Exemplo de triagem
**Alerta:** biblioteca de imagem com falha de execução ao abrir arquivo malformado, gravidade alta, 14 mil instalações.

| Pergunta | Resposta |
|---|---|
| Usamos em produção? | sim, upload de foto de perfil |
| Entrada vem de fora? | sim, arquivo do usuário |
| Versão corrigida existe? | sim, 2.4.1 |
| Teste cobre upload? | sim |

**Decisão:** corrigir hoje. Atualizar de 2.2.0 para 2.4.1, rodar teste de upload, publicar.

**Risco durante a janela:** limite de 2 MB e validação de tipo já barram a maioria dos casos.

**Registro:** alerta fechado com versão nova, hora e teste executado.

## Checklist de validação
- [ ] Inventário com versão exata.
- [ ] Versão afetada e corrigida identificadas.
- [ ] Exploração avaliada no uso real.
- [ ] Correção com teste antes e depois.
- [ ] Risco aceito com prazo e dono.
