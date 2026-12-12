# Referência — Pipeline de CI/CD

> **Quando carregar:** o usuário quer automatizar teste, build e entrega.
> **Não carregar:** para escrever Dockerfile; use `docker_builder.md`.

## Índice
1. Estágios do pipeline
2. Tempo e paralelismo
3. Segredo e permissão
4. Portão de qualidade
5. Entrega e rollback
6. Exemplo de pipeline
7. Checklist de validação

## 1. Estágios do pipeline
1. Instalar dependência com cache.
2. Verificar tipo e estilo.
3. Rodar teste.
4. Buildar artefato.
5. Publicar.
6. Implantar.

Falha em estágio inicial para o pipeline. Não gaste build se o teste falha.

## 2. Tempo e paralelismo
Meta: até 10 minutos da abertura do PR até o resultado.

- Cache de dependência por arquivo de lock.
- Teste em paralelo por suíte.
- Build só depois do teste.
- Não rode a suíte inteira em cada commit de documentação.

## 3. Segredo e permissão
- Segredo em cofre do provedor, nunca no arquivo do pipeline.
- Permissão mínima no token de CI.
- Pull request de fork não recebe segredo.
- Não imprima variável de ambiente no log.

## 4. Portão de qualidade
Bloqueie merge com: teste falhando, tipo errado, cobertura mínima não atingida, vulnerabilidade alta em dependência.

Cobertura é piso, não meta. 100% de cobertura com teste fraco não protege.

## 5. Entrega e rollback
- Deploy automático em ambiente de teste; produção com aprovação.
- Versão imutável por build (tag com commit).
- Rollback em um comando, para a versão anterior.
- Migração de banco separada do deploy de aplicação.
- Aviso no canal após cada deploy.

## 6. Exemplo de pipeline
```
on: pull_request
jobs:
  verificar:
    steps:
      - checkout
      - cache: dependências por package-lock.json
      - npm ci
      - typecheck
      - lint
      - test --coverage
  build:
    needs: verificar
    steps:
      - build
      - docker build --tag app:${{ commit_sha }}
      - push
  deploy-teste:
    needs: build
    if: branch == main
    steps:
      - deploy ambiente de teste
      - smoke test: GET /health == 200
```

**Tempo medido:** 6 min 20 s. Instalação 1 min 10 s com cache.

**Portão:** cobertura mínima de 70% e nenhuma vulnerabilidade alta.

**Rollback:** `deploy --version <anterior>`; tempo médio de 90 segundos.

## Checklist de validação
- [ ] Estágios na ordem certa.
- [ ] Cache e paralelismo configurados.
- [ ] Segredo fora do arquivo do pipeline.
- [ ] Portão de qualidade definido.
- [ ] Rollback testado.
