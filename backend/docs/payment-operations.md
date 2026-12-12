# Operação de Pagamentos (Etapa 8A)

## Estados

### Payment

- `PENDING`: tentativa criada/aguardando.
- `PAID`: aprovado pelo provedor.
- `FAILED`: recusado/falha definitiva.
- `CANCELED`: cancelado.
- `EXPIRED`: expirado pela regra interna.
- `REFUNDED`: reembolsado.

### Order

- `AWAITING_SHIPPING`: aguardando cotação de frete.
- `PENDING`: pronto para pagamento/cotado.
- `PAID`: pagamento confirmado dentro da regra válida.
- `PAYMENT_REVIEW`: divergência ou pagamento aprovado após expiração da reserva interna.

## Reserva de estoque

- Carrinho: não reserva.
- Pedido `AWAITING_SHIPPING`: não reserva.
- Reserva: ao gerar pagamento.
- Implementação: transação + incremento condicional atômico no `inventory.quantity_reserved` (somente quando disponível >= quantidade).
- Movimento `RESERVE` com chave idempotente.
- Liberação: falha definitiva, cancelamento, expiração ou refund (via webhook/reconciliação).
- Movimento `RELEASE` idempotente (não libera duas vezes).
- `OUT` físico somente no envio (não implementado nesta etapa).

## Idempotência

- Pedido: `Order.idempotencyKey`.
- Pagamento: `Payment.idempotencyKey` (também usada como idempotency key no Mercado Pago).
- Movimentos de estoque: `InventoryMovement.idempotencyKey` único.
- Webhook: deduplicado por estado/IDs externos.

## Timeout / incerteza no provedor

Se a chamada ao Mercado Pago falhar após criar reserva/pagamento local:

- pagamento local permanece `PENDING` (sem liberar reserva automaticamente).
- cliente deve consultar status/repetir a mesma tentativa com a mesma chave.
- não criar nova cobrança com chave diferente para o mesmo intento.

## Expiração interna (10 minutos)

- `generatedAt` e `expiresAt` definidos pelo backend.
- não confiar em timer do navegador para decisão final.
- Endpoint interno: `POST /api/v1/internal/payments/expire`.
- Header obrigatório: `x-cron-secret: <CRON_SECRET>`.
- Seguro para reexecução (idempotente).

## Limitação Pix (30 min no provedor)

A documentação do Mercado Pago informa prazo mínimo maior para expiração Pix no provedor. Nesta etapa:

- reserva interna MYLLER: 10 minutos.
- QR Pix pode continuar tecnicamente válido no provedor por mais tempo.
- se pago após 10 min: marcar pagamento como `PAID` (fato) e pedido como `PAYMENT_REVIEW`; liberar/ manter liberada reserva; **não** expedir, **não** dar baixa OUT, **não** confirmar automaticamente.
- tratar por revisão manual e eventual reembolso manual.

## Cotação de frete

- Sem integração real de frete nesta etapa.
- Pedido criado como `AWAITING_SHIPPING`.
- Admin define frete manualmente no painel/endpoints admin.
- Cliente só paga após frete/total definidos.

## Segurança / logs

- Não registrar tokens, PAN/CVV, Access Token, webhook secret.
- Não expor segredos ao frontend.
- Validar origem em rotas de escrita do checkout.
- Webhook validado por assinatura + consulta API MP.
- Erros ao comprador sem stack trace.

## Pendências operacionais

- Credenciais MP Sandbox (fornecidas pelo titular autorizado).
- `CRON_SECRET` configurado para job de expiração.
- Webhook URL pública acessível (atenção ao SSO do Vercel Preview).
- Migração Neon + carga real de produtos/estoque (não executadas nesta etapa).
- Cadastro de `priceNormalCents` para produtos que devem aceitar cartão.

## Atualização 8C (auditoria)

- Release de reserva: atômico por transação (claim por movimento RELEASE idempotente + decremento condicional quantity_reserved >= qty); conflito de chave única tratado como idempotente somente quando o movimento existente corresponde.
- Idempotência: P2002 de pedido/pagamento tratado para evitar 500 em corrida; mesma chave com payload diferente retorna 409.
- Webhook: validação HMAC SHA-256 (campos originais + tolerância 300s). SDK 2.12.0 instalado não exporta WebhookSignatureValidator; validar contra doc/SDK vigente em próxima revisão.
- Divergência valor/moeda com pagamento aprovado no provedor: Payment=PAID, Order=PAYMENT_REVIEW, sem liberar reserva automaticamente.
- Cron: comparação de segredo em tempo constante.
- Rate limit: in-memory por rota (não global em serverless); requer Vercel Firewall/WAF para produção.
