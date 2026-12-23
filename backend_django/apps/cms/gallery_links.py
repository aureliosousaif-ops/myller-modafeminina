"""Lê o link colado no painel e descobre o vídeo do TikTok.

Só TikTok: o Instagram não deixa a maioria dos Reels tocar fora do aplicativo dele.

O endereço completo é lido sem acessar a internet. Só os links curtos do botão
"Compartilhar" (vm.tiktok.com, tiktok.com/t/...) precisam de uma consulta, que segue
apenas redirecionamentos dentro do próprio TikTok.
"""
import logging
import re
import urllib.error
import urllib.request
from urllib.parse import urljoin, urlsplit

from .models import GalleryVideo

log = logging.getLogger("myller.gallery")

TIKTOK_HOSTS = {"tiktok.com", "www.tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com"}
INSTAGRAM_HOSTS = {"instagram.com", "www.instagram.com", "m.instagram.com"}
SHORT_TIKTOK_HOSTS = {"vm.tiktok.com", "vt.tiktok.com"}
TIMEOUT_SECONDS = 5
MAX_HOPS = 4
USER_AGENT = "Mozilla/5.0 (compatible; MYLLER-Loja/1.0)"

_TIKTOK_POST = re.compile(r"^/@([\w.-]{1,64})/video/(\d{8,25})(?:/|$)")
_TIKTOK_ID = re.compile(r"^/(?:player/v1|embed(?:/v\d)?|v)/(\d{8,25})(?:\.html)?(?:/|$)")

HELP = "Cole o link de um vídeo do TikTok."
INSTAGRAM_HELP = "A galeria aceita só vídeos do TikTok, que tocam dentro da loja. Poste o vídeo lá e cole o link."
SHORT_HELP = "Não consegui abrir este link curto. Abra o vídeo no navegador e cole o endereço completo que aparece lá."


class LinkError(ValueError):
    """Mensagem pronta para mostrar no painel."""


def _split(link):
    text = str(link or "").strip()
    if not text:
        raise LinkError("Cole o link do vídeo.")
    # O app do celular às vezes copia um texto junto: usa só o endereço.
    found = re.search(r"https?://\S+", text)
    text = found.group(0) if found else f"https://{text}"
    if len(text) > 2000:
        raise LinkError(HELP)
    try:
        parts = urlsplit(text)
        host, port = (parts.hostname or "").lower(), parts.port
    except ValueError:
        raise LinkError(HELP) from None
    if host in INSTAGRAM_HOSTS:
        raise LinkError(INSTAGRAM_HELP)
    if parts.username or parts.password or port not in (None, 80, 443) or host not in TIKTOK_HOSTS:
        raise LinkError(HELP)
    return host, parts.path or "/", parts.query


def _match(path):
    post = _TIKTOK_POST.match(path)
    if post:
        user, number = post.groups()
        return GalleryVideo.TIKTOK, number, f"https://www.tiktok.com/@{user}/video/{number}"
    only_id = _TIKTOK_ID.match(path)
    if only_id:
        return GalleryVideo.TIKTOK, only_id.group(1), f"https://m.tiktok.com/v/{only_id.group(1)}.html"
    return None


def _is_short(host, path):
    if host in SHORT_TIKTOK_HOSTS:
        return path.strip("/") != ""
    return path.startswith("/t/")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _next_address(url):
    """Um passo do redirecionamento, sem seguir sozinho nem baixar a página."""
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(urllib.request.Request(url, headers={"User-Agent": USER_AGENT}), timeout=TIMEOUT_SECONDS):
            return None
    except urllib.error.HTTPError as exc:
        with exc:
            location = exc.headers.get("Location") if exc.code in (301, 302, 303, 307, 308) else None
        return urljoin(url, location) if location else None


def parse_link(link):
    """Devolve (plataforma, id da publicação, endereço oficial) ou levanta LinkError."""
    host, path, query = _split(link)
    for _hop in range(MAX_HOPS):
        short = _is_short(host, path)
        found = None if short else _match(path)
        if found:
            return found
        if not short:
            break
        try:
            # O endereço é remontado com um host da lista: nunca acessa outro servidor.
            target = _next_address(f"https://{host}{path}" + (f"?{query}" if query else ""))
        except (OSError, ValueError) as exc:
            log.warning("Link curto não abriu: %s", type(exc).__name__)
            raise LinkError(SHORT_HELP) from None
        if not target:
            raise LinkError(SHORT_HELP)
        try:
            host, path, query = _split(target)
        except LinkError:
            raise LinkError(SHORT_HELP) from None
    else:
        raise LinkError(SHORT_HELP)
    if "/photo/" in path:
        raise LinkError("Esta publicação do TikTok é de fotos. A galeria só aceita vídeos.")
    raise LinkError("Este link do TikTok não é de um vídeo. Abra o vídeo e copie o link dele.")
