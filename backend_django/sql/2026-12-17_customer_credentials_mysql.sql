-- MYLLER - Auth clientes (Alternativa B)
-- Arquivo: backend_django/sql/2026-12-17_customer_credentials_mysql.sql
-- STATUS: PROPOSTA VERSIONADA / NAO EXECUTAR EM BANCO REMOTO SEM BACKUP, REVISAO E JANELA CONTROLADA.
-- Alvo pretendido: MySQL 8.x (Cube Hosting) com InnoDB/utf8mb4.
-- Nao presumir compatibilidade total com SQLite/PostgreSQL.

-- PRE-CHECKS (executar manualmente antes, em ambiente autorizado):
-- 1) Confirmar tipo real de customers.id (char(36), char(32), binary(16), varchar etc.).
-- 2) Confirmar engine, charset e collation padrao (recomendado InnoDB + utf8mb4 + utf8mb4_0900_ai_ci).
-- 3) Confirmar que nao existe tabela/objeto conflitante.
-- 4) Fazer backup completo antes de qualquer DDL.

-- NOTE: MySQL performs implicit commit for DDL (CREATE/DROP TABLE). Do not rely on transaction rollback for DDL.

CREATE TABLE IF NOT EXISTS customer_credentials (
  id CHAR(32) NOT NULL,
  customer_id CHAR(32) NOT NULL,
  password_hash TEXT NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  password_updated_at DATETIME(6) NOT NULL,
  last_login_at DATETIME(6) NULL,
  failed_login_count INT NOT NULL DEFAULT 0,
  locked_until DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_customer_credentials_customer_id (customer_id),
  KEY idx_customer_credentials_active (is_active),
  KEY idx_customer_credentials_locked_until (locked_until),
  CONSTRAINT fk_customer_credentials_customer
    FOREIGN KEY (customer_id) REFERENCES customers(id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS customer_sessions (
  id CHAR(32) NOT NULL,
  customer_id CHAR(32) NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  revoked_at DATETIME(6) NULL,
  last_seen_at DATETIME(6) NULL,
  ip_address VARCHAR(64) NULL,
  user_agent TEXT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_customer_sessions_customer_id (customer_id),
  KEY idx_customer_sessions_expires_at (expires_at),
  KEY idx_customer_sessions_revoked_at (revoked_at),
  CONSTRAINT fk_customer_sessions_customer
    FOREIGN KEY (customer_id) REFERENCES customers(id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- END (DDL auto-committed by MySQL)

-- NOTAS DE SEGURANCA/COMPATIBILIDADE:
-- - password_hash armazena APENAS hash (Django PBKDF2/algoritmo compativel), nunca senha em texto puro.
-- - customer_credentials e 1:1 com customers (UNIQUE customer_id).
-- - customer_sessions permite revogacao server-side (revoked_at) e expiracao (expires_at).
-- - NAO associa credencial a cliente antigo apenas por e-mail; exigir verificacao de titularidade por fluxo seguro.
-- - Se customers.id no banco real for CHAR(36) (com hifens), ajustar CHAR(32) -> CHAR(36) em id/customer_id.
-- - Se customers.id for BINARY(16), ajustar tipos e conversao de aplicacao.
-- - Validar collation com a usada por customers para evitar erro de FK/compare.
