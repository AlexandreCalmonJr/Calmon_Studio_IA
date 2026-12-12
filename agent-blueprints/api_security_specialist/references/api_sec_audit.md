# Referência — Auditoria de Segurança de API

> **Quando carregar:** o usuário quer revisar uma API antes de expor ou depois de um incidente.
> **Não carregar:** para definir limite de requisição; use `rate_limit_spec.md`.

## Índice
1. Inventário de rotas
2. Autenticação e autorização
3. Validação de entrada
4. Exposição de dado
5. Configuração e transporte
6. Exemplo de auditoria
7. Checklist de validação

## 1. Inventário de rotas
Liste todas as rotas com método, quem pode chamar e o que ela faz.

Marque as que: criam, alteram, apagam, devolvem dado pessoal, geram custo.

Rota esquecida em `/debug` ou `/admin` é falha comum.

## 2. Autenticação e autorização
- Toda rota privada exige token válido.
- Autorização por recurso: o pedido 42 pertence a quem chama?
- Negar acesso devolve 403 ou 404, nunca lista de outro usuário.
- Token expira e pode ser revogado.
- Nenhum dado sensível na URL.

Teste com dois usuários: A não acessa recurso de B.

## 3. Validação de entrada
- Tipo, tamanho, formato e faixa permitida.
- Lista branca para campo de escolha.
- Corpo grande recusado antes de processar.
- Consulta parametrizada.
- Cabeçalho e caminho também são entrada.

## 4. Exposição de dado
- Resposta só com campo necessário.
- Sem `SELECT *` em resposta pública.
- Mensagem de erro sem pilha e sem versão de biblioteca.
- Cabeçalho de segurança presente.
- Registro sem token, senha e dado pessoal.

## 5. Configuração e transporte
- HTTPS obrigatório, sem exceção.
- CORS com origem explícita, não `*` em rota autenticada.
- Chave de API por ambiente e rotativa.
- Documentação pública sem rota interna.
- Versão antiga desligada, não só depreciada.

## 6. Exemplo de auditoria
**API:** gestão de pedidos, 24 rotas.

**Achados**

1. **Crítico:** `GET /pedidos/{id}` devolve pedido de qualquer usuário. Falta filtro de dono.
2. **Alto:** `POST /pedidos` aceita 5 MB de corpo e grava em log.
3. **Alto:** CORS com `*` em rota autenticada.
4. **Médio:** erro devolve pilha com caminho do servidor.
5. **Baixo:** versão da biblioteca exposta em cabeçalho.

**Teste de dois usuários:** usuário A leu pedido de B com 200. Confirma o achado 1.

**Correção sugerida:** filtrar por dono na consulta, limite de 100 KB, origem explícita, erro genérico.

**Reauditoria:** repetir o teste de dois usuários e conferir cabeçalhos.

## Checklist de validação
- [ ] Inventário de rotas completo.
- [ ] Autorização testada com dois usuários.
- [ ] Entrada validada por tipo e tamanho.
- [ ] Resposta só com campo necessário.
- [ ] HTTPS, CORS e erro revisados.
