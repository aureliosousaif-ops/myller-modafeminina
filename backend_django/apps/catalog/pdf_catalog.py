"""Leitura de PDF para a importação de peças: texto, posição das linhas e fotos.

Dois formatos são aceitos:
- tabela (uma peça por linha, com cabeçalho Nome/Categoria/Preço...): cada foto vai para
  a linha da mesma página que estiver na altura dela;
- catálogo (uma peça por página: nome, preço, descrição, tamanhos e foto): todas as fotos
  da página vão para a peça da página.

As fotos saem do PDF sem biblioteca de imagem: JPEG é copiado como está e imagens
RGB/cinza/CMYK de 8 bits viram PNG.
"""
import hashlib
import re
import struct
import zlib

MIN_SIDE_PX = 120          # menores que isso são ícones, logos e enfeites
MAX_PIXELS = 30_000_000
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_IMAGES_PER_ROW = 8


def _mul(a, b):
    """Produto de matrizes PDF [a b c d e f] (a aplicada antes de b)."""
    return [
        a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
    ]


def _png(width, height, channels, pixels):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    stride = width * channels
    raw = b"".join(b"\x00" + pixels[y * stride:(y + 1) * stride] for y in range(height))
    color = {1: 0, 3: 2}[channels]
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, color, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))


def _channels(obj):
    cs = obj.get("/ColorSpace")
    cs = cs.get_object() if hasattr(cs, "get_object") else cs
    if isinstance(cs, list) and cs:
        kind = str(cs[0])
        if kind == "/ICCBased":
            return int(cs[1].get_object().get("/N", 3))
        if kind in ("/Indexed", "/Separation", "/DeviceN", "/Pattern"):
            return None
        cs = kind
    return {"/DeviceRGB": 3, "/DeviceGray": 1, "/DeviceCMYK": 4, "/CalRGB": 3, "/CalGray": 1}.get(str(cs))


def _decode_image(obj):
    """Imagem do PDF → (bytes, content_type) ou None quando não dá para aproveitar."""
    width, height = int(obj.get("/Width", 0)), int(obj.get("/Height", 0))
    if width < MIN_SIDE_PX or height < MIN_SIDE_PX or width * height > MAX_PIXELS:
        return None
    filters = obj.get("/Filter")
    filters = [str(f) for f in (filters if isinstance(filters, list) else [filters] if filters else [])]
    raw = obj._data  # dados ainda codificados
    if filters and filters[-1] == "/DCTDecode":
        data = raw
        for f in filters[:-1]:
            if f != "/FlateDecode":
                return None
            data = zlib.decompress(data)
        return (data, "image/jpeg") if data[:2] == b"\xff\xd8" else None
    if not all(f == "/FlateDecode" for f in filters) or int(obj.get("/BitsPerComponent", 8)) != 8:
        return None
    if obj.get("/ImageMask") or obj.get("/Decode"):
        return None
    channels = _channels(obj)
    if channels not in (1, 3, 4):
        return None
    pixels = obj.get_data()
    if len(pixels) < width * height * channels:
        return None
    if channels == 4:  # CMYK → RGB
        out = bytearray(width * height * 3)
        for i in range(width * height):
            c, m, y, k = pixels[i * 4:i * 4 + 4]
            out[i * 3] = (255 - c) * (255 - k) // 255
            out[i * 3 + 1] = (255 - m) * (255 - k) // 255
            out[i * 3 + 2] = (255 - y) * (255 - k) // 255
        pixels, channels = bytes(out), 3
    return _png(width, height, channels, pixels[:width * height * channels]), "image/png"


def page_images(page):
    """Fotos da página com a caixa onde aparecem (coordenadas do PDF, y para cima)."""
    from pypdf.generic import ContentStream

    found = []

    def walk(content, resources, ctm, depth):
        xobjects = (resources or {}).get("/XObject")
        xobjects = xobjects.get_object() if xobjects is not None else {}
        stack, m = [], list(ctm)
        try:
            ops = ContentStream(content, page.pdf).operations
        except Exception:
            return
        for operands, op in ops:
            if op == b"q":
                stack.append(list(m))
            elif op == b"Q" and stack:
                m = stack.pop()
            elif op == b"cm" and len(operands) == 6:
                m = _mul([float(x) for x in operands], m)
            elif op == b"Do" and operands:
                obj = xobjects.get(operands[0]) if hasattr(xobjects, "get") else None
                obj = obj.get_object() if obj is not None else None
                if obj is None:
                    continue
                kind = obj.get("/Subtype")
                if kind == "/Image":
                    xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]]
                    ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]]
                    found.append({"obj": obj, "box": (min(xs), min(ys), max(xs), max(ys))})
                elif kind == "/Form" and depth < 3:
                    fm = obj.get("/Matrix") or [1, 0, 0, 1, 0, 0]
                    walk(obj, obj.get("/Resources") or resources, _mul([float(x) for x in fm], m), depth + 1)

    walk(page.get_contents(), page.get("/Resources"), [1, 0, 0, 1, 0, 0], 0)
    out = []
    for item in found:
        try:
            decoded = _decode_image(item["obj"])
        except Exception:
            decoded = None
        if decoded and len(decoded[0]) <= MAX_IMAGE_BYTES:
            data, ctype = decoded
            out.append({"data": data, "contentType": ctype, "box": item["box"],
                        "hash": hashlib.sha256(data).hexdigest(),
                        "width": int(item["obj"].get("/Width")), "height": int(item["obj"].get("/Height"))})
    return out


def _key(text):
    return re.sub(r"[\W_]+", "", text or "").lower()


def line_positions(page):
    """Altura (y) de cada linha de texto da página, indexada pelo texto sem espaços."""
    frags = []

    def visit(text, cm, tm, _font, _size):
        if text and text.strip():
            x = tm[4] * cm[0] + tm[5] * cm[2] + cm[4]
            y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
            frags.append((round(y, 1), x, text))

    try:
        page.extract_text(visitor_text=visit)
    except Exception:
        return {}
    lines = {}
    for y, x, text in frags:
        bucket = next((k for k in lines if abs(k - y) <= 2.5), y)
        lines.setdefault(bucket, []).append((x, text))
    return {_key("".join(t for _x, t in sorted(parts))): y for y, parts in lines.items()}


def find_line_y(positions, text):
    key = _key(text)
    if not key:
        return None
    if key in positions:
        return positions[key]
    for k, y in positions.items():
        if key in k or (len(k) > 6 and k in key):
            return y
    return None


def drop_repeated(images_by_page):
    """Logos e marcas d'água repetidos em 3 ou mais páginas não são fotos de peça."""
    seen = {}
    for imgs in images_by_page:
        for h in {i["hash"] for i in imgs}:
            seen[h] = seen.get(h, 0) + 1
    return [[i for i in imgs if seen[i["hash"]] < 3 or len(images_by_page) < 3] for imgs in images_by_page]


def assign_by_height(rows_y, images):
    """Foto → índice da linha mais próxima na altura (a que estiver dentro da foto vence)."""
    out = {}
    valid = [(i, y) for i, y in rows_y if y is not None]
    if not valid:
        return out
    for img in images:
        x0, y0, x1, y1 = img["box"]
        center = (y0 + y1) / 2
        inside = [(abs(y - center), i) for i, y in valid if y0 - 2 <= y <= y1 + 2]
        _d, idx = min(inside or [(abs(y - center), i) for i, y in valid])
        out.setdefault(idx, []).append(img)
    return out


# --------------------------------------------------------------- catálogo (1 peça por página)
_PRICE = re.compile(r"R\$\s*([\d.]+,\d{2}|\d+(?:[.,]\d{2})?)", re.I)
_FIELD = re.compile(r"^\s*(categoria|tamanhos?|grade|estoque|quantidade|qtd|c[oó]digo|ref(?:er[eê]ncia)?|sku|se[cç][aã]o|peso)\s*[:\-]\s*(.+)$", re.I)
_FIELD_KEYS = {"categoria": "category", "tamanho": "sizes", "tamanhos": "sizes", "grade": "sizes", "estoque": "stock",
               "quantidade": "stock", "qtd": "stock", "codigo": "code", "código": "code", "ref": "code",
               "referencia": "code", "referência": "code", "sku": "code", "secao": "section", "seção": "section", "peso": "weight"}


_PRICE_LABEL = re.compile(r"\b(pre[cç]o|valor|pix|[aà] vista|cart[aã]o|de|por|apenas|s[oó]|no|na|em|at[eé]|\d+ ?x|sem juros|parcelas?|ou)\b|[:|/\-]", re.I)


def _norm_field(word):
    word = word.lower()
    for a, b in (("ç", "c"), ("ã", "a"), ("ó", "o"), ("ê", "e")):
        word = word.replace(a, b)
    return _FIELD_KEYS.get(word)


def catalog_row(lines):
    """Uma página de catálogo → dicionário de campos, ou None se não parece uma peça.

    Nome = primeira linha de texto; preço = "R$" (o marcado como PIX/à vista vence; em
    "De R$ X por R$ Y", X é o preço normal); "Campo: valor" para categoria, tamanhos,
    estoque, código, seção e peso; o resto vira a descrição, com as quebras de linha do PDF.
    """
    item, text_lines, pix, normal, plain = {}, [], None, None, []
    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        m = _FIELD.match(line)
        key = _norm_field(m.group(1)) if m else None
        if key and key not in item:
            item[key] = m.group(2).strip()
            continue
        found = _PRICE.findall(line)
        if found:
            low = line.lower()
            if re.search(r"\b\d+\s?x\b", low):
                continue  # parcelamento ("3x de R$ ..."): a loja calcula o dela
            if len(found) >= 2 and re.search(r"\bpor\b", low):
                normal = normal or found[0]
                pix = pix or found[1]
            elif re.search(r"pix|[aà] vista", low):
                pix = pix or found[0]
            elif re.search(r"\bde\b|cart[aã]o|parcel|normal", low):
                normal = normal or found[0]
            else:
                plain.extend(found)
            if not _PRICE_LABEL.sub("", _PRICE.sub("", line)).strip():
                continue  # linha só de preço: não entra na descrição
        text_lines.append(line)
    pix = pix or (plain[0] if plain else None)
    if not pix:
        return None
    if normal is None and len(plain) > 1:
        normal = next((v for v in plain if v != pix), None)
    if not text_lines:
        return None
    item.update({"name": text_lines[0], "pricePix": pix, "priceNormal": normal or "",
                 "description": "\n".join(text_lines[1:])})
    return item
