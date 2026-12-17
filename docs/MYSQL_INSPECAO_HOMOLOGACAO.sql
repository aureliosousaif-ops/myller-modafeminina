-- MYLLER — Roteiro SQL SOMENTE LEITURA para inspeção do MySQL (Cube)
-- NÃO EXECUTAR EM PRODUÇÃO SEM AUTORIZAÇÃO. NÃO EXECUTAR ESCRITA/MIGRATION/DDL.
-- Objetivo: confirmar compatibilidade antes de qualquer SQL de criação de customer_credentials/customer_sessions.

-- 1) Versão e banco atual
SELECT VERSION() AS mysql_version;
SELECT DATABASE() AS current_database;

-- 2) Tabela customers (base para FK de credenciais)
SHOW TABLE STATUS LIKE 'customers';
SHOW CREATE TABLE customers\G
SHOW FULL COLUMNS FROM customers;
SHOW INDEX FROM customers;

-- 3) Tipo real da PK customers.id (crítico: não presumir CHAR(32))
SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY,
       CHARACTER_SET_NAME, COLLATION_NAME, COLUMN_DEFAULT, EXTRA
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'customers'
  AND COLUMN_NAME = 'id';

-- 4) Charset/collation/engine da tabela customers
SELECT TABLE_SCHEMA, TABLE_NAME, ENGINE, TABLE_COLLATION
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'customers';

-- 5) Constraints/FKs relacionadas a customers
SELECT CONSTRAINT_NAME, CONSTRAINT_TYPE
FROM information_schema.TABLE_CONSTRAINTS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'customers';

SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
FROM information_schema.KEY_COLUMN_USAGE
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'customers'
  AND REFERENCED_TABLE_NAME IS NOT NULL;

-- 6) Conferir se tabelas de auth já existem
SHOW TABLE STATUS LIKE 'customer_credentials';
SHOW TABLE STATUS LIKE 'customer_sessions';
SHOW CREATE TABLE customer_credentials\G
SHOW CREATE TABLE customer_sessions\G

-- 7) Checagem de colisão de nomes de constraints/índices (se já houver objetos)
SELECT CONSTRAINT_NAME, TABLE_NAME
FROM information_schema.TABLE_CONSTRAINTS
WHERE TABLE_SCHEMA = DATABASE()
  AND CONSTRAINT_NAME IN ('fk_customer_credentials_customer', 'fk_customer_sessions_customer');

SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('customer_credentials', 'customer_sessions')
ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX;
