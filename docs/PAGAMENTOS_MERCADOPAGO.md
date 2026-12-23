# PIX pelo Mercado Pago

Na MYLLER, só se paga por PIX, e só pelo Mercado Pago.

## Como funciona

1. O servidor valida o pedido (ele precisa ser da cliente logada) e calcula o valor pelo banco.
   O navegador não envia valor nenhum.
2. Para cada pedido existe no máximo uma cobrança ativa. Um segundo clique devolve o mesmo QR Code.
3. As peças ficam reservadas por 30 minutos, e o PIX vale o mesmo tempo (o mínimo do Mercado Pago).
   Quando o prazo vence, a cobrança é encerrada no Mercado Pago e a reserva é devolvida.
4. O pagamento só é confirmado por uma consulta autenticada à API do Mercado Pago, nunca pelo
   navegador nem pelo conteúdo do webhook. Antes de aprovar, o servidor confere o valor, a moeda,
   a referência do pedido e o ambiente (teste ou produção).
5. Toda notificação, consulta e falha fica registrada no histórico do pagamento (`payment_events`).
   Uma notificação repetida não gera uma segunda operação.

Casos que vão para "Pagamento em conferência" (o painel mostra o motivo): valor diferente do
cobrado; pagamento de teste em Produção; PIX pago depois de vencido ou cancelado; pedido pago duas
vezes (é preciso devolver um dos PIX).

O CPF/CNPJ informado no checkout vai direto ao Mercado Pago e não é gravado pela MYLLER.

## Histórico do Asaas

O Asaas foi removido do sistema. Se houver pagamentos antigos dele no banco, eles continuam
aparecendo no painel com o provedor "ASAAS", sem consulta nem cancelamento automático. Um PIX do
Asaas ainda em aberto impede gerar outro no mesmo pedido até vencer (no máximo 30 minutos), para
não haver pagamento em dobro. A migration `0003_asaas_and_payment_events` já foi aplicada e não
deve ser renomeada nem apagada.

## Endereços

| Uso | Método e caminho |
|---|---|
| Opções de pagamento do pedido | `GET /api/v1/checkout/orders/<id>/payment-options` |
| Gerar o PIX | `POST /api/v1/checkout/orders/<id>/payments` com `method`, `idempotencyKey` e `payerDocument` |
| Status (consulta o Mercado Pago no máximo a cada 20 s) | `GET /api/v1/checkout/payments/<id>/status` |
| Webhook | `POST /api/v1/payments/webhooks/mercadopago` (assinatura `x-signature`) |
| Rotina de expiração | `POST /api/v1/internal/payments/expire` (cabeçalho `x-cron-secret`) |
| Painel: configurações | `GET/PUT /api/v1/admin/settings/mercadopago`, `POST .../test`, `DELETE .../credentials/<campo>` |
| Painel: pagamentos | `GET /api/v1/admin/payments?attention=1`, `GET .../<id>`, `POST .../<id>/sync` |

## Variáveis de ambiente

Nunca grave valores reais em arquivos do repositório. As credenciais também podem ser salvas
pelo painel (Integrações PIX), onde ficam cifradas no banco. A chave que as cifra,
`MYLLER_SETTINGS_ENCRYPTION_KEY`, fica só nas variáveis da hospedagem, nunca no banco.
Credenciais salvas pelo painel só passam a valer depois de um teste de conexão bem-sucedido.

| Variável | Conteúdo |
|---|---|
| `MERCADOPAGO_ENVIRONMENT` | `sandbox` ou `production` (também aceita `MP_ENVIRONMENT`, que tem prioridade) |
| `MERCADOPAGO_ACCESS_TOKEN` | Access Token do mesmo ambiente (também aceita `MERCADO_PAGO_ACCESS_TOKEN`) |
| `MERCADOPAGO_PUBLIC_KEY` | Public Key do mesmo ambiente (também aceita `MERCADO_PAGO_PUBLIC_KEY`) |
| `MERCADOPAGO_WEBHOOK_SECRET` | Assinatura secreta do webhook (também aceita `MERCADO_PAGO_WEBHOOK_SECRET`) |
| `CRON_SECRET` | Protege a rotina de expiração |
| `MYLLER_SETTINGS_ENCRYPTION_KEY` | Chave Fernet das credenciais do painel |

## Rotina periódica

Agende `POST /api/v1/internal/payments/expire` a cada 5 minutos, com o cabeçalho `x-cron-secret`.
Ela encerra no Mercado Pago os PIX vencidos e abandonados, devolve as reservas e tenta de novo os
cancelamentos não confirmados. Sem ela, um PIX abandonado só é encerrado quando alguém abre a tela
do pedido.

## Homologação no Sandbox

1. Em Suas integrações, crie contas de teste (vendedor e comprador). Use as credenciais de teste
   da conta vendedora e cadastre uma chave PIX nela.
2. No painel, em Integrações PIX: ambiente Sandbox, credenciais, "Testar conexão" e "Ativar no checkout".
3. Cadastre o webhook com a URL que o painel mostra: Suas integrações › Webhooks › Configurar
   notificações, evento "Pagamentos". Copie a assinatura secreta para o campo "Webhook Secret".
4. Rode no servidor `python manage.py pix_sandbox_check` (não grava nada no banco).
5. Faça uma compra de teste na loja e pague com a conta compradora de teste. Confira que o pedido
   muda para "Pago" sozinho, sem recarregar a página.
6. Teste o vencimento (deixe um PIX passar de 30 minutos).

## Ativação em Produção

Depende das credenciais da conta financeira da loja e da autorização do responsável por ela.

1. Suas integrações › aplicação › Credenciais de produção › "Ativar ambiente de produção".
2. Em Integrações PIX, escolha "Produção" e confirme. A troca de ambiente apaga as credenciais
   do ambiente anterior guardadas no painel; credenciais de teste nunca são reaproveitadas.
3. Informe as credenciais de Produção e a assinatura do webhook de Produção. Sem elas o PIX não
   fica disponível em Produção.
4. Cadastre o webhook de Produção com a URL pública da loja (HTTPS).
5. Faça "Testar conexão". Faça um PIX real de valor baixo e confira a confirmação automática
   e o histórico do pagamento no painel.
6. Para usar variáveis da hospedagem no lugar do painel, defina as mesmas informações nas
   variáveis da tabela acima, com `MERCADOPAGO_ENVIRONMENT=production`.

## Testes automatizados

`apps/payments/test_mercadopago_flow.py` usa respostas simuladas, sem nenhuma chamada externa:
criação, QR Code e copia e cola; estados aprovado, pendente, recusado, cancelado, vencido e
estornado; webhook válido, inválido e repetido; valor divergente; cliques repetidos; isolamento
entre clientes; permissões do painel; e a leitura de pagamentos antigos do Asaas.
