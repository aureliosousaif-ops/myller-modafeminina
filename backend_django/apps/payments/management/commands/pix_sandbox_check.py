"""Homologação do PIX no Sandbox, com as credenciais já configuradas (painel ou variáveis).

Cria uma cobrança de teste no Mercado Pago, confere QR Code e copia e cola, consulta e cancela.
Não grava nada no banco e se recusa a rodar com o ambiente em Produção.

    python manage.py pix_sandbox_check
"""
import uuid
from datetime import timedelta
from types import SimpleNamespace

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from apps.payments.errors import ProviderApiError, ProviderConfigError
from apps.payments.gateways import DEFAULT, Payer, get_gateway

TEST_DOCUMENT = "52998224725"  # CPF fictício, só com dígitos verificadores válidos


class Command(BaseCommand):
    help = "Testa criação, QR Code, consulta e cancelamento de um PIX no Sandbox."

    def handle(self, *args, **opts):
        gateway = get_gateway(DEFAULT)
        created = []
        try:
            if gateway.check_config() != "sandbox":
                raise CommandError("Este teste só roda no Sandbox. O provedor está em Produção.")
            now = timezone.now()
            payment = SimpleNamespace(id=uuid.uuid4(), external_id=None, amount_cents=1000, idempotency_key=str(uuid.uuid4()),
                                      expires_at=now + timedelta(minutes=30), metadata={"environment": "sandbox"})
            order = SimpleNamespace(id=payment.id, code="TESTE-SANDBOX")
            payer = Payer(name="Cliente Teste", email="cliente.teste@example.com", document=TEST_DOCUMENT)
            charge = gateway.create(payment, order, payer, created.append)
            self.ok("Cobrança criada", charge.raw_status)
            if not charge.qr_code or not charge.qr_code_base64:
                raise CommandError("O provedor não devolveu QR Code e copia e cola.")
            self.ok("QR Code e copia e cola", "recebidos")
            read = gateway.get(charge.external_id)
            if read.amount_cents != 1000 or read.reference != str(payment.id):
                raise CommandError("A consulta devolveu valor ou referência diferentes.")
            self.ok("Consulta", read.raw_status)
            gateway.cancel(charge.external_id)
            created.clear()
            self.ok("Cancelamento", gateway.get(charge.external_id).raw_status)
        except (ProviderConfigError, ProviderApiError) as exc:
            code = getattr(exc, "code", "") or ""
            raise CommandError(f"{exc} {code}".strip()) from None
        finally:
            for external_id in created:
                try:
                    gateway.cancel(external_id)
                except ProviderApiError:
                    self.stderr.write(f"A cobrança de teste {external_id} ficou aberta no Sandbox.")
        self.stdout.write(self.style.SUCCESS(f"{gateway.name}: fluxo do Sandbox funcionando."))

    def ok(self, step, detail):
        self.stdout.write(f"OK  {step}: {detail}")
