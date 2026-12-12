# Referência — Mapear Fronteira de Confiança

> **Quando carregar:** o usuário quer desenhar o fluxo de dado e achar onde o controle precisa entrar.
> **Não carregar:** para listar ameaças por categoria; use `stride_analyzer.md`.

## Índice
1. O que é fronteira
2. Desenhar o fluxo
3. Marcar as fronteiras
4. Regra da fronteira
5. Erro comum
6. Exemplo de mapa
7. Checklist de validação

## 1. O que é fronteira
Fronteira é onde o dado passa de uma zona de confiança para outra.

Zonas típicas: navegador do usuário, rede pública, servidor de aplicação, rede interna, banco, serviço de terceiro.

Toda fronteira precisa de validação, autenticação ou criptografia.

## 2. Desenhar o fluxo
Desenhe com retângulos e setas:

1. Quem inicia.
2. Por onde o dado passa.
3. Onde é gravado.
4. Quem lê depois.
5. Para onde é enviado fora.

Uma página basta. Diagrama bonito que ninguém entende não ajuda.

## 3. Marcar as fronteiras
Marque com linha tracejada cada cruzamento de zona.

Liste, por fronteira: o que passa, quem valida, o que impede adulteração e o que impede leitura indevida.

## 4. Regra da fronteira
- Valide na entrada da zona confiável, não só no cliente.
- Autentique quem chama.
- Criptografe o transporte.
- Não confie em campo oculto de formulário.
- Serviço de terceiro é zona não confiável até prova contrária.

## 5. Erro comum
- Validação só no navegador.
- Serviço interno sem autenticação porque “está na rede”.
- Banco acessível da rede de aplicação sem restrição por conta.
- Webhook de terceiro aceito sem verificar assinatura.
- Dado sensível em URL, que aparece em log de proxy.

## 6. Exemplo de mapa
**Fluxo:** pagamento no app.

```
[App no celular] --1--> [API pública] --2--> [Serviço de pagamento] 
       |                     |
       3                     4
       v                     v
 [Serviço de e-mail]     [Banco]
```

**Fronteiras**

| # | De → Para | O que passa | Controle |
|---|---|---|---|
| 1 | app → API | token, valor, pedido | TLS, token válido, valor recalculado no servidor |
| 2 | API → pagamento | valor, chave | TLS, chave por ambiente, assinatura |
| 3 | API → e-mail | e-mail, nome | TLS, conteúdo mínimo |
| 4 | API → banco | consulta | rede interna, conta restrita, consulta parametrizada |
| retorno | pagamento → API | confirmação | verificação de assinatura do provedor |

**Achado:** a confirmação do provedor era aceita sem verificar assinatura. Qualquer um podia marcar pedido como pago.

**Correção:** validar assinatura e conferir valor contra o pedido.

## Checklist de validação
- [ ] Fluxo desenhado do início ao fim.
- [ ] Zonas de confiança nomeadas.
- [ ] Cada fronteira com controle declarado.
- [ ] Nenhuma validação só no cliente.
- [ ] Serviço de terceiro tratado como não confiável.
