-- ROLLBACK (somente se necessario; NAO executar automaticamente)
-- Antes do rollback: backup + confirmar que nao ha dependencia ativa.
-- O rollback remove tabelas de credenciais/sessoes de cliente e invalida logins de clientes.

START TRANSACTION;
DROP TABLE IF EXISTS customer_sessions;
DROP TABLE IF EXISTS customer_credentials;
-- END (DDL auto-committed by MySQL)

-- Observacao: dados comerciais de customers/orders/addresses permanecem intactos.
