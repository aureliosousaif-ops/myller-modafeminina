"""Homologação do PIX no Sandbox, com as credenciais já configuradas (painel ou variáveis).

Cria uma cobrança de teste no provedor, confere QR Code e copia e cola, consulta e cancela.
Não grava nada no banco e se recusa a rodar com o ambiente em Produção.

    python manage.py pix_sandbox_check mercadopago
    python manage.py pix_sandbox_check asaas
    python manage.py pix_sandbox_check asaas --confirm   # simula o pagamento em vez de cancelar
"""
import uuid
from datetime import timedelta
from types import SimpleNamespace

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from apps.payments import asaas
from apps.payments.errors import ProviderApiError, ProviderConfigError
from apps.payments.gateways import GATEWAYS, Payer

TEST_DOCUMENT = "52998224725"  # CPF fictício, só com dígitos verificadores válidos


class Command(BaseCommand):
    help = "Testa criação, QR Code, consulta e cancelamento de um PIX no Sandbox."

    def add_arguments(self, parser):
        parser.add_argument("provider", choices=[g.slug for g in GATEWAYS.values()])
        parser.add_argument("--confirm", action="store_true", help="Só Asaas: simula o pagamento no Sandbox.")

    def handle(self, *args, **opts):
        gateway = next(g for g in GATEWAYS.values() if g.slug == opts["provider"])
        if opts["confirm"] and gateway.slug != "asaas":
            raise CommandError("--confirm só existe no Asaas. No Mercado Pago, pague com uma conta de teste.")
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
            if opts["confirm"]:
                asaas.confirm_sandbox_payment(charge.external_id)
                created.clear()
                self.ok("Pagamento simulado", gateway.get(charge.external_id).raw_status)
            else:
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
