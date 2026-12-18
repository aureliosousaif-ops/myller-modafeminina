"""Consulta controlada do rastreio dos pedidos a caminho (rode por agendador, por exemplo a cada 2 horas).

Respeita o intervalo mínimo por pedido e para no limite informado. Não compra nem altera etiquetas.
"""
from django.core.management.base import BaseCommand

from apps.shipping import tracking


class Command(BaseCommand):
    help = "Atualiza o rastreio dos pedidos enviados (Melhor Envio e Correios)."

    def add_arguments(self, parser):
        parser.add_argument("--limit", type=int, default=30)

    def handle(self, *args, limit, **options):
        ids = tracking.due_for_auto_sync(limit=max(1, min(limit, 200)))
        updated = failed = 0
        for order_id in ids:
            try:
                updated += tracking.sync_order(order_id, interval=tracking.AUTO_SYNC_INTERVAL)
            except tracking.TrackingError as e:
                failed += 1
                self.stderr.write(f"{order_id}: {e.code}")
        self.stdout.write(f"Pedidos consultados: {len(ids)}; movimentações novas: {updated}; falhas: {failed}")
