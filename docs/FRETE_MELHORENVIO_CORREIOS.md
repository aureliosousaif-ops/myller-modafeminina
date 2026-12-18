# Frete MYLLER: Melhor Envio + Correios

As duas integrações são independentes e ficam em `backend_django/apps/shipping/`. Sem configuração, a loja continua com a **cotação manual** (pedido em "Aguardando frete").

## Arquitetura

| Peça | Arquivo | Papel |
|---|---|---|
| Serviço Melhor Envio | `providers/melhorenvio.py` | OAuth2, cotação, carrinho, compra, geração, impressão, situação e webhook |
| Serviço Correios | `providers/correios.py` | Token (cartão de postagem), Preço, Prazo e Rastro |
| Cotação central | `quotes.py` | Consulta as duas em paralelo, junta, remove duplicadas, classifica e guarda a cotação |
| Etiquetas | `labels.py` | Etiqueta do Melhor Envio com trava contra duplicidade e confirmação de valor |
| Rastreamento central | `tracking.py` | Junta situações do Melhor Envio (consulta e webhook) e eventos dos Correios nas movimentações |
| Comando periódico | `management/commands/sync_shipments.py` | Consulta controlada dos pedidos a caminho |

Dados:
- `products.weight_grams`, `length_cm`, `width_cm`, `height_cm`: medidas da peça embalada (cadastro do produto no painel).
- `shipping_quotes`: cotação feita pelo servidor (itens, medidas, valores, opções e situação de cada integração). Vale 30 minutos.
- `shipments`: frete escolhido no pedido (origem, serviço, valor, prazo, pacote) e etiqueta (situação, id no Melhor Envio, protocolo).
- `shipping_integration_tokens`: tokens OAuth do Melhor Envio cifrados (mesma chave `MYLLER_SETTINGS_ENCRYPTION_KEY` das credenciais de pagamento).
- `delivery_events.external_id`: evita repetir eventos vindos dos fornecedores.

Migrações: `catalog.0002_shipping_integrations`, `orders.0005_shipping_integrations`, `shipping.0001_shipping_integrations` (todas só adicionam colunas/tabelas).

## Fluxo

1. A cliente informa o CEP → `POST /api/v1/checkout/shipping-quotes` (`{cep, items}`).
2. O servidor lê peso, medidas e preços no banco, consulta as integrações configuradas e devolve as opções válidas com `tags` (`cheapest`, `fastest`, `best_value`). Nenhuma opção vem marcada.
3. Mesmo serviço nas duas integrações (mesma transportadora e nome): mostra uma vez se a diferença for até R$ 1,00 ou 5% com o mesmo prazo; senão mostra as duas, identificadas pela origem.
4. Uma integração fora do ar não derruba a outra. Se as duas falharem (ou faltar medida), o checkout segue pela cotação manual.
5. No pedido, o navegador envia só `shippingQuoteId` e `shippingOptionKey`. O servidor confere dona, validade, CEP e itens, e usa o valor guardado na cotação.

## Endpoints

Cliente (sessão da cliente):
- `POST /api/v1/checkout/shipping-quotes`
- `POST /api/v1/checkout/orders` (aceita `shippingQuoteId` + `shippingOptionKey`)
- `GET /api/v1/store/me/orders/<id>`: `delivery` traz transportadora, serviço, código, situação, última atualização, movimentações e link externo quando existir.

Painel:
- `GET /api/v1/admin/shipping/integrations` (o que falta configurar; nunca valores)
- `POST /api/v1/admin/shipping/melhorenvio/authorize` (ADMIN; devolve o link de autorização)
- `POST|DELETE /api/v1/admin/orders/<id>/shipment/label` (prepara no carrinho / remove do carrinho)
- `POST /api/v1/admin/orders/<id>/shipment/label/purchase` (`{confirm: true, confirmPriceCents}`; também gera)
- `POST /api/v1/admin/orders/<id>/shipment/label/print` (link de impressão, modo privado)
- `POST /api/v1/admin/orders/<id>/shipment/tracking/sync` (no máximo 1 consulta a cada 5 min por pedido)

Públicos:
- `GET /api/v1/shipping/melhorenvio/callback` (redirect_uri do OAuth; exige `state` de uso único e a sessão da mesma administradora)
- `POST /api/v1/shipping/melhorenvio/webhook` (assinatura `X-ME-Signature`, HMAC-SHA256 com o secret do aplicativo)

Permissões: `shipping:labels` e `shipping:integrations` só ADMIN; rastreio usa `deliveries:write` (ADMIN, MANAGER); leitura usa `deliveries:read`.

## Configuração (variáveis de ambiente)

Veja `backend_django/.env.example`. Nomes conferidos nas documentações:
- Melhor Envio usa `client_id`, `client_secret`, `redirect_uri` (OAuth2) e exige `User-Agent` com nome da aplicação e e-mail técnico.
- Correios não usa client id/secret: usa **usuário do Meu Correios + código de acesso às APIs (CWS) + cartão de postagem** (opcionalmente contrato e DR). Por isso as variáveis são `CORREIOS_USERNAME`, `CORREIOS_ACCESS_CODE`, `CORREIOS_POSTCARD`, `CORREIOS_CONTRACT`, `CORREIOS_DR`, `CORREIOS_SERVICES`.

## Limitações conhecidas

Melhor Envio:
- Correios, J&T e Loggi aceitam um volume por etiqueta; pedido cotado com mais de um volume deve ter a etiqueta feita no painel do Melhor Envio.
- Compra usa o saldo da carteira do Melhor Envio. A Azul Cargo não vende etiqueta comercial (NF-e) pela API.
- O webhook só avisa sobre etiquetas criadas pelo mesmo aplicativo e só funciona com OAuth (precisa do secret).

Correios:
- Preço, Prazo e Rastro exigem contrato e os serviços 38202 (API Preços) e 38210 (API Prazos) vinculados ao contrato.
- A pré-postagem (etiqueta) não foi implementada por API: os campos dela aparecem só em imagens no manual oficial. A etiqueta continua no sistema dos Correios e o código de rastreio é informado no painel; depois disso o rastreio é automático.
- O rastro só funciona para objetos do contrato da loja (não para etiquetas compradas pelo Melhor Envio, que são rastreadas pelo Melhor Envio).
- Cotação direta não envia valor declarado (o serviço adicional correspondente depende do contrato).
- Eventos de rastro sem equivalente claro viram "Atualização da transportadora" (a etapa não muda).

## Para ativar em produção

1. Cadastrar peso e medidas das peças no painel (Produtos).
2. Definir `STORE_ORIGIN_CEP` e as variáveis de cada fornecedor no painel da Cube (feito pela loja).
3. Melhor Envio: criar o aplicativo na Área Dev (sandbox primeiro) com a URL de retorno igual a `MELHORENVIO_REDIRECT_URI`; conectar em Entregas > Integrações de frete; testar cotação e etiqueta no sandbox; depois trocar para `production`. Cadastrar o webhook com a URL `/api/v1/shipping/melhorenvio/webhook`.
4. Correios: pedir a liberação das APIs Preço/Prazo/Rastro no contrato, gerar o código de acesso no CWS e testar em homologação.
5. Agendar `python manage.py sync_shipments` (ex.: a cada 2 horas), se a hospedagem permitir tarefas agendadas.
6. Aplicar as migrações no deploy autorizado.

## Central de configurações (Painel › Configurações de frete)

Só ADMIN (`shipping:integrations`). Tudo o que antes exigia variável de ambiente pode ser salvo no painel:
- Loja e expedição: CEP de origem, remetente (endereço, CNPJ/CPF, contato), embalagem padrão (usada quando a peça não tem peso e medidas) e valor declarado (valor das peças, valor fixo por envio ou não declarar).
- Melhor Envio e Correios: ligar/desligar nas cotações, ambiente, dados de acesso, botão "Testar conexão" (cota um pacote de exemplo do CEP de origem para ele mesmo; não compra nada) com data e resultado da última verificação.

Regras:
- Valor salvo no painel vale mais que a variável de ambiente; campo vazio no painel volta a usar a variável.
- Credenciais (client secret, token fixo, código de acesso dos Correios) ficam cifradas no banco com `MYLLER_SETTINGS_ENCRYPTION_KEY`, a mesma chave da central do Mercado Pago. Sem essa chave o painel recusa credenciais e elas continuam só nas variáveis. A chave de criptografia em si continua sendo variável de ambiente: é o que protege os segredos guardados no banco.
- O navegador nunca recebe credenciais: só "salvo no painel" / "variável do servidor" e os 4 últimos caracteres de tokens longos.
- Endpoints: `GET /api/v1/admin/shipping/settings`, `PUT .../settings/store`, `PUT .../settings/integrations/{melhorenvio|correios}`, `POST .../settings/integrations/{melhorenvio|correios}/test` (1 teste a cada 15 s).
- Migração: `shipping.0002_shipping_settings` (tabela `shipping_settings`, só acrescenta).
