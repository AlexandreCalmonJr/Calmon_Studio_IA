# Referência — Diagnóstico de Rede

> **Quando carregar:** o usuário está sem internet, site não abre ou conexão cai.
> **Não carregar:** para configurar servidor ou VPN; use `network_guide.md`.

## Índice
1. Ordem do diagnóstico
2. Camadas e teste de cada uma
3. DNS é a causa mais comum
4. Lentidão contra queda
5. O que registrar
6. Exemplo de diagnóstico
7. Checklist de validação

## 1. Ordem do diagnóstico
1. O problema é só neste aparelho ou em todos?
2. Só neste site ou em todos?
3. Wi-Fi conectado de fato?
4. Tem endereço IP?
5. Resolve nome?
6. Alcança destino?

Pule etapa e você conserta o que não está quebrado.

## 2. Camadas e teste de cada uma
- **Link físico:** cabo, luz do roteador, Wi-Fi ligado.
- **Rede local:** `ipconfig` mostra IP e gateway.
- **Gateway:** ping no roteador.
- **DNS:** resolver nome de domínio.
- **Internet:** ping em endereço público.
- **Aplicação:** porta e serviço do site.

## 3. DNS é a causa mais comum
Sintoma: “não abre site, mas o WhatsApp funciona”.

Teste: ping em IP público funciona e nome não. Então é DNS.

Correção: trocar servidor DNS, limpar cache, conferir configuração do roteador.

## 4. Lentidão contra queda
- Queda: sem resposta.
- Lentidão: resposta com atraso.
- Perda de pacote: ping com perda acima de 2% indica problema.
- Latência alta: acima de 100 ms em rede local.

Meça antes de culpar o provedor.

## 5. O que registrar
Horário, aparelho, rede, teste feito e resultado. Quatro linhas.

Sem registro, a conversa com o provedor fica no “está lento”.

## 6. Exemplo de diagnóstico
**Relato:** “o notebook não abre e-mail, mas o celular abre”.

1. Wi-Fi: notebook conectado na rede do vizinho, com sinal fraco.
2. IP: recebido, gateway inalcançável.
3. Correção: reconectar na rede certa.
4. Resultado: e-mail abriu.

**Segundo caso:** “site abre em um computador e não em outro”.

1. Ping por nome falha só em um.
2. DNS configurado manualmente com servidor inválido.
3. Correção: voltar DNS automático e limpar cache.
4. Resultado: site abre em 3 segundos.

## Checklist de validação
- [ ] Aparelho e site isolados no início.
- [ ] Camadas testadas em ordem.
- [ ] DNS verificado separadamente.
- [ ] Perda de pacote medida.
- [ ] Registro com horário e resultado.
