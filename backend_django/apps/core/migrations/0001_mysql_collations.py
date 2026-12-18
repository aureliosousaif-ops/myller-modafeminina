"""Collations por coluna no MySQL 8.4 (Cube Hosting).

Só age quando o banco é MySQL; em SQLite (testes locais) não faz nada.

Por que não usar db_collation nos models: o SQLite dos testes não conhece as
collations utf8mb4_0900_* e a migration quebraria localmente.

Regras (ver auditoria Etapa 3):
- e-mails e orders.code: utf8mb4_0900_as_ci (ignora maiúsculas, respeita acento)
- slugs, external_key, idempotency_key, provider, external_id: utf8mb4_0900_bin
  (comparação exata; NO PAD — espaço final conta, como no Postgres)
- demais colunas: padrão do banco (esperado utf8mb4_0900_ai_ci)

ATENÇÃO para migrations futuras: um AlterField nestas colunas gera MODIFY sem
COLLATE e volta a coluna para a collation padrão. Se alterar uma delas, crie
também um passo que reaplique a collation (reutilize COLUMNS abaixo).
"""
from django.db import migrations

AS_CI = "utf8mb4_0900_as_ci"
BIN = "utf8mb4_0900_bin"
DEFAULT = "utf8mb4_0900_ai_ci"

# (tabela, coluna, definição sem collation, collation alvo)
COLUMNS = [
    ("admin_users", "email", "VARCHAR(254) NOT NULL", AS_CI),
    ("customers", "email", "VARCHAR(254) NULL", AS_CI),
    ("orders", "code", "VARCHAR(64) NOT NULL", AS_CI),
    ("categories", "slug", "VARCHAR(255) NOT NULL", BIN),
    ("products", "slug", "VARCHAR(255) NOT NULL", BIN),
    ("products", "external_key", "VARCHAR(255) NOT NULL", BIN),
    ("cms_pages", "slug", "VARCHAR(191) NOT NULL", BIN),
    ("orders", "idempotency_key", "VARCHAR(191) NULL", BIN),
    ("payments", "idempotency_key", "VARCHAR(191) NULL", BIN),
    ("payments", "provider", "VARCHAR(32) NOT NULL", BIN),
    ("payments", "external_id", "VARCHAR(64) NULL", BIN),
    ("inventory_movements", "idempotency_key", "VARCHAR(191) NULL", BIN),
]


def _apply(schema_editor, reverse=False):
    conn = schema_editor.connection
    if conn.vendor != "mysql":
        return
    with conn.cursor() as cur:
        cur.execute("SELECT @@character_set_database, @@collation_database")
        charset, collation = cur.fetchone()
    if charset != "utf8mb4":
        raise RuntimeError(
            f"Banco com charset {charset}/{collation}. Recrie o banco como utf8mb4 "
            "(utf8mb4_0900_ai_ci) antes de rodar as migrations."
        )
    for table, column, definition, target in COLUMNS:
        coll = DEFAULT if reverse else target
        # Sintaxe MySQL: tipo, depois CHARACTER SET/COLLATE, depois NULL/NOT NULL.
        col_type, nullability = definition.split(" ", 1)
        schema_editor.execute(
            f"ALTER TABLE `{table}` MODIFY `{column}` {col_type} "
            f"CHARACTER SET utf8mb4 COLLATE {coll} {nullability}"
        )


def forwards(apps, schema_editor):
    _apply(schema_editor)


def backwards(apps, schema_editor):
    _apply(schema_editor, reverse=True)


class Migration(migrations.Migration):
    # MySQL não faz rollback de DDL; o Django proíbe DDL dentro de transação.
    # Cada ALTER é idempotente (MODIFY para o mesmo tipo), então reexecutar é seguro.
    atomic = False

    dependencies = [
        ("accounts", "0001_initial"),
        ("catalog", "0001_initial"),
        ("cms", "0001_initial"),
        ("customers", "0001_initial"),
        ("orders", "0001_initial"),
        ("payments", "0001_initial"),
        ("inventory", "0001_initial"),
    ]

    operations = [migrations.RunPython(forwards, backwards)]
