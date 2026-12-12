# Referência — Lista de Componentes (SBOM)

> **Quando carregar:** o usuário precisa saber o que tem dentro do produto ou responder a cliente.
> **Não carregar:** para triagem de uma dependência vulnerável; use `dep_scanner.md`.

## Índice
1. Para que serve
2. O que registra
3. Como gerar
4. Formato e versão
5. Uso no dia a dia
6. Exemplo de lista
7. Checklist de validação

## 1. Para que serve
Responder rápido: “este produto usa o componente X, na versão Y?”.

Sem lista, a resposta leva dias. Com lista, leva segundos.

Também serve para provar origem de componente em auditoria e contrato.

## 2. O que registra
- Nome e versão do componente.
- Origem: registro público, repositório interno, binário vendorizado.
- Licença.
- Relação de dependência: quem depende de quem.
- Hash ou identificador do pacote.
- Ferramenta e hora da geração.

## 3. Como gerar
Gere no build, a partir do arquivo de lock.

```
1. Build em ambiente limpo.
2. Gerar lista de dependência direta e indireta.
3. Anexar hash da lista ao artefato.
4. Guardar por versão publicada.
```

Lista gerada à mão fica desatualizada no primeiro commit.

## 4. Formato e versão
Use formato padrão de mercado para o cliente poder ler com ferramenta.

Inclua versão do formato no arquivo. Registre também o identificador do produto e a versão entregue.

## 5. Uso no dia a dia
- Consulte antes de responder cliente.
- Compare listas entre versões para ver o que entrou.
- Cruze com base de vulnerabilidade semanalmente.
- Guarde junto do artefato entregue.
- Atualize em cada publicação, não em cada commit.

## 6. Exemplo de lista
**Produto:** API de pedidos, versão 3.4.0, publicada em 2026-12-12.

| Componente | Versão | Origem | Licença |
|---|---|---|---|
| express | 4.21.2 | registro público | MIT |
| pg | 8.13.1 | registro público | MIT |
| zod | 3.24.1 | registro público | MIT |
| jose | 5.9.6 | registro público | MIT |
| internal-auth | 1.2.0 | repositório interno | proprietária |
| sharp | 0.33.5 | binário vendorizado | Apache-2.0 |

**Total:** 214 componentes, dos quais 6 diretos.

**Pergunta de cliente:** “usa o componente Y?”. Resposta em 5 segundos pela lista.

**Achado:** componente interno sem versão fixa; corrigido no próximo build.

## Checklist de validação
- [ ] Lista gerada no build, a partir do lock.
- [ ] Componente direto e indireto incluído.
- [ ] Formato padrão com versão declarada.
- [ ] Lista guardada por versão publicada.
- [ ] Cruzamento periódico com base de vulnerabilidade.
