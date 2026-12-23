"""Junta "Único", "Tamanho único" e "Veste do 36-42" em um tamanho só: "Tamanho único".

A mesma peça tinha ficado com o estoque dividido entre eles. Quando os dois lados tinham saldo,
era a mesma peça contada duas vezes: fica o maior saldo e a diferença vira um ajuste no histórico.
Movimentações e itens de pedido são mantidos (data, quantidade, motivo, autor) e passam para o
tamanho que ficou.
"""
import re
import unicodedata

from django.db import migrations
from django.utils import timezone

TARGET = "Tamanho único"
ALIASES = {"u", "unico", "tamanhounico", "vestedo3642", "vestedo36ao42", "veste3642", "veste36ao42"}
REASON = "Tamanho único cadastrado em dobro: saldo repetido removido"


def _plain(label):
    text = unicodedata.normalize("NFKD", label or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]", "", text)


def _merge_variant(apps, source, target, now):
    Inventory = apps.get_model("inventory", "Inventory")
    Movement = apps.get_model("inventory", "InventoryMovement")
    OrderItem = apps.get_model("orders", "OrderItem")

    # As chaves do Pix terminam com a variação ("sale:<pagamento>:<variação>"): acompanham a troca
    # para o mesmo pagamento continuar reconhecido como já baixado ou liberado.
    for movement in Movement.objects.filter(variant_id=source.id):
        key = movement.idempotency_key or ""
        if key.endswith(f":{source.id}"):
            new_key = key[: -len(str(source.id))] + str(target.id)
            if not Movement.objects.filter(idempotency_key=new_key).exists():
                movement.idempotency_key = new_key
        movement.variant_id = target.id
        movement.save(update_fields=["variant", "idempotency_key"])
    OrderItem.objects.filter(variant_id=source.id).update(variant_id=target.id)

    old = Inventory.objects.select_for_update().filter(variant_id=source.id).first()
    new = Inventory.objects.select_for_update().filter(variant_id=target.id).first()
    if old and not new:
        old.variant_id = target.id
        old.updated_at = now
        old.save(update_fields=["variant", "updated_at"])
    elif old:
        total = old.quantity_on_hand + new.quantity_on_hand
        reserved = old.quantity_reserved + new.quantity_reserved
        on_hand = max(old.quantity_on_hand, new.quantity_on_hand, reserved)
        new.quantity_on_hand, new.quantity_reserved = on_hand, reserved
        new.min_stock = max(old.min_stock, new.min_stock)
        new.updated_at = now
        new.save(update_fields=["quantity_on_hand", "quantity_reserved", "min_stock", "updated_at"])
        old.delete()
        if total > on_hand:
            Movement.objects.create(variant_id=target.id, type="ADJUSTMENT_OUT", quantity=total - on_hand,
                                    reason=REASON, created_at=now)
    if source.is_active and not target.is_active:
        target.is_active = True
        target.updated_at = now
        target.save(update_fields=["is_active", "updated_at"])
    source.delete()


def forwards(apps, schema_editor):
    Size = apps.get_model("catalog", "Size")
    Variant = apps.get_model("catalog", "ProductVariant")
    same = [s for s in Size.objects.order_by("created_at", "id") if _plain(s.label) in ALIASES]
    if not same:
        return
    now = timezone.now()
    keep = next((s for s in same if _plain(s.label) == "tamanhounico"), None) or same[0]
    for size in same:
        if size.id == keep.id:
            continue
        for variant in Variant.objects.filter(size_id=size.id):
            twin = Variant.objects.filter(product_id=variant.product_id, size_id=keep.id).first()
            if twin is None:
                variant.size_id = keep.id
                variant.updated_at = now
                variant.save(update_fields=["size", "updated_at"])
            else:
                _merge_variant(apps, variant, twin, now)
        size.delete()
    keep.label = TARGET
    keep.sort_order = max(s.sort_order for s in same)
    keep.updated_at = now
    keep.save(update_fields=["label", "sort_order", "updated_at"])


class Migration(migrations.Migration):
    dependencies = [
        ("inventory", "0003_write_off_dismissal"),
        ("catalog", "0005_product_cost"),
        ("orders", "0005_shipping_integrations"),
    ]
    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
