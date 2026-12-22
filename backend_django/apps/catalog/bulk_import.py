"""Cadastro de várias peças de uma vez: lê planilha (CSV ou Excel) ou PDF com tabela.

Fluxo: ``read_file`` transforma o arquivo em linhas; ``check_rows`` valida cada linha
sem gravar nada (a prévia); ``import_rows`` grava as linhas aprovadas. As peças entram
desativadas e o estoque informado vira uma entrada de estoque com motivo "Importação".
"""
import csv
import hashlib
import io
import re
import unicodedata
import zipfile
from decimal import Decimal, InvalidOperation
from xml.etree import ElementTree

MAX_BYTES = 5 * 1024 * 1024
MAX_PDF_BYTES = 25 * 1024 * 1024  # catálogo com fotos é pesado
MAX_PDF_PAGES = 200
MAX_ROWS = 300
MAX_STOCK = 10_000

# Nome da coluna como a loja escreve → campo interno.
COLUMNS = {
    "nome": "name", "produto": "name", "peca": "name", "descricao do produto": "name",
    "categoria": "category",
    "preco": "pricePix", "preco pix": "pricePix", "pix": "pricePix", "valor": "pricePix", "preco de venda": "pricePix",
    "preco normal": "priceNormal", "preco cartao": "priceNormal", "preco cheio": "priceNormal", "de": "priceNormal",
    "tamanhos": "sizes", "tamanho": "sizes", "grade": "sizes",
    "estoque": "stock", "quantidade": "stock", "qtd": "stock", "qtde": "stock",
    "secao": "section",
    "descricao": "description", "detalhes": "description",
    "codigo": "code", "referencia": "code", "ref": "code", "sku": "code",
    "peso": "weight", "peso g": "weight", "peso gramas": "weight",
    "comprimento": "length", "comprimento cm": "length",
    "largura": "width", "largura cm": "width",
    "altura": "height", "altura cm": "height",
}
SIZE_ORDER = ["PP", "P", "M", "G", "GG", "XG", "XGG", "EG", "EGG", "Único"]


class ImportFileError(ValueError):
    """Arquivo que não dá para ler. A mensagem vai para a tela."""


# Coluna "Seção" da planilha. Vazia ou desconhecida: Nova coleção (como sempre foi).
SECTION_ALIASES = {
    "drop": "DROP", "novidade": "DROP", "novidades": "DROP",
    "estoque": "ESTOQUE", "todas as pecas": "ESTOQUE", "so em todas as pecas": "ESTOQUE",
}


def _plain(text) -> str:
    text = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def _header_map(cells):
    mapping = {}
    for idx, cell in enumerate(cells):
        key = COLUMNS.get(_plain(cell))
        if key and key not in mapping.values():
            mapping[idx] = key
    return mapping if "name" in mapping.values() and "pricePix" in mapping.values() else None


def _rows_from_table(table):
    """Acha a linha de cabeçalho e devolve dicionários com os campos internos."""
    table = [[str(c or "").strip() for c in row] for row in table]
    for i, row in enumerate(table[:20]):
        mapping = _header_map(row)
        if mapping:
            out = []
            for line_no, cells in enumerate(table[i + 1:], start=i + 2):
                if not any(cells):
                    continue
                item = {key: (cells[idx] if idx < len(cells) else "") for idx, key in mapping.items()}
                item["line"] = line_no
                out.append(item)
            return out
    raise ImportFileError(
        "Não encontrei o cabeçalho. A primeira linha da tabela precisa ter pelo menos as colunas Nome e Preço."
    )


def _read_csv(data: bytes):
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise ImportFileError("Não consegui ler o texto do arquivo.")
    sample = text[:4000]
    delimiter = ";" if sample.count(";") >= sample.count(",") else ","
    if sample.count("\t") > max(sample.count(";"), sample.count(",")):
        delimiter = "\t"
    return _rows_from_table(list(csv.reader(io.StringIO(text), delimiter=delimiter)))


_NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def _col_index(ref: str) -> int:
    letters = re.match(r"[A-Z]+", ref or "A").group(0)
    n = 0
    for ch in letters:
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def _read_xlsx(data: bytes):
    """Lê a primeira aba de um .xlsx só com a biblioteca padrão (o arquivo é um zip de XML)."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
        names = set(zf.namelist())
        if sum(i.file_size for i in zf.infolist()) > 40 * 1024 * 1024:
            raise ImportFileError("A planilha é grande demais.")
        shared = []
        if "xl/sharedStrings.xml" in names:
            root = ElementTree.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in root.findall("m:si", _NS):
                shared.append("".join(t.text or "" for t in si.iter(f"{{{_NS['m']}}}t")))
        sheet = "xl/worksheets/sheet1.xml"
        if sheet not in names:
            sheets = sorted(n for n in names if n.startswith("xl/worksheets/sheet"))
            if not sheets:
                raise ImportFileError("A planilha não tem abas.")
            sheet = sheets[0]
        root = ElementTree.fromstring(zf.read(sheet))
    except (zipfile.BadZipFile, ElementTree.ParseError, KeyError):
        raise ImportFileError("Não consegui abrir a planilha. Salve como .xlsx ou .csv e envie de novo.") from None
    table = []
    for row in root.iter(f"{{{_NS['m']}}}row"):
        cells = {}
        for c in row.findall("m:c", _NS):
            kind = c.get("t")
            value = c.find("m:v", _NS)
            if kind == "s" and value is not None:
                text = shared[int(value.text)] if value.text and int(value.text) < len(shared) else ""
            elif kind == "inlineStr":
                text = "".join(t.text or "" for t in c.iter(f"{{{_NS['m']}}}t"))
            else:
                text = value.text if value is not None else ""
            cells[_col_index(c.get("r"))] = text or ""
        if cells:
            table.append([cells.get(i, "") for i in range(max(cells) + 1)])
        if len(table) > MAX_ROWS + 25:
            break
    return _rows_from_table(table)


def _split_pdf_line(line: str):
    for sep in ("|", ";", "\t"):
        if line.count(sep) >= 2:
            return [c.strip() for c in line.split(sep)]
    return [c.strip() for c in re.split(r"\s{2,}", line.strip())]


def _read_pdf(data: bytes):
    """PDF com texto (não escaneado). Devolve (linhas, fotos por referência).

    Tabela: uma linha por peça (colunas separadas por espaços, | ou ;); cada foto vai para a
    linha na mesma altura. Sem cabeçalho de tabela: catálogo, uma peça por página.
    """
    try:
        from pypdf import PdfReader
        from pypdf.errors import PdfReadError
    except ImportError:  # pragma: no cover - dependência do requirements.txt
        raise ImportFileError("A leitura de PDF não está instalada no servidor.") from None
    from . import pdf_catalog
    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            raise ImportFileError("O PDF tem senha. Envie uma versão sem senha.")
        if len(reader.pages) > MAX_PDF_PAGES:
            raise ImportFileError(f"O PDF tem mais de {MAX_PDF_PAGES} páginas. Divida em arquivos menores.")
        pages = []
        for page in reader.pages:
            text = page.extract_text(extraction_mode="layout") or ""
            pages.append({"lines": [l for l in text.splitlines() if l.strip()], "page": page})
    except ImportFileError:
        raise
    except (PdfReadError, ValueError, KeyError, TypeError):
        raise ImportFileError("Não consegui ler o PDF. Se ele for uma imagem escaneada, use a planilha modelo.") from None
    if not any(p["lines"] for p in pages):
        raise ImportFileError("O PDF não tem texto para ler (parece uma imagem escaneada). Use a planilha modelo.")

    photos = []
    for p in pages:
        try:
            photos.append(pdf_catalog.page_images(p["page"]))
        except Exception:
            photos.append([])
    photos = pdf_catalog.drop_repeated(photos)
    images = {}

    def keep(img, page_no, n):
        ref = f"p{page_no}-{n}"
        images[ref] = {"data": img["data"], "contentType": img["contentType"], "width": img["width"], "height": img["height"]}
        return ref

    table, meta = [], []
    for page_no, p in enumerate(pages, 1):
        for line in p["lines"]:
            table.append(_split_pdf_line(line))
            meta.append((page_no, line))
    try:
        rows = _rows_from_table(table)
    except ImportFileError:
        rows = None
    if rows is not None:
        by_page = {}
        for row in rows:
            row["images"] = []
            page_no, line = meta[row["line"] - 1]
            row["page"] = page_no
            by_page.setdefault(page_no, []).append(row)
        for page_no, page_rows in by_page.items():
            if not photos[page_no - 1]:
                continue
            pos = pdf_catalog.line_positions(pages[page_no - 1]["page"])
            ys = [(i, pdf_catalog.find_line_y(pos, meta[r["line"] - 1][1])) for i, r in enumerate(page_rows)]
            for idx, imgs in pdf_catalog.assign_by_height(ys, photos[page_no - 1]).items():
                for n, img in enumerate(imgs[:pdf_catalog.MAX_IMAGES_PER_ROW]):
                    page_rows[idx]["images"].append(keep(img, page_no, f"{idx}-{n}"))
        return rows, images

    rows = []
    clean = pdf_catalog.drop_repeated_lines([p["lines"] for p in pages])
    for page_no, p in enumerate(pages, 1):
        lines = clean[page_no - 1]
        item = pdf_catalog.labeled_row(lines) or pdf_catalog.catalog_row(lines)
        if not item:
            continue
        # A foto maior primeiro: costuma ser a principal.
        imgs = sorted(photos[page_no - 1], key=lambda i: -(i["box"][2] - i["box"][0]) * (i["box"][3] - i["box"][1]))
        item["images"] = [keep(img, page_no, n) for n, img in enumerate(imgs[:pdf_catalog.MAX_IMAGES_PER_ROW])]
        item["line"] = page_no
        item["page"] = page_no
        rows.append(item)
    if not rows:
        raise ImportFileError(
            "Não encontrei peças no PDF. Ele precisa ter uma tabela com Nome e Preço, ou uma peça por página com o nome e o preço (R$)."
        )
    return rows, images


def read_file(filename: str, data: bytes):
    """Arquivo → (linhas, fotos). Só PDF traz fotos: {referência: {data, contentType, ...}}."""
    name = (filename or "").lower()
    is_pdf = name.endswith(".pdf") or data[:5] == b"%PDF-"
    if len(data) > (MAX_PDF_BYTES if is_pdf else MAX_BYTES):
        raise ImportFileError(f"O arquivo passa de {(MAX_PDF_BYTES if is_pdf else MAX_BYTES) // (1024 * 1024)} MB.")
    images = {}
    if is_pdf:
        rows, images = _read_pdf(data)
    elif name.endswith(".xlsx") or data[:2] == b"PK":
        rows = _read_xlsx(data)
    elif name.endswith((".csv", ".txt")):
        rows = _read_csv(data)
    else:
        raise ImportFileError("Envie um arquivo .csv, .xlsx ou .pdf.")
    if not rows:
        raise ImportFileError("O arquivo não tem nenhuma peça abaixo do cabeçalho.")
    if len(rows) > MAX_ROWS:
        raise ImportFileError(f"O arquivo tem mais de {MAX_ROWS} peças. Divida em arquivos menores.")
    return rows, images


# ------------------------------------------------------------------ validação

def parse_money(value):
    """'R$ 1.299,90', '129.9', '129' → centavos. Vazio → None."""
    text = re.sub(r"[^\d,.\-]", "", str(value or ""))
    if not text:
        return None
    if "," in text:
        text = text.replace(".", "").replace(",", ".")
    elif text.count(".") > 1:
        text = text.replace(".", "")
    try:
        amount = Decimal(text)
    except InvalidOperation:
        raise ValueError from None
    if amount < 0 or amount > 1_000_000:
        raise ValueError
    return int((amount * 100).quantize(Decimal("1")))


def _int(value, low, high):
    text = re.sub(r"[^\d]", "", str(value or ""))
    if not text:
        return None
    n = int(text)
    if not low <= n <= high:
        raise ValueError
    return n


def normalize_size(label: str) -> str:
    label = re.sub(r"\s+", " ", str(label or "").strip())
    plain = _plain(label).replace(" ", "")
    if plain in ("unico", "u", "tamanhounico"):
        return "Único"
    return label.upper() if len(label) <= 4 else label


def parse_sizes(sizes, stock):
    """'P,M,G' + estoque 2 → 2 de cada; 'P:1 M:3' → por tamanho. Devolve [(tamanho, qtd)]."""
    default = _int(stock, 0, MAX_STOCK) or 0
    out = {}
    for part in re.split(r"[,/;|]+|\s+-\s+", str(sizes or "")):
        part = part.strip()
        if not part:
            continue
        m = re.match(r"^(.+?)\s*[:=x]\s*(\d+)$", part, re.I)
        label, qty = (m.group(1), int(m.group(2))) if m else (part, default)
        for token in ([label] if m or " " not in label.strip() else label.split()):
            token = normalize_size(token)
            if token and len(token) <= 20:
                if qty > MAX_STOCK:
                    raise ValueError
                out[token] = out.get(token, 0) + qty
    if not out:
        out["Único"] = default
    order = {s: i for i, s in enumerate(SIZE_ORDER)}
    return sorted(out.items(), key=lambda kv: (order.get(kv[0], 99), kv[0]))


def check_rows(rows, *, categories, existing, create_categories=False):
    """Valida as linhas. ``categories``: nome normalizado → nome real; ``existing``: (nome, categoria) já cadastrados."""
    checked, seen = [], set()
    for raw in rows:
        errors, warnings = [], []
        name = re.sub(r"\s+", " ", str(raw.get("name") or "")).strip()[:200]
        if not name:
            errors.append("Falta o nome.")
        category_raw = re.sub(r"\s+", " ", str(raw.get("category") or "")).strip()
        category = categories.get(_plain(category_raw))
        if not category_raw:
            errors.append("Falta a categoria.")
        elif not category:
            if create_categories:
                category = category_raw[:100]
                warnings.append(f"A categoria “{category}” será criada.")
            else:
                errors.append(f"A categoria “{category_raw}” não existe.")
        price = normal = None
        try:
            price = parse_money(raw.get("pricePix"))
            if price is None or price == 0:
                errors.append("Falta o preço.")
        except ValueError:
            errors.append("Preço inválido.")
        try:
            normal = parse_money(raw.get("priceNormal"))
            if normal is not None and price and normal < price:
                warnings.append("O preço normal é menor que o preço PIX.")
        except ValueError:
            errors.append("Preço normal inválido.")
        try:
            sizes = parse_sizes(raw.get("sizes"), raw.get("stock"))
        except ValueError:
            sizes = []
            errors.append("Estoque inválido.")
        section = SECTION_ALIASES.get(_plain(raw.get("section")), "COLECAO")
        measures = {}
        for key, field, high in (("weight", "weight_grams", 30_000), ("length", "length_cm", 200),
                                 ("width", "width_cm", 200), ("height", "height_cm", 200)):
            try:
                value = _int(raw.get(key), 1, high)
                if value:
                    measures[field] = value
            except ValueError:
                errors.append("Medida ou peso inválido.")
        code = re.sub(r"[^A-Za-z0-9_.-]+", "-", str(raw.get("code") or "")).strip("-")[:80]
        key = (_plain(name), _plain(category or category_raw))
        # Mesmo nome com códigos diferentes são peças diferentes (ex.: duas calças jeans).
        seen_key = key + (code.lower(),)
        if name and seen_key in seen:
            errors.append("Peça repetida no arquivo.")
        elif name and (key + (code.lower(),) in existing or (not code and key in existing)):
            errors.append("Já existe uma peça com esse nome nessa categoria.")
        seen.add(seen_key)
        checked.append({
            "line": raw.get("line"),
            "name": name,
            "category": category or category_raw,
            "pricePixCents": price,
            "priceNormalCents": normal,
            "sizes": [{"label": s, "stock": q} for s, q in sizes],
            "section": section,
            "description": str(raw.get("description") or "").strip()[:4000],
            "code": code,
            "measures": measures,
            "images": [str(r) for r in (raw.get("images") or [])][:8] if isinstance(raw.get("images"), list) else [],
            "page": raw.get("page"),
            "errors": errors,
            "warnings": warnings,
        })
    return checked


def rows_from_preview(items):
    """Linhas confirmadas na tela (já em centavos) → formato de ``check_rows``, para validar de novo."""
    out = []
    for i, it in enumerate(items[:MAX_ROWS] if isinstance(items, list) else []):
        if not isinstance(it, dict):
            continue
        def money(v):
            return "" if v in (None, "") else (f"{int(v) / 100:.2f}" if str(v).lstrip("-").isdigit() else "x")
        sizes = it.get("sizes") if isinstance(it.get("sizes"), list) else []
        measures = it.get("measures") if isinstance(it.get("measures"), dict) else {}
        out.append({
            "line": it.get("line") or i + 2,
            "name": it.get("name"), "category": it.get("category"),
            "pricePix": money(it.get("pricePixCents")), "priceNormal": money(it.get("priceNormalCents")),
            "sizes": ", ".join(f"{s.get('label')}:{int(s.get('stock') or 0)}" for s in sizes
                               if isinstance(s, dict) and str(s.get("stock") or 0).isdigit() and s.get("label")),
            "section": it.get("section"), "description": it.get("description"), "code": it.get("code"),
            "weight": measures.get("weight_grams"), "length": measures.get("length_cm"),
            "width": measures.get("width_cm"), "height": measures.get("height_cm"),
            "images": [str(r.get("ref") if isinstance(r, dict) else r)[:40] for r in it.get("images")
                       if isinstance(r, (str, dict))][:8] if isinstance(it.get("images"), list) else [],
        })
    return out


def import_rows(checked, *, admin_user_id, now):
    """Grava as linhas sem erro. Chamar dentro de ``transaction.atomic()``."""
    from apps.inventory.models import Inventory, InventoryMovement
    from .models import Category, Product, ProductVariant, Size
    from .slugify import generate_unique_slug

    categories = {_plain(c.name): c for c in Category.objects.all()}
    sizes = {s.label: s for s in Size.objects.all()}
    created = []
    for row in checked:
        if row["errors"]:
            continue
        cat = categories.get(_plain(row["category"]))
        if cat is None:
            cat = Category.objects.create(name=row["category"], slug=generate_unique_slug(Category, row["category"]),
                                          sort_order=0, is_active=True, created_at=now, updated_at=now)
            categories[_plain(cat.name)] = cat
        slug = generate_unique_slug(Product, row["name"])
        key = row["code"] or slug
        if Product.objects.filter(external_key=key).exists():
            key = slug
        product = Product.objects.create(
            external_key=key, name=row["name"], slug=slug, category=cat, description=row["description"] or None,
            section=row["section"], price_pix_cents=row["pricePixCents"], price_normal_cents=row["priceNormalCents"],
            is_active=False, created_at=now, updated_at=now, **row["measures"])
        for item in row["sizes"]:
            size = sizes.get(item["label"])
            if size is None:
                size = Size.objects.create(label=item["label"], sort_order=len(sizes) + 1, created_at=now, updated_at=now)
                sizes[size.label] = size
            variant = ProductVariant.objects.create(product=product, size=size, is_active=True, created_at=now, updated_at=now)
            Inventory.objects.create(variant=variant, quantity_on_hand=item["stock"], quantity_reserved=0, min_stock=0,
                                     created_at=now, updated_at=now)
            if item["stock"]:
                InventoryMovement.objects.create(variant=variant, type="IN", quantity=item["stock"],
                                                 reason="Importação de peças", created_by_admin_user_id=admin_user_id,
                                                 created_at=now)
        created.append({"id": str(product.id), "name": product.name, "line": row["line"], "images": row["images"]})
    return created


def save_images(created, images, *, now):
    """Envia as fotos do PDF de cada peça criada. Falha de envio não desfaz a peça.

    Devolve quantas fotos foram salvas e os nomes das peças cujas fotos falharam.
    """
    import logging
    from apps.core.storage import get_product_image_storage
    from .models import ProductImage

    storage = get_product_image_storage()
    saved, failed = 0, []
    for item in created:
        position = 0
        for ref in item.get("images") or []:
            img = images.get(ref)
            if not img:
                continue
            stable = f"{item['id'].replace('-', '')[:8]}-{hashlib.sha256(img['data']).hexdigest()[:32]}"
            if ProductImage.objects.filter(product_id=item["id"], url__contains=stable).exists():
                continue
            try:
                stored = storage.save(content=img["data"], content_type=img["contentType"],
                                      filename="foto.jpg" if img["contentType"] == "image/jpeg" else "foto.png",
                                      stable_name=stable)
            except Exception as exc:
                logging.getLogger("myller.storage").warning("Falha ao armazenar foto importada: %s: %s", type(exc).__name__, exc)
                failed.append(item["name"])
                break
            ProductImage.objects.create(product_id=item["id"], url=stored.url, local_path=stored.local_path, srcset=None,
                                        alt_text=item["name"][:255], position=position, is_primary=position == 0,
                                        created_at=now, updated_at=now)
            position += 1
            saved += 1
        item["photos"] = position
    return saved, failed


TEMPLATE_CSV = (
    "Nome;Categoria;Preço PIX;Preço normal;Tamanhos;Estoque;Seção;Descrição;Código;Peso (g)\r\n"
    "Vestido midi canelado;Vestidos;189,90;209,90;P, M, G;3;Coleção;Malha canelada com fenda lateral;VST-001;350\r\n"
    "Blusa cropped alça fina;Blusas;79,90;;P:2, M:4, G:1;;Drop;;BLS-014;150\r\n"
)
