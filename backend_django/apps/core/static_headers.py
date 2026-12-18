"""Cabeçalhos de cache dos arquivos do site servidos pelo WhiteNoise.

HTML, JS e CSS não têm versão no nome do arquivo. Com cache longo (a CDN da
Cube aplicava 4 horas), o navegador seguia com o painel ou a loja antigos
depois de um deploy. ``no-cache`` faz o navegador revalidar a cada visita
(resposta 304 rápida pelo ETag quando nada mudou). Imagens e fontes mantêm
o cache padrão.
"""

REVALIDATE_SUFFIXES = (".html", ".js", ".mjs", ".css")


def add_headers(headers, path, url):
    if path.lower().endswith(REVALIDATE_SUFFIXES):
        headers["Cache-Control"] = "no-cache"
