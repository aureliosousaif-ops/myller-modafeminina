import re
import unicodedata

from django.db import IntegrityError


def slugify_text(value: str) -> str:
    """Converte texto em slug URL-safe (minúsculas, hífens, sem acentos)."""
    text = unicodedata.normalize('NFKD', str(value or ''))
    text = text.encode('ascii', 'ignore').decode('ascii')
    text = text.lower().strip()
    text = re.sub(r'[^a-z0-9]+', '-', text)
    text = re.sub(r'-{2,}', '-', text).strip('-')
    return text or 'item'


def generate_unique_slug(model, base_value: str, *, instance_id=None, field_name: str = 'slug', max_length: int = 255) -> str:
    """Gera slug único para um model, preservando o atual quando instance_id é informado.

    Usa verificação prévia + tentativa final; colisões por concorrência devem ser tratadas
    pelo chamador capturando IntegrityError e repetindo.
    """
    base = slugify_text(base_value)
    # reserva espaço para sufixo numérico
    base = base[:max_length].rstrip('-') or 'item'
    candidate = base
    n = 2
    while True:
        qs = model.objects.filter(**{field_name: candidate})
        if instance_id is not None:
            qs = qs.exclude(pk=instance_id)
        if not qs.exists():
            return candidate
        suffix = f'-{n}'
        candidate = f"{base[: max_length - len(suffix)].rstrip('-')}{suffix}"
        n += 1
