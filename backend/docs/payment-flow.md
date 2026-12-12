# Fluxo de Pagamento (Etapa 8A)

## Visão geral

- Frontend: checkout em `frontend/checkout/` com Payment Brick (Pix/cartão).
- Backend: calcula preços/total/estoque no servidor, cria pedido e tentativa de pagamento.
- Confirmação oficial: somente backend (consulta API Mercado Pago + webhook validado).

## 1. Carrinho

- Carrinho continua no frontend (`localStorage`, chave existente `myller_cart_v1`).
- Carrinho **não reserva estoque**.
- O frontend envia apenas `externalKey`, `size`, `quantity` e dados de cliente/endereço.

## 2. Criação do pedido

`POST /api/v1/checkout/orders`

Backend:

- valida dados (Zod) e origem.
- valida produtos ativos, variantes/tamanhos e disponibilidade.
- recalcula preços no banco (fonte de verdade).
- usa `pricePixCents` para PIX e `priceNormalCents` para cartão.
- se preço de cartão estiver ausente: bloqueia cartão (não assume preço Pix).
- não aceita frete enviado pelo cliente.
- cria pedido com `status=AWAITING_SHIPPING`, `shippingCents=null`, `totalCents=null`.
- gera `code` MYL-XXXXXXXX.
- idempotência por `idempotencyKey`.

## 3. Cotação de frete (manual)

Enquanto não houver frete real integrado:

- pagamento indisponível.
- admin lista pedidos: `GET /api/v1/admin/orders/awaiting-shipping`.
- admin (perfil ADMIN) define frete: `PATCH /api/v1/admin/orders/:id/shipping`.
- backend valida valor inteiro >= 0, calcula `totalCents = subtotalCents - discountCents + shippingCents`, muda status para `PENDING`.

## 4. Opções de pagamento

`GET /api/v1/checkout/orders/:id/payment-options`

- disponível apenas com frete/total definidos.
- retorna disponibilidade e totais calculados pelo servidor para Pix e cartão.

## 5. Geração de pagamento (reserva inicia aqui)

`POST /api/v1/checkout/orders/:id/payments`

Backend:

- valida origem e payload.
- idempotência por chave da tentativa.
- recalcula total pelo banco.
- exige método compatível com o método de preço do pedido.
- cria reserva de estoque de forma atômica em transação (condicional por disponibilidade).
- registra movimento `RESERVE` idempotente.
- cria `Payment` PENDING com `generatedAt` e `expiresAt = generatedAt + 10 minutos`.
- chama Mercado Pago com `X-Idempotency-Key`/idempotencyKey do SDK.
- salva `externalId`/status.

Resposta Pix inclui QR Code/copia e cola (quando retornado).

## 6. Pix

- Payment Brick (não formulário próprio de cartão).
- Backend cria pagamento `payment_method_id=pix`.
- UI mostra QR/copia e cola/estado/contador de reserva interna (10 min).
- Status consultado por `GET /api/v1/checkout/payments/:id/status`.

## 7. Cartão

- Payment Brick tokeniza cartão no frontend.
- Backend recebe token + metadados (não recebe PAN/CVV).
- Backend cria pagamento no Mercado Pago.
- Sem preço normal cadastrado: cartão bloqueado.

## 8. Webhook / confirmação

`POST /api/v1/payments/webhooks/mercadopago`

- valida assinatura.
- consulta pagamento na API MP.
- reconcilia valor/moeda/referência.
- atualiza Payment/Order idempotentemente.
- `approved` dentro do prazo: Payment `PAID`, Order `PAID`.

## 9. Expiração interna (10 min)

- Job/endpoint interno: `POST /api/v1/internal/payments/expire` (header `x-cron-secret`).
- Marca Payment `EXPIRED`, libera reserva (`RELEASE` idempotente), atualiza pedido.
- Operações de status também aplicam expiração preguiçosa quando detectam vencimento.

## 10. Pagamento aprovado após expiração (Pix)

- Pagamento: `PAID` (fato do provedor).
- Pedido: `PAYMENT_REVIEW` (não confirma separação/expedição/estoque OUT).
- Reserva já liberada/não reconfirmada automaticamente.
- Requer revisão manual e eventual reembolso manual.
