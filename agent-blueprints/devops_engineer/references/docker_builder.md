# Referência — Imagem e Dockerfile

> **Quando carregar:** o usuário quer containerizar app, reduzir imagem ou corrigir build.
> **Não carregar:** para pipeline de entrega; use `ci_pipeline.md`.

## Índice
1. Escolher a imagem base
2. Ordem das camadas
3. Copiar só o necessário
4. Usuário e permissão
5. Tamanho e cache
6. Exemplo de Dockerfile
7. Checklist de validação

## 1. Escolher a imagem base
- Versão fixa, não `latest`: `node:22.11-alpine`.
- Alpine é menor, mas pode faltar biblioteca nativa.
- Slim costuma ser o melhor equilíbrio.
- Imagem oficial, de preferência verificada.

## 2. Ordem das camadas
O que muda menos vem primeiro.

1. Base e dependência de sistema.
2. Arquivo de dependência (`package.json`, lock).
3. Instalação de dependência.
4. Código.
5. Comando de execução.

Copiar código antes de instalar dependência invalida o cache a cada alteração.

## 3. Copiar só o necessário
Use `.dockerignore` com `node_modules`, `.git`, teste, documento e arquivo de ambiente.

Build que copia `.env` vaza segredo para a imagem.

## 4. Usuário e permissão
Rode como usuário sem privilégio.

```
RUN adduser -D app && chown -R app /app
USER app
```

Container como root amplia o estrago em caso de falha.

## 5. Tamanho e cache
- Build em múltiplos estágios: um para compilar, outro para rodar.
- Não deixe cache de gerenciador de pacote na imagem final.
- Use `npm ci` em vez de `npm install` para build reprodutível.
- Nomeie a imagem com versão e data, não só `latest`.

## 6. Exemplo de Dockerfile
```
FROM node:22.11-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22.11-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
RUN adduser -D app && chown -R app /app
USER app
EXPOSE 3000
CMD ["node", "dist/server.js"]
```

**Tamanho típico:** 180 a 260 MB. Acima de 500 MB, revise dependência e estágio.

## Checklist de validação
- [ ] Versão fixa na imagem base.
- [ ] Dependência instalada antes do código.
- [ ] `.dockerignore` presente.
- [ ] Execução como usuário sem privilégio.
- [ ] Build em estágios e imagem nomeada com versão.
