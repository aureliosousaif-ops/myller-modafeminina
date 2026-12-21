# PIX pelo Mercado Pago e pelo Asaas

Na MYLLER, só se paga por PIX. A cliente escolhe a instituição antes de gerar a cobrança:
"PIX — Mercado Pago" ou "PIX — Asaas". Os dois provedores são independentes: se um ficar
fora do ar ou for desativado, o outro continua funcionando.

## Como funciona

1. O servidor valida o pedido (ele precisa ser da cliente logada) e calcula o valor pelo banco.
   O navegador não envia valor nenhum.
2. Para cada pedido existe no máximo uma cobrança ativa. Um segundo clique no mesmo provedor
   devolve o mesmo QR Code. Para trocar de provedor, a cliente confirma; o servidor primeiro
   cancela a cobrança anterior no provedor e só então cria a nova. Se a anterior já tiver sido
   paga, a troca é recusada. Se o provedor não confirmar o cancelamento, a troca também é recusada.
3. As peças ficam reservadas por 30 minutos, e o PIX vale o mesmo tempo (o mínimo do Mercado Pago).
   Quando o prazo vence, a cobrança é encerrada no provedor e a reserva é devolvida.
4. O pagamento só é confirmado por uma consulta autenticada à API do provedor, nunca pelo
   navegador nem pelo conteúdo do webhook. Antes de aprovar, o servidor confere o valor, a moeda,
   a referência do pedido e o ambiente (teste ou produção).
5. Toda notificação, consulta e falha fica registrada no histórico do pagamento (`payment_events`).
   Uma notificação repetida não gera uma segunda operação.

Casos que vão para "Pagamento em conferência" (o painel mostra o motivo):
valor diferente do cobrado; pagamento de teste em Produção; PIX pago depois de vencido ou cancelado;
pedido pago duas vezes (é preciso devolver um dos PIX); PIX "CONFIRMED" no Asaas, quando o valor
ainda está retido (bloqueio cautelar de até 72 h; o pedido só é liberado com "RECEIVED").

O CPF/CNPJ informado no checkout vai direto ao provedor e não é gravado pela MYLLER.

## Endereços

| Uso | Método e caminho |
|---|---|
| Opções de pagamento do pedido | `GET /api/v1/checkout/orders/<id>/payment-options` |
| Gerar o PIX | `POST /api/v1/checkout/orders/<id>/payments` com `provider` (`MERCADOPAGO` ou `ASAAS`), `idempotencyKey`, `payerDocument`, `switchProvider` |
| Status (consulta o provedor no máximo a cada 20 s) | `GET /api/v1/checkout/payments/<id>/status` |
| Webhook do Mercado Pago | `POST /api/v1/payments/webhooks/mercadopago` (assinatura `x-signature`) |
| Webhook do Asaas | `POST /api/v1/payments/webhooks/asaas` (cabeçalho `asaas-access-token`) |
| Rotina de expiração | `POST /api/v1/internal/payments/expire` (cabeçalho `x-cron-secret`) |
| Painel: configurações | `GET/PUT /api/v1/admin/settings/{mercadopago,asaas}`, `POST .../test`, `DELETE .../credentials/<campo>` |
| Painel: pagamentos | `GET /api/v1/admin/payments?provider=&attention=1`, `GET .../<id>`, `POST .../<id>/sync` |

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
| `ASAAS_ENVIRONMENT` | `sandbox` ou `production` |
| `ASAAS_API_KEY` | Chave da API. Sandbox começa com `$aact_hmlg_` e Produção com `$aact_prod_` |
| `ASAAS_WEBHOOK_TOKEN` | Token criado pela loja, de 32 a 255 caracteres, sem espaços |
| `CRON_SECRET` | Protege a rotina de expiração |
| `MYLLER_SETTINGS_ENCRYPTION_KEY` | Chave Fernet das credenciais do painel |

A chave do Asaas começa com `$`. Confira se a hospedagem guarda o valor sem interpretar o caractere.
Se a chave não for do ambiente escolhido, o sistema não a envia ao provedor.

## Rotina periódica

Agende `POST /api/v1/internal/payments/expire` a cada 5 minutos, com o cabeçalho `x-cron-secret`.
Ela encerra no provedor os PIX vencidos e abandonados, devolve as reservas e tenta de novo os
cancelamentos que o provedor não confirmou. Sem ela, um PIX abandonado só é encerrado quando
alguém abre a tela do pedido.

## Homologação no Sandbox

1. Mercado Pago: em Suas integrações, crie contas de teste (vendedor e comprador). Use as
   credenciais de teste da conta vendedora e cadastre uma chave PIX nela.
2. Asaas: crie a conta em `sandbox.asaas.com` e gere a chave da API (`$aact_hmlg_...`).
3. Em Integrações PIX, em cada aba: ambiente Sandbox, credenciais, "Testar conexão" e "Ativar no checkout".
4. Cadastre os webhooks com a URL que o painel mostra em cada aba:
   - Mercado Pago: Suas integrações › Webhooks › Configurar notificações, evento "Pagamentos".
     Copie a assinatura secreta para o campo "Webhook Secret".
   - Asaas: Integrações › Webhooks, eventos de cobrança, API v3, com o mesmo token do painel.
5. Rode no servidor, um provedor por vez (não grava nada no banco):
   - `python manage.py pix_sandbox_check mercadopago`
   - `python manage.py pix_sandbox_check asaas`
   - `python manage.py pix_sandbox_check asaas --confirm` (simula o pagamento no Sandbox do Asaas)
6. Faça uma compra de teste na loja com cada provedor. No Asaas, confirme pelo painel do Sandbox;
   no Mercado Pago, pague com a conta compradora de teste. Confira que o pedido muda para "Pago"
   sozinho, sem recarregar a página.
7. Teste a troca de provedor e o vencimento (deixe um PIX passar de 30 minutos).

## Ativação em Produção

Depende das credenciais da conta financeira da loja e da autorização do responsável por ela.

1. Mercado Pago: Suas integrações › aplicação › Credenciais de produção › "Ativar ambiente de produção".
   Asaas: conta aprovada e chave PIX cadastrada.
2. Em Integrações PIX, escolha "Produção" e confirme. A troca de ambiente apaga as credenciais
   do ambiente anterior guardadas no painel; credenciais de teste nunca são reaproveitadas.
3. Informe as credenciais de Produção e o token ou a assinatura do webhook de Produção.
   Sem eles o provedor não fica disponível em Produção.
4. Cadastre os webhooks de Produção com a URL pública da loja (HTTPS).
5. Faça "Testar conexão". Faça um PIX real de valor baixo e confira a confirmação automática
   e o histórico do pagamento no painel.
6. Para usar variáveis da hospedagem no lugar do painel, defina as mesmas informações nas
   variáveis da tabela acima, com `*_ENVIRONMENT=production`.

Atenção: se a hospedagem já tiver `MP_ENVIRONMENT=production` com credenciais de Produção,
a publicação desta versão torna reais as cobranças do Mercado Pago, que antes ficavam bloqueadas.
Confira esse valor antes de publicar.

## Testes automatizados

`apps/payments/test_two_providers.py` cobre os dois provedores com respostas simuladas, sem
nenhuma chamada externa: criação, QR Code e copia e cola, estados aprovado, pendente, recusado,
cancelado, vencido e estornado; webhook válido, inválido e repetido; valor divergente; pedido
inexistente; troca de provedor; cliques repetidos; isolamento entre clientes; permissões do painel.
