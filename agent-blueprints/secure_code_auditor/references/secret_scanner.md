# Referência — Varredura Automática de Segredo

> **Quando carregar:** o usuário quer bloquear segredo no commit ou no pipeline.
> **Não carregar:** para uma busca manual única; use `scan_secrets.md`.

## Índice
1. Onde rodar
2. Regra de detecção
3. Linha de base e falso positivo
4. Bloqueio contra aviso
5. Segredo já no histórico
6. Exemplo de configuração
7. Checklist de validação

## 1. Onde rodar
- Antes do commit, na máquina do desenvolvedor.
- No pipeline, em cada pull request.
- Varredura periódica do histórico completo.

Só no pipeline é tarde: o segredo já foi para o servidor remoto.

## 2. Regra de detecção
Regra precisa de: nome, padrão, gravidade e mensagem.

```
id: pagamento-chave-secreta
pattern: sk_live_[0-9a-zA-Z]{24}
severity: critical
message: chave de produção. Revogue e use variável de ambiente.
```

Regra genérica demais gera ruído e o time desliga a ferramenta.

## 3. Linha de base e falso positivo
- Exceção com caminho e motivo, revisada por pessoa.
- Exceção com data de validade.
- Nunca exclua a pasta inteira.
- Revista as exceções a cada trimestre.

## 4. Bloqueio contra aviso
Bloqueie gravidade crítica e alta. Avise nas demais.

Bloqueio em tudo paralisa trabalho. Aviso em tudo não protege.

## 5. Segredo já no histórico
1. Revogue a credencial.
2. Reescreva o histórico, se o repositório for compartilhado.
3. Avise o time para atualizar o clone.
4. Confirme que o segredo não aparece mais em busca.
5. Registre o caso.

Reescrever histórico é ação destrutiva. Combine com o time antes.

## 6. Exemplo de configuração
```
varredura:
  gatilho: pré-commit e pull request
  regras:
    - chave de pagamento (crítico, bloqueia)
    - chave privada (crítico, bloqueia)
    - string de conexão com senha (alto, bloqueia)
    - token genérico de 32+ caracteres (médio, avisa)
  exceções:
    - tests/fixtures/chave-falsa.txt — valor fictício — revisar em 2027-01-31
  histórico: varredura semanal completa
```

**Resultado esperado no pull request:** falha com arquivo e linha, sem mostrar o valor.

**Teste da regra:** inserir chave falsa em arquivo de teste e confirmar bloqueio.

**Ajuste:** token genérico gerou 14 avisos falsos em 1 semana; regra restrita a prefixo conhecido.

## Checklist de validação
- [ ] Varredura no pré-commit e no pipeline.
- [ ] Regra com gravidade e mensagem.
- [ ] Exceção com dono e validade.
- [ ] Bloqueio só em gravidade alta.
- [ ] Histórico verificado após remoção.
