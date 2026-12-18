"""Dá baixa no estoque de pedidos PIX pagos antes da correção da baixa automática.

Até dez/2026 a aprovação do PIX deixava a peça "reservada" para sempre: o estoque
físico (quantity_on_hand) não diminuía. Este comando encontra esses pagamentos e,
só quando pedido, transforma a reserva em saída, do mesmo jeito que a aprovação faz hoje.

Por padrão ele só LISTA, sem gravar nada:
    python manage.py consume_paid_reservations

Para aplicar, informe os pedidos um a um, depois de conferir que nenhuma "Saída" manual
já foi registrada para eles no painel (senão a peça seria descontada duas vezes):
    python manage.py consume_paid_reservations --apply --order <id> --order <id>
"""
from django.core.management.base import BaseCommand, CommandError

from apps.inventory.models import InventoryMovement
from apps.payments.models import Payment
from apps.payments.views import StockConsumptionError, consume_reservation


class Command(BaseCommand):
    help = "Lista (ou, com --apply e --order, baixa) reservas de pedidos PIX já pagos."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="Grava a baixa dos pedidos informados em --order.")
        parser.add_argument("--order", action="append", default=[], help="ID do pedido a baixar (repita para vários).")

    def _pending(self):
        paid = Payment.objects.filter(status="PAID").select_related("order").order_by("paid_at")
        for p in paid:
            if InventoryMovement.objects.filter(payment_id=p.id, type="OUT", idempotency_key__startswith=f"sale:{p.id}:").exists():
                continue
            if InventoryMovement.objects.filter(payment_id=p.id, type="RELEASE").exists():
                continue
            if not InventoryMovement.objects.filter(order_id=p.order_id, type="RESERVE").exists():
                continue
            yield p

    def _manual_outs(self, payment):
        """Saídas manuais dos mesmos tamanhos depois do pagamento: sinal de baixa já feita à mão."""
        variant_ids = list(payment.order.items.exclude(variant_id=None).values_list("variant_id", flat=True))
        qs = InventoryMovement.objects.filter(variant_id__in=variant_ids, type__in=["OUT", "ADJUSTMENT_OUT"], order_id=None)
        if payment.paid_at:
            qs = qs.filter(created_at__gte=payment.paid_at)
        return qs.count()

    def handle(self, *args, **opts):
        pending = list(self._pending())
        if not opts["apply"]:
            if not pending:
                self.stdout.write("Nenhum pedido pago com reserva pendente.")
                return
            self.stdout.write(f"{len(pending)} pedido(s) pago(s) com a peça ainda reservada (nada foi alterado):")
            for p in pending:
                o = p.order
                outs = self._manual_outs(p)
                alert = f"  ATENÇÃO: {outs} saída(s) manual(is) dos mesmos tamanhos depois do pagamento" if outs else ""
                self.stdout.write(f"- pedido {o.id} · status {o.status} · pago em {p.paid_at:%d/%m/%Y %H:%M}{alert}")
            self.stdout.write("Confira cada um no painel. Para baixar: --apply --order <id> (um --order por pedido).")
            return

        wanted = {str(x) for x in opts["order"]}
        if not wanted:
            raise CommandError("Com --apply, informe os pedidos com --order <id>. Não existe baixa em massa.")
        by_order = {str(p.order_id): p for p in pending}
        unknown = wanted - set(by_order)
        if unknown:
            raise CommandError(f"Pedido(s) sem reserva pendente ou inexistente(s): {', '.join(sorted(unknown))}. Nada foi alterado.")
        for order_id in sorted(wanted):
            p = by_order[order_id]
            try:
                result = consume_reservation(p.order_id, p.id, reason="Venda confirmada: PIX aprovado (baixa retroativa)")
            except StockConsumptionError as exc:
                self.stderr.write(f"- pedido {order_id}: não baixado ({exc}). Conferir o estoque à mão.")
                continue
            self.stdout.write(f"- pedido {order_id}: {result['consumed']} tamanho(s) baixado(s).")
