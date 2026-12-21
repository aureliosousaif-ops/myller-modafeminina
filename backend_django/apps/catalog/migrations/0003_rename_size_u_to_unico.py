"""O tamanho "U" passa a se chamar "Único" (como aparece na loja e no painel).

Se os dois já existem, as peças do "U" passam para o "Único" (quando a peça ainda não tem
o "Único") e o "U" só é apagado se ficar sem nenhuma variação.
"""
from django.db import migrations
from django.utils import timezone

OLD, NEW = "U", "Único"


def forwards(apps, schema_editor):
    Size = apps.get_model("catalog", "Size")
    Variant = apps.get_model("catalog", "ProductVariant")
    old = Size.objects.filter(label=OLD).first()
    if old is None:
        return
    new = Size.objects.filter(label=NEW).first()
    if new is None:
        old.label = NEW
        old.updated_at = timezone.now()
        old.save(update_fields=["label", "updated_at"])
        return
    for variant in Variant.objects.filter(size_id=old.id):
        if not Variant.objects.filter(product_id=variant.product_id, size_id=new.id).exists():
            variant.size_id = new.id
            variant.save(update_fields=["size"])
    if not Variant.objects.filter(size_id=old.id).exists():
        old.delete()


def backwards(apps, schema_editor):
    Size = apps.get_model("catalog", "Size")
    if not Size.objects.filter(label=OLD).exists():
        Size.objects.filter(label=NEW).update(label=OLD, updated_at=timezone.now())


class Migration(migrations.Migration):
    dependencies = [("catalog", "0002_shipping_integrations")]
    operations = [migrations.RunPython(forwards, backwards)]
