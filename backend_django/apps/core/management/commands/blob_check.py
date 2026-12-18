"""Verifica o Blob da Cube sem expor a chave.

    python manage.py blob_check                # só leitura: lista 1 arquivo (permissão blob:read)
    python manage.py blob_check --write-test   # envia um arquivo de teste de 1 pixel e apaga só ele (blob:write)

Nenhuma foto existente é alterada. O arquivo de teste fica em <prefixo>/_verificacao/.
"""
import urllib.parse
import urllib.request
import uuid

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from apps.core.storage import CubeBlobError, CubeBlobProductImageStorage

# PNG 1x1 transparente
PIXEL = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
    "1f15c4890000000d49444154789c63000100000500010d0a2db40000000049454e44ae426082"
)


class Command(BaseCommand):
    help = "Verifica a conexão e as permissões do Blob da Cube (sem mostrar a chave)."

    def add_arguments(self, parser):
        parser.add_argument("--write-test", action="store_true", help="Envia e apaga um arquivo de teste.")

    def handle(self, *args, **opts):
        blob = CubeBlobProductImageStorage()
        self.stdout.write(f"Backend de fotos: {getattr(settings, 'PRODUCT_IMAGE_STORAGE_BACKEND', 'local')}")
        self.stdout.write(f"Chave configurada: {'sim' if blob.api_key else 'não'}")
        if not blob.api_key:
            raise CommandError("MYLLER_BLOB_API_KEY não está definida.")
        query = urllib.parse.urlencode({"limit": 1, "prefix": f"{blob.prefix}/"} if blob.prefix else {"limit": 1})
        try:
            blob._api("GET", f"/blob/objects?{query}")
            self.stdout.write(self.style.SUCCESS("Leitura OK (blob:read)."))
        except CubeBlobError as e:
            raise CommandError(f"Leitura falhou: {e}") from None
        if not opts["write_test"]:
            self.stdout.write("Envio não testado. Use --write-test para enviar e apagar um arquivo de teste.")
            return
        test = CubeBlobProductImageStorage()
        test.prefix = f"{blob.prefix}/_verificacao".strip("/")
        try:
            stored = test.save(content=PIXEL, content_type="image/png", filename="teste.png", stable_name=f"teste-{uuid.uuid4().hex[:12]}")
        except CubeBlobError as e:
            raise CommandError(f"Envio falhou: {e}") from None
        self.stdout.write(self.style.SUCCESS(f"Envio OK (blob:write): {stored.url}"))
        try:
            with urllib.request.urlopen(urllib.request.Request(stored.url, method="HEAD"), timeout=15) as resp:
                self.stdout.write(self.style.SUCCESS(f"Link público OK (HTTP {resp.status})."))
        except Exception as e:
            self.stdout.write(self.style.WARNING(f"Link público ainda não respondeu ({type(e).__name__}); a CDN pode levar alguns segundos."))
        try:
            test._api("DELETE", f"/blob/objects/{stored.storage_key}")
            self.stdout.write(self.style.SUCCESS("Arquivo de teste apagado."))
        except CubeBlobError as e:
            self.stdout.write(self.style.WARNING(f"Não foi possível apagar o arquivo de teste ({e}). Apague {stored.url} pelo painel da Cube."))
