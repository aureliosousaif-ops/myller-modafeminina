"""Adaptadores dos provedores de PIX: traduzem cada API para a mesma ``Charge``.

O resto do sistema (apps.payments.flow) só conhece estas funções:
``create``, ``get``, ``cancel`` e ``find``. Nenhuma delas altera o banco.
"""
from dataclasses import dataclass
from datetime import timedelta, timezone as dt_timezone
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from django.utils import timezone
from django.utils.dateparse import parse_datetime

from . import asaas
from . import provider_settings as ps
from .documents import document_type, normalize_document
from .errors import ProviderApiError
from .mercadopago import (
    MercadoPagoApiError,
    cancel_payment as mp_cancel_payment,
    create_payment as mp_create_payment,
    get_mp_config,
    get_payment as mp_get_payment,
    is_test_account as mp_is_test_account,
    map_mp_status,
)

# O Mercado Pago exige validade de pelo menos 30 minutos; a folga cobre o tempo da requisição.
MP_EXPIRATION_MARGIN = timedelta(minutes=2)


@dataclass
class Charge:
    external_id: str
    status: str  # PENDING | PAID | FAILED | CANCELED | EXPIRED | REFUNDED
    raw_status: str
    detail: str = ""
    amount_cents: int | None = None
    currency: str = "BRL"
    reference: str = ""
    payment_ref: str = ""  # id do pagamento MYLLER, quando o provedor devolve
    approved_at: object = None
    live: bool | None = None  # cobrança real? None = o provedor não informa
    payable: bool = False  # o QR Code ainda pode ser pago
    hold: bool = False  # pago, mas o provedor ainda não liberou o dinheiro
    qr_code: str | None = None
    qr_code_base64: str | None = None
    ticket_url: str | None = None


@dataclass
class Payer:
    name: str
    email: str
    phone: str = ""
    document: str = ""


def to_cents(value) -> int | None:
    if value is None:
        return None
    try:
        return int((Decimal(str(value)) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    except (InvalidOperation, ValueError):
        return None


class MercadoPagoGateway:
    code = "MERCADOPAGO"
    slug = "mercadopago"
    name = "Mercado Pago"
    meta_key = "mp"
    requires_document = False

    def check_config(self) -> str:
        return get_mp_config()["environment"]

    def charge(self, data: dict) -> Charge:
        raw = str(data.get("status") or "pending")
        poi = (data.get("point_of_interaction") or {}).get("transaction_data") or {}
        approved = data.get("date_approved") or data.get("date_last_updated") or data.get("date_created")
        try:
            approved_at = parse_datetime(str(approved)) if approved else None
        except ValueError:
            approved_at = None
        if approved_at is not None and timezone.is_naive(approved_at):
            approved_at = timezone.make_aware(approved_at)
        status = map_mp_status(raw)["payment_status"]
        live = data.get("live_mode")
        return Charge(
            external_id=str(data.get("id") or ""),
            status=status,
            raw_status=raw,
            detail=str(data.get("status_detail") or ""),
            amount_cents=to_cents(data.get("transaction_amount")),
            currency=str(data.get("currency_id") or "BRL"),
            reference=str(data.get("external_reference") or ""),
            payment_ref=str((data.get("metadata") or {}).get("myller_payment_id") or ""),
            approved_at=approved_at,
            live=live if isinstance(live, bool) else None,
            payable=status == "PENDING",
            qr_code=poi.get("qr_code"),
            qr_code_base64=poi.get("qr_code_base64"),
            ticket_url=poi.get("ticket_url"),
        )

    def create(self, payment, order, payer: Payer, on_created) -> Charge:
        expires = (payment.expires_at + MP_EXPIRATION_MARGIN).astimezone(dt_timezone.utc)
        payload = {
            "transaction_amount": round(payment.amount_cents / 100, 2),
            "description": f"Pedido MYLLER {order.code}",
            "external_reference": str(order.id),
            "payment_method_id": "pix",
            "date_of_expiration": expires.strftime("%Y-%m-%dT%H:%M:%S.000+00:00"),
            "metadata": {"myller_payment_id": str(payment.id)},
            "payer": {"email": payer.email},
        }
        first, _, last = payer.name.strip().partition(" ")
        if first:
            payload["payer"]["first_name"] = first[:60]
        if last.strip():
            payload["payer"]["last_name"] = last.strip()[:60]
        kind = document_type(payer.document)
        if kind:
            payload["payer"]["identification"] = {"type": kind, "number": normalize_document(payer.document)}
        # A chave é a do pagamento gravado: repetir a tentativa devolve a mesma cobrança.
        charge = self.charge(mp_create_payment(payload, payment.idempotency_key))
        on_created(charge.external_id)
        self._check_mode(charge, (payment.metadata or {}).get("environment"))
        return charge

    def _check_mode(self, charge: Charge, environment):
        """Cobrança real no Sandbox, ou de teste em Produção: cancela e recusa."""
        if charge.live is None or environment not in ("sandbox", "production"):
            return
        if charge.live == (environment == "production"):
            return
        if environment == "sandbox" and mp_is_test_account():
            return  # contas de teste podem responder live_mode=true, mas não movimentam dinheiro
        mp_cancel_payment(charge.external_id)
        raise MercadoPagoApiError(None, "credencial de outro ambiente", definitive=True, code="environment_mismatch")

    def get(self, external_id: str) -> Charge:
        return self.charge(mp_get_payment(external_id))

    def cancel(self, external_id: str) -> Charge:
        return self.charge(mp_cancel_payment(external_id))

    def find(self, payment) -> Charge | None:
        return None  # a chave de idempotência já recupera a cobrança ao repetir a criação


ASAAS_STATUS = {
    "PENDING": "PENDING",
    "AWAITING_RISK_ANALYSIS": "PENDING",
    "OVERDUE": "EXPIRED",
    "RECEIVED": "PAID",
    "CONFIRMED": "PAID",
    "RECEIVED_IN_CASH": "PAID",
    "REFUND_REQUESTED": "PAID",
    "REFUNDED": "REFUNDED",
    "REFUND_IN_PROGRESS": "REFUNDED",
    "CHARGEBACK_REQUESTED": "REFUNDED",
    "CHARGEBACK_DISPUTE": "REFUNDED",
    "AWAITING_CHARGEBACK_REVERSAL": "REFUNDED",
}


class AsaasGateway:
    code = "ASAAS"
    slug = "asaas"
    name = "Asaas"
    meta_key = "asaas"
    requires_document = True

    def check_config(self) -> str:
        return asaas.get_config()["environment"]

    def charge(self, data: dict, qr: dict | None = None) -> Charge:
        raw = str(data.get("status") or "PENDING")
        deleted = bool(data.get("deleted"))
        status = ASAAS_STATUS.get(raw, "PENDING")
        if deleted and status in ("PENDING", "EXPIRED"):
            status = "CANCELED"
        return Charge(
            external_id=str(data.get("id") or ""),
            status=status,
            raw_status="DELETED" if status == "CANCELED" else raw,
            amount_cents=to_cents(data.get("value")),
            reference=str(data.get("externalReference") or ""),
            payment_ref=str(data.get("externalReference") or ""),
            # O QR do Asaas continua pagável depois do vencimento: só a remoção o encerra.
            payable=not deleted and raw in ("PENDING", "OVERDUE"),
            # CONFIRMED: pago com saldo ainda não disponível (bloqueio cautelar do PIX, até 72 h).
            # RECEIVED_IN_CASH: baixa manual feita no painel do Asaas, sem PIX.
            hold=raw in ("CONFIRMED", "RECEIVED_IN_CASH"),
            detail="recebimento manual" if raw == "RECEIVED_IN_CASH" else "",
            qr_code=(qr or {}).get("payload"),
            qr_code_base64=(qr or {}).get("encodedImage"),
            ticket_url=data.get("invoiceUrl"),
        )

    def create(self, payment, order, payer: Payer, on_created) -> Charge:
        data = asaas.get_payment(payment.external_id) if payment.external_id else None
        if data is None and (payment.metadata or {}).get("createAttempts", 1) > 1:
            data = asaas.find_payment(str(payment.id))
        if data is None:
            customer = asaas.find_or_create_customer(
                name=payer.name or "Cliente MYLLER", document=normalize_document(payer.document),
                email=payer.email, phone=payer.phone,
            )
            data = asaas.create_payment(
                customer=customer, value_cents=payment.amount_cents,
                due_date=timezone.localtime(payment.expires_at).date().isoformat(),
                description=f"Pedido MYLLER {order.code}", reference=str(payment.id),
            )
        on_created(str(data["id"]))
        charge = self.charge(data)
        if charge.status != "PENDING":
            return charge
        return self.charge(data, asaas.get_pix_qr_code(str(data["id"])))

    def get(self, external_id: str) -> Charge:
        return self.charge(asaas.get_payment(external_id))

    def cancel(self, external_id: str) -> Charge:
        result = asaas.delete_payment(external_id)
        if result.get("deleted") is not True:
            raise asaas.AsaasApiError(200, "remoção não confirmada")
        return Charge(external_id=external_id, status="CANCELED", raw_status="DELETED")

    def find(self, payment) -> Charge | None:
        data = asaas.find_payment(str(payment.id))
        return self.charge(data) if data else None


GATEWAYS = {g.code: g for g in (MercadoPagoGateway(), AsaasGateway())}
DEFAULT = "MERCADOPAGO"


def get_gateway(code):
    return GATEWAYS.get(str(code or "").upper())


def available_providers() -> list[dict]:
    """Opções do checkout. Não diz por que uma opção está fora."""
    out = []
    for g in GATEWAYS.values():
        if not ps.is_enabled(g.slug):
            continue
        try:
            environment, available = g.check_config(), True
        except Exception:
            environment, available = None, False
        out.append({"id": g.code, "name": g.name, "available": available, "environment": environment, "requiresDocument": True})
    return out


__all__ = ["Charge", "Payer", "GATEWAYS", "DEFAULT", "get_gateway", "available_providers", "ProviderApiError"]
