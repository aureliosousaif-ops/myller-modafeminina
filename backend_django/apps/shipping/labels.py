"""Contratação de etiquetas pela SuperFrete; tudo exige ação explícita no painel e pedido pago.

Etiquetas antigas do Melhor Envio que já estavam em andamento continuam funcionando por aqui.

Proteções contra etiqueta repetida:
- cada passo exige a situação anterior (NONE -> IN_CART -> PURCHASED -> GENERATED);
- a linha do envio fica travada (select_for_update) durante a chamada ao fornecedor;
- um pedido só tem um envio e o id da etiqueta no fornecedor é único;
- a compra exige o valor que a administradora viu na tela.
"""
import re

from django.db import transaction
from django.utils import timezone

from apps.shipping import config
from apps.shipping.providers import melhorenvio, superfrete
from apps.shipping.providers.base import ProviderError, money_to_cents

API_PROVIDERS = (superfrete.PROVIDER, melhorenvio.PROVIDER)

NFE_RE = re.compile(r"^\d{44}$")


class LabelError(Exception):
    def __init__(self, code, message, status=409):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def _locked(order_id):
    from apps.shipping.models import Shipment

    shipment = Shipment.objects.select_for_update().select_related("order", "order__customer").filter(order_id=order_id).first()
    if not shipment:
        raise LabelError("NO_SHIPMENT", "Este pedido não tem frete escolhido no checkout.", 404)
    if shipment.provider not in API_PROVIDERS:
        raise LabelError("NOT_SUPPORTED", "A etiqueta deste frete é feita fora do sistema (veja as instruções no envio).")
    order = shipment.order
    if order.payment_status != "PAID" or order.status in ("CANCELED",):
        raise LabelError("ORDER_NOT_READY", "A etiqueta só pode ser comprada para pedidos pagos.")
    return shipment


def _provider_error(shipment, e):
    if isinstance(e, superfrete.InsufficientBalance):
        shipment.last_error = e.message[:300]
        code, status = superfrete.INSUFFICIENT_BALANCE, 402
    else:
        shipment.last_error = (e.detail or e.message)[:300]
        code, status = "PROVIDER_ERROR", 502
    shipment.updated_at = timezone.now()
    shipment.save(update_fields=["last_error", "updated_at"])
    err = LabelError(code, f"{e.message} {('Detalhe: ' + e.detail) if e.detail and code == 'PROVIDER_ERROR' else ''}".strip(), status)
    err.persist = (shipment.pk, shipment.last_error)  # gravado de novo fora da transação, que será desfeita
    return err


def _keeps_errors(fn):
    """A falha do fornecedor fica registrada no envio mesmo quando a transação é desfeita."""
    import functools

    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except LabelError as e:
            persist = getattr(e, "persist", None)
            if persist:
                from apps.shipping.models import Shipment

                Shipment.objects.filter(pk=persist[0]).update(last_error=persist[1], updated_at=timezone.now())
            raise
    return wrapper


def _provider_of(order_id):
    from apps.shipping.models import Shipment

    return Shipment.objects.filter(order_id=order_id).values_list("provider", flat=True).first()


def _digits(value):
    return re.sub(r"\D", "", str(value or ""))


def _recipient(order, document):
    doc = _digits(document)
    if len(doc) not in (11, 14) or len(set(doc)) == 1:
        raise LabelError("INVALID_INPUT", "Informe o CPF (11 números) ou CNPJ (14 números) da destinatária.", 400)
    to = {
        "name": order.shipping_recipient_name or "",
        "phone": _digits(order.shipping_phone),
        "email": getattr(order.customer, "email", None) or "",
        "address": order.shipping_street or "",
        "complement": order.shipping_complement or "",
        "number": order.shipping_number or "",
        "district": order.shipping_district or "",
        "city": order.shipping_city or "",
        "state_abbr": (order.shipping_state or "").upper(),
        "country_id": "BR",
        "postal_code": _digits(order.shipping_cep),
    }
    to["document" if len(doc) == 11 else "company_document"] = doc
    return {k: v for k, v in to.items() if v}


@_keeps_errors
def prepare(order_id, *, recipient_document, invoice_key=None):
    if _provider_of(order_id) == superfrete.PROVIDER:
        return _sf_prepare(order_id, recipient_document=recipient_document, invoice_key=invoice_key)
    return _me_prepare(order_id, recipient_document=recipient_document, invoice_key=invoice_key)


def _me_prepare(order_id, *, recipient_document, invoice_key=None):
    """Coloca a etiqueta no carrinho do Melhor Envio (ainda sem pagar)."""
    missing = melhorenvio.missing_settings(for_labels=True)
    if missing or not melhorenvio.is_connected():
        raise LabelError("NOT_CONFIGURED", "Melhor Envio sem configuração completa: " + ", ".join(missing or ["conexão"]) + ".")
    invoice = _digits(invoice_key)
    if invoice and not NFE_RE.match(invoice):
        raise LabelError("INVALID_INPUT", "A chave da NF-e tem 44 números.", 400)
    with transaction.atomic():
        shipment = _locked(order_id)
        if shipment.label_status != "NONE" or shipment.provider_order_id:
            raise LabelError("ALREADY_IN_PROGRESS", "Este pedido já tem etiqueta em andamento.")
        packages = (shipment.package or {}).get("packages") or []
        if len(packages) != 1 or not isinstance(packages[0].get("dimensions"), dict):
            raise LabelError("MULTI_VOLUME", "A cotação deste pedido tem mais de um volume. Faça esta etiqueta pelo painel do Melhor Envio.")
        pkg = packages[0]
        order = shipment.order
        items = list(order.items.all())
        payload = {
            "service": int(shipment.service_id),
            "from": melhorenvio.sender(),
            "to": _recipient(order, recipient_document),
            "products": [
                {"name": (it.product_name_snapshot or "Peça")[:100], "quantity": str(it.quantity),
                 "unitary_value": f"{it.unit_price_cents / 100:.2f}"}
                for it in items
            ],
            "volumes": [{
                "height": int(pkg["dimensions"].get("height") or 0),
                "width": int(pkg["dimensions"].get("width") or 0),
                "length": int(pkg["dimensions"].get("length") or 0),
                "weight": float(pkg.get("weightKg") or 0),
            }],
            "options": {
                "insurance_value": round(config.insurance_cents(sum(it.line_total_cents for it in items), sum(it.quantity for it in items)) / 100, 2),
                "receipt": False, "own_hand": False, "reverse": False,
                "non_commercial": not invoice,
                "tags": [{"tag": order.code}],
            },
        }
        if invoice:
            payload["options"]["invoice"] = {"key": invoice}
        try:
            data = melhorenvio.cart_add(payload)
        except ProviderError as e:
            raise _provider_error(shipment, e)
        now = timezone.now()
        shipment.provider_order_id = str(data["id"])[:64]
        shipment.provider_protocol = str(data.get("protocol") or "")[:64] or None
        shipment.label_price_cents = money_to_cents(data.get("price"))
        shipment.label_status = "IN_CART"
        shipment.last_error = None
        shipment.updated_at = now
        shipment.save()
        return shipment


@_keeps_errors
def purchase(order_id, *, confirm_price_cents):
    if _provider_of(order_id) == superfrete.PROVIDER:
        return _sf_purchase(order_id, confirm_price_cents=confirm_price_cents)
    return _me_purchase(order_id, confirm_price_cents=confirm_price_cents)


def _me_purchase(order_id, *, confirm_price_cents):
    """Paga a etiqueta com o saldo do Melhor Envio e gera. Exige o valor exibido na tela."""
    with transaction.atomic():
        shipment = _locked(order_id)
        if shipment.label_status == "IN_CART":
            if shipment.label_price_cents is None or confirm_price_cents != shipment.label_price_cents:
                raise LabelError("PRICE_CONFIRMATION", "Confirme o valor atual da etiqueta antes de comprar.")
            try:
                melhorenvio.checkout([shipment.provider_order_id])
            except ProviderError as e:
                raise _provider_error(shipment, e)
            shipment.label_status = "PURCHASED"
            shipment.label_purchased_at = timezone.now()
            shipment.save()
        elif shipment.label_status != "PURCHASED":
            raise LabelError("INVALID_STATE", "A etiqueta não está pronta para compra." if shipment.label_status == "NONE" else "Esta etiqueta já foi comprada.")
        # gerar (também serve para tentar de novo quando a geração falhou)
        try:
            result = melhorenvio.generate([shipment.provider_order_id])
        except ProviderError as e:
            raise _provider_error(shipment, e)
        info = result.get(shipment.provider_order_id) or {}
        if info.get("status") is True:
            shipment.label_status = "GENERATED"
            shipment.label_generated_at = timezone.now()
            shipment.last_error = None
        else:
            shipment.last_error = (str(info.get("message") or "Etiqueta paga, mas ainda não gerada.") )[:300]
        shipment.updated_at = timezone.now()
        shipment.save()
        return shipment


@_keeps_errors
def print_url(order_id):
    from apps.shipping.models import Shipment

    shipment = Shipment.objects.filter(order_id=order_id).first()
    if shipment and shipment.provider == superfrete.PROVIDER:
        # A SuperFrete imprime etiquetas pagas ("released") em diante.
        if shipment.label_status not in ("PURCHASED", "GENERATED") or not shipment.provider_order_id:
            raise LabelError("INVALID_STATE", "Pague a etiqueta antes de imprimir.")
        try:
            return superfrete.print_url(shipment.provider_order_id)
        except ProviderError as e:
            raise _provider_error(shipment, e)
    if not shipment or shipment.provider != melhorenvio.PROVIDER or shipment.label_status != "GENERATED":
        raise LabelError("INVALID_STATE", "A etiqueta ainda não foi gerada.")
    try:
        return melhorenvio.print_url([shipment.provider_order_id])
    except ProviderError as e:
        raise _provider_error(shipment, e)


@_keeps_errors
def remove_from_cart(order_id):
    with transaction.atomic():
        shipment = _locked(order_id)
        if shipment.label_status != "IN_CART":
            raise LabelError("INVALID_STATE", "Só dá para remover uma etiqueta que ainda não foi paga.")
        try:
            if shipment.provider == superfrete.PROVIDER:
                superfrete.cancel(shipment.provider_order_id, f"Etiqueta não paga removida pela loja ({shipment.order.code})")
            else:
                melhorenvio.cart_remove(shipment.provider_order_id)
        except ProviderError as e:
            raise _provider_error(shipment, e)
        shipment.provider_order_id = None
        shipment.provider_protocol = None
        shipment.label_price_cents = None
        shipment.label_status = "NONE"
        shipment.updated_at = timezone.now()
        shipment.save()
        return shipment


# ---------------------------------------------------------------- SuperFrete
def _sf_recipient(order, document):
    doc = _digits(document)
    if len(doc) not in (11, 14) or len(set(doc)) == 1:
        raise LabelError("INVALID_INPUT", "Informe o CPF (11 números) ou CNPJ (14 números) da destinatária.", 400)
    phone = _digits(order.shipping_phone)
    if phone.startswith("55") and len(phone) in (12, 13):
        phone = phone[2:]
    to = {
        "name": (order.shipping_recipient_name or "")[:32],
        "phone": phone if len(phone) in (10, 11) else "",
        "email": (getattr(order.customer, "email", None) or "")[:100],
        "address": (order.shipping_street or "")[:50],
        "complement": (order.shipping_complement or "")[:20],
        "number": (order.shipping_number or "")[:10],
        "district": (order.shipping_district or "")[:50],
        "city": (order.shipping_city or "")[:50],
        "state_abbr": (order.shipping_state or "").upper(),
        "postal_code": _digits(order.shipping_cep),
        "document": doc,
    }
    for key in ("name", "address", "district", "city", "state_abbr", "postal_code"):
        if not to[key]:
            raise LabelError("INVALID_ADDRESS", "O endereço de entrega do pedido está incompleto.", 400)
    return {k: v for k, v in to.items() if v}


def _sf_prepare(order_id, *, recipient_document, invoice_key=None):
    """Cria a etiqueta na SuperFrete (status "pending", ainda sem pagar)."""
    missing = superfrete.missing_settings(for_labels=True)
    if missing:
        raise LabelError("NOT_CONFIGURED", "SuperFrete sem configuração completa: " + ", ".join(config.label(n) for n in missing) + ".")
    invoice = _digits(invoice_key)
    if invoice and not NFE_RE.match(invoice):
        raise LabelError("INVALID_INPUT", "A chave da NF-e tem 44 números.", 400)
    with transaction.atomic():
        shipment = _locked(order_id)
        if shipment.label_status not in ("NONE", "CANCELED") or (shipment.provider_order_id and shipment.label_status != "CANCELED"):
            raise LabelError("ALREADY_IN_PROGRESS", "Este pedido já tem etiqueta em andamento.")
        packages = (shipment.package or {}).get("packages") or []
        if len(packages) != 1 or not isinstance(packages[0].get("dimensions"), dict):
            raise LabelError("MULTI_VOLUME", "A cotação deste pedido não tem uma caixa única. Faça esta etiqueta pelo painel da SuperFrete.")
        pkg = packages[0]
        dims = pkg["dimensions"]
        try:
            volume = {"height": float(dims.get("height")), "width": float(dims.get("width")),
                      "length": float(dims.get("length")), "weight": float(pkg.get("weightKg"))}
        except (TypeError, ValueError):
            raise LabelError("MISSING_MEASURES", "A cotação deste pedido não tem peso e medidas da caixa.")
        if min(volume.values()) <= 0:
            raise LabelError("MISSING_MEASURES", "A cotação deste pedido não tem peso e medidas da caixa.")
        order = shipment.order
        items = list(order.items.all())
        insurance = config.insurance_cents(sum(it.line_total_cents for it in items), sum(it.quantity for it in items))
        payload = {
            "from": superfrete.sender(),
            "to": _sf_recipient(order, recipient_document),
            "service": int(shipment.service_id),
            "volumes": volume,
            "products": [
                {"name": (it.product_name_snapshot or "Peça")[:100], "quantity": int(it.quantity),
                 "unitary_value": round(it.unit_price_cents / 100, 2)}
                for it in items
            ],
            "options": {
                "insurance_value": round(insurance / 100, 2) if insurance else None,
                "use_insurance_value": insurance > 0,
                "receipt": False, "own_hand": False,
                "tags": [{"tag": order.code}],
            },
            "platform": "MYLLER",
        }
        if invoice:
            payload["options"]["invoice"] = {"key": invoice}
        try:
            data = superfrete.cart_add(payload)
        except ProviderError as e:
            raise _provider_error(shipment, e)
        shipment.provider_order_id = str(data["id"])[:64]
        shipment.provider_protocol = str(data.get("protocol") or "")[:64] or None
        shipment.label_price_cents = money_to_cents(data.get("price"))
        shipment.label_status = "IN_CART"
        shipment.label_purchased_at = shipment.label_generated_at = None
        shipment.last_error = None
        shipment.updated_at = timezone.now()
        shipment.save()
        return shipment


def _sf_purchase(order_id, *, confirm_price_cents):
    """Paga a etiqueta com o saldo da carteira SuperFrete. Exige o valor exibido na tela."""
    from apps.shipping import tracking

    with transaction.atomic():
        shipment = _locked(order_id)
        if shipment.label_status != "IN_CART":
            raise LabelError("INVALID_STATE", "A etiqueta não está pronta para pagamento." if shipment.label_status in ("NONE", "CANCELED") else "Esta etiqueta já foi paga.")
        if shipment.label_price_cents is None or confirm_price_cents != shipment.label_price_cents:
            raise LabelError("PRICE_CONFIRMATION", "Confirme o valor atual da etiqueta antes de pagar.")
        try:
            data = superfrete.checkout(shipment.provider_order_id)
        except ProviderError as e:
            raise _provider_error(shipment, e)
        now = timezone.now()
        shipment.label_status = "PURCHASED"
        shipment.label_purchased_at = now
        shipment.last_error = None
        orders = ((data.get("purchase") or {}).get("orders") or []) if isinstance(data, dict) else []
        info = next((o for o in orders if isinstance(o, dict) and str(o.get("id")) == shipment.provider_order_id), {})
        if info.get("tracking"):
            tracking.set_tracking_code(shipment.order, info.get("tracking"))
            shipment.label_status = "GENERATED"
            shipment.label_generated_at = now
        shipment.updated_at = now
        shipment.save()
        return shipment
