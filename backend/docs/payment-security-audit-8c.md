# Auditoria 8C — Correções aplicadas (local)

Status: correções locais aplicadas no clone, sem commit/push/deploy/migration.

## Correções

1. **Release de reserva (estoque) — atômico/idempotente**
   - `releaseReservation()` agora processa por item em transação: cria movimento `RELEASE` com `idempotencyKey` única antes do decremento e só decrementa com `updateMany` condicional (`quantityReserved >= qty`).
   - Se o decremento não afetar 1 linha, a transação falha (rollback).
   - Conflito `P2002` na chave de idempotência: busca movimento existente e só trata como idempotente se o registro corresponder (mesmo order/payment/variant/type/quantity); caso contrário erro de consistência.
   - Guarda adicional por `paymentId + variantId + type RELEASE` para evitar dupla liberação por chave diferente no mesmo pagamento (defesa de domínio).
   - Limitação: sem migration/constraint extra para "uma liberação efetiva por pagamento+variante"; a proteção depende da lógica + unique de idempotencyKey.

2. **Idempotência de pedido (P2002)**
   - `POST /checkout/orders`: em colisão de `idempotencyKey` (P2002) retorna pedido existente (idempotente) em vez de 500.
   - Quando pedido já existe por chave, valida forma básica do payload; payload diferente retorna 409.

3. **Idempotência de pagamento (P2002 / concorrência)**
   - Criação de payment/reserva trata `P2002` recuperando tentativa existente.
   - Mesma chave com pedido/método diferente retorna 409.
   - Retry de tentativa PENDING sem `externalId` usa a mesma idempotency key (sem nova cobrança).

4. **Webhook Mercado Pago**
   - Assinatura: validação HMAC SHA-256 com `x-signature`, `x-request-id`, `data.id` original e segredo; rejeita campos ausentes/malformados; tolerância temporal de 300s.
   - Nota: `WebhookSignatureValidator` do SDK não está exportado na versão `mercadopago@2.12.0` instalada; foi usada validação manual equivalente e testes criptográficos positivos/negativos.
   - Busca pagamento local por `externalId` + `provider='MERCADOPAGO'`.
   - Divergência valor/moeda: se MP aprovado => `Payment=PAID`, `Order=PAYMENT_REVIEW` (sem liberação automática de reserva, sem expedição/OUT); se não aprovado => preserva evidência para revisão.
   - Referência externa divergente: marca falha/review e libera reserva idempotentemente.

5. **Timeout/falha incerta do provedor**
   - Erro na criação MP: mantém `Payment=PENDING` (sem liberação imediata) e retorna 502 orientando retry com mesma idempotency key.

6. **CRON secret**
   - Comparação com `crypto.timingSafeEqual` (após validação de tamanho).

7. **Rate limit público (camada local)**
   - Limiters em memória por rota para checkout/orders/payments/status (com `Retry-After`).
   - Não é proteção global em Vercel Serverless; requer Vercel Firewall/WAF/armazenamento compartilhado para produção.

8. **Frontend**
   - Timer Pix: intervalo único com cleanup antes de novo timer e ao confirmar pagamento.
   - Card: UI consulta payment-options e oculta/desabilita cartão quando indisponível (backend continua validando).

## Testes adicionados/atualizados

- `tests/unit/webhook-signature.test.ts` (assinatura válida, inválida, timestamp expirado, request-id adulterado, campos ausentes).
- Ajuste no teste de expiração para novo fluxo atômico de release.

## Ainda depende de PostgreSQL real / E2E Sandbox

- Concorrência real de duas reservas na última unidade.
- P2002 real sob corrida (pedido/pagamento/release).
- Webhook real do Mercado Pago + consulta API real.
- Timeout/retry real do provedor com mesma idempotency key.
- Fluxo Pix/cartão Sandbox E2E completo.
- Cron agendado em ambiente Vercel/infra.
