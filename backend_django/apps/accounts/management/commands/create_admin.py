"""Cria (ou redefine a senha de) um usuário administrador.

Uso:
    python manage.py create_admin --email dona@exemplo.com --name "Nome"
A senha NUNCA é passada como argumento (ficaria no histórico do shell):
  - lida da variável de ambiente MYLLER_ADMIN_PASSWORD, se definida; ou
  - pedida de forma interativa (sem eco).
"""
import getpass
import os

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from apps.accounts.models import AdminRole, AdminUser
from apps.accounts.security import hash_password, is_valid_email, normalize_email, validate_password_strength


class Command(BaseCommand):
    help = "Cria um administrador da loja (senha via MYLLER_ADMIN_PASSWORD ou prompt)."

    def add_arguments(self, parser):
        parser.add_argument("--email", required=True)
        parser.add_argument("--name", required=True)
        parser.add_argument("--role", default=AdminRole.ADMIN, choices=[c[0] for c in AdminRole.choices])
        parser.add_argument(
            "--reset-password",
            action="store_true",
            help="Se o e-mail já existir, apenas redefine a senha (e reativa o usuário).",
        )

    def _read_password(self) -> str:
        password = os.environ.get("MYLLER_ADMIN_PASSWORD")
        if password:
            return password
        if not self.stdin_is_interactive():
            raise CommandError("Defina MYLLER_ADMIN_PASSWORD ou rode o comando em um terminal interativo.")
        first = getpass.getpass("Senha: ")
        second = getpass.getpass("Confirme a senha: ")
        if first != second:
            raise CommandError("As senhas não conferem.")
        return first

    @staticmethod
    def stdin_is_interactive() -> bool:
        try:
            return os.isatty(0)
        except Exception:
            return False

    def handle(self, *args, **opts):
        email = normalize_email(opts["email"])
        if not is_valid_email(email):
            raise CommandError("E-mail inválido.")
        name = (opts["name"] or "").strip()
        if not name:
            raise CommandError("Nome obrigatório.")

        existing = AdminUser.objects.filter(email=email).first()
        if existing and not opts["reset_password"]:
            raise CommandError("Já existe administrador com este e-mail. Use --reset-password para trocar a senha.")

        password = self._read_password()
        problem = validate_password_strength(password)
        if problem:
            raise CommandError(problem)

        now = timezone.now()
        with transaction.atomic():
            if existing:
                existing.password_hash = hash_password(password)
                existing.is_active = True
                existing.updated_at = now
                existing.save(update_fields=["password_hash", "is_active", "updated_at"])
                self.stdout.write(self.style.SUCCESS(f"Senha redefinida para {email}."))
                return
            AdminUser.objects.create(
                name=name,
                email=email,
                password_hash=hash_password(password),
                role=opts["role"],
                is_active=True,
                created_at=now,
                updated_at=now,
            )
        self.stdout.write(self.style.SUCCESS(f"Administrador criado: {email} ({opts['role']})."))
