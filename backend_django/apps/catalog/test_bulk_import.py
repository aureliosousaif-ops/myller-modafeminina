"""Importação de várias peças por planilha (CSV/Excel) ou PDF com tabela."""
import io
import json
import zipfile
import zlib
import shutil
import tempfile

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import AdminUser
from apps.accounts.security import hash_password
from apps.catalog import bulk_import
from apps.catalog.models import Category, Product, ProductImage, ProductVariant, Size
from apps.inventory.models import Inventory, InventoryMovement

PWD = 'Senha12345678'
SAME = {'HTTP_SEC_FETCH_SITE': 'same-origin'}
CSV = (
    "Nome;Categoria;Preço PIX;Preço normal;Tamanhos;Estoque;Seção;Código;Peso (g)\n"
    "Vestido Midi;vestidos;R$ 189,90;209,90;P, M, G;3;Coleção;VST-1;350\n"
    "Blusa Alça;Blusas;79,9;;P:2, M:4;;Drop;;\n"
    "Saia Sem Preço;Vestidos;;;M;1;;;\n"
    "Vestido Lua;Vestidos;100;;M;1;;;\n"
)


def make_pdf(lines):
    """PDF mínimo com texto de verdade (uma linha por item), sem depender de biblioteca."""
    ops = ["BT /F1 10 Tf 40 800 Td 14 TL"] + [f"({l}) Tj T*" for l in lines] + ["ET"]
    stream = "\n".join(ops).encode("latin-1")
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
            b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream"]
    out, offsets = io.BytesIO(), []
    out.write(b"%PDF-1.4\n")
    for i, body in enumerate(objs, 1):
        offsets.append(out.tell())
        out.write(b"%d 0 obj\n" % i + body + b"\nendobj\n")
    xref = out.tell()
    out.write(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1))
    for off in offsets:
        out.write(b"%010d 00000 n \n" % off)
    out.write(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref))
    return out.getvalue()


FAKE_JPEG = b"\xff\xd8\xff\xe0" + b"foto-de-teste" * 40 + b"\xff\xd9"


def make_photo_pdf(pages):
    """PDF com páginas de texto e fotos. pages: [(linhas, [(jpeg|('rgb', w, h), x, y, w, h)])]."""
    objs = {1: b"<< /Type /Catalog /Pages 2 0 R >>", 3: b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"}
    kids, n = [], 4
    for lines, photos in pages:
        xobj, draw = [], []
        for k, (img, x, y, w, h) in enumerate(photos):
            if isinstance(img, bytes):
                head = b"<< /Type /XObject /Subtype /Image /Width 300 /Height 400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length %d >>" % len(img)
                body = img
            else:
                _kind, pw, ph = img
                body = zlib.compress(bytes([200, 30, 60]) * (pw * ph))
                head = b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length %d >>" % (pw, ph, len(body))
            objs[n] = head + b"\nstream\n" + body + b"\nendstream"
            xobj.append(b"/Im%d %d 0 R" % (k, n))
            draw.append(b"q %d 0 0 %d %d %d cm /Im%d Do Q" % (w, h, x, y, k))
            n += 1
        text = [b"BT /F1 12 Tf"]
        for txt, x, y in lines:
            text.append(b"1 0 0 1 %d %d Tm (%s) Tj" % (x, y, txt.encode("latin-1")))
        text.append(b"ET")
        stream = b"\n".join(draw + text)
        objs[n] = b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream"
        content = n
        n += 1
        objs[n] = (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents %d 0 R /Resources << /Font << /F1 3 0 R >> /XObject << %s >> >> >>"
                   % (content, b" ".join(xobj)))
        kids.append(n)
        n += 1
    objs[2] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (b" ".join(b"%d 0 R" % k for k in kids), len(kids))
    out, offsets = io.BytesIO(), {}
    out.write(b"%PDF-1.4\n")
    for i in sorted(objs):
        offsets[i] = out.tell()
        out.write(b"%d 0 obj\n" % i + objs[i] + b"\nendobj\n")
    xref = out.tell()
    out.write(b"xref\n0 %d\n0000000000 65535 f \n" % (n))
    for i in range(1, n):
        out.write(b"%010d 00000 n \n" % offsets.get(i, 0))
    out.write(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (n, xref))
    return out.getvalue()


def make_xlsx(rows):
    strings, sheet_rows = [], []
    for r, row in enumerate(rows, 1):
        cells = []
        for c, value in enumerate(row):
            ref = chr(65 + c) + str(r)
            if isinstance(value, (int, float)):
                cells.append(f'<c r="{ref}"><v>{value}</v></c>')
            else:
                strings.append(value)
                cells.append(f'<c r="{ref}" t="s"><v>{len(strings) - 1}</v></c>')
        sheet_rows.append(f'<row r="{r}">{"".join(cells)}</row>')
    ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("xl/sharedStrings.xml", f'<sst {ns}>' + "".join(f"<si><t>{s}</t></si>" for s in strings) + "</sst>")
        z.writestr("xl/worksheets/sheet1.xml", f'<worksheet {ns}><sheetData>{"".join(sheet_rows)}</sheetData></worksheet>')
    return buf.getvalue()


class ParsingTests(TestCase):
    def test_money_and_sizes(self):
        self.assertEqual(bulk_import.parse_money("R$ 1.299,90"), 129990)
        self.assertEqual(bulk_import.parse_money("79.9"), 7990)
        self.assertIsNone(bulk_import.parse_money(""))
        self.assertEqual(bulk_import.parse_sizes("G, P, M", "2"), [("P", 2), ("M", 2), ("G", 2)])
        self.assertEqual(bulk_import.parse_sizes("P:1 / XG:3", ""), [("P", 1), ("XG", 3)])
        self.assertEqual(bulk_import.parse_sizes("", "5"), [("Tamanho único", 5)])

    def test_reads_xlsx_and_pdf(self):
        rows, _ = bulk_import.read_file("a.xlsx", make_xlsx([["Produto", "Categoria", "Valor", "Qtd"], ["Top Fita", "Blusas", 59.9, 4]]))
        self.assertEqual((rows[0]["name"], rows[0]["pricePix"], rows[0]["stock"]), ("Top Fita", "59.9", "4"))
        pdf = make_pdf(["Lista de precos - fornecedor", "Nome | Categoria | Preco | Tamanhos | Estoque",
                        "Short Linho | Shorts | 99,90 | P, M | 2", "Cropped Tule | Blusas | 69,90 | U | 5"])
        rows, _ = bulk_import.read_file("lista.pdf", pdf)
        self.assertEqual([r["name"] for r in rows], ["Short Linho", "Cropped Tule"])
        self.assertEqual(rows[0]["pricePix"], "99,90")

    def test_unreadable_files(self):
        for name, data in (("a.pdf", b"%PDF-1.4 lixo"), ("a.doc", b"oi"), ("a.csv", b"x;y\n1;2\n"), ("a.xlsx", b"PK\x03\x04lixo")):
            with self.assertRaises(bulk_import.ImportFileError):
                bulk_import.read_file(name, data)


class ImportApiTests(TestCase):
    def setUp(self):
        now = timezone.now()
        for role in ('ADMIN', 'OPERATOR'):
            AdminUser.objects.create(name=role, email=f'{role.lower()}@myller.com', password_hash=hash_password(PWD), role=role, is_active=True, created_at=now, updated_at=now)
        cat = Category.objects.create(name='Vestidos', slug='vestidos', sort_order=0, is_active=True, created_at=now, updated_at=now)
        Size.objects.create(label='M', sort_order=1, created_at=now, updated_at=now)
        Product.objects.create(external_key='vestido-lua', name='Vestido Lua', slug='vestido-lua', category=cat, section='COLECAO', price_pix_cents=10000, is_active=True, created_at=now, updated_at=now)

    def client_for(self, role='ADMIN'):
        c = Client(HTTP_HOST='localhost')
        res = c.post('/api/v1/admin/auth/login', data=json.dumps({'email': f'{role.lower()}@myller.com', 'password': PWD}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 200)
        return c

    def preview(self, c, data=CSV.encode(), name='pecas.csv', create=False):
        return c.post('/api/v1/admin/products/import/preview', {'file': SimpleUploadedFile(name, data), 'createCategories': 'true' if create else ''}, **SAME)

    def test_preview_marks_errors_and_saves_nothing(self):
        res = self.preview(self.client_for())
        self.assertEqual(res.status_code, 200)
        data = res.json()['data']
        self.assertEqual((data['total'], data['valid'], data['invalid']), (4, 1, 3))
        first, blusa, sem_preco, repetida = data['rows']
        self.assertEqual((first['category'], first['pricePixCents'], first['priceNormalCents']), ('Vestidos', 18990, 20990))
        self.assertEqual(first['sizes'], [{'label': 'P', 'stock': 3}, {'label': 'M', 'stock': 3}, {'label': 'G', 'stock': 3}])
        self.assertIn('não existe', blusa['errors'][0])
        self.assertIn('Falta o preço.', sem_preco['errors'])
        self.assertIn('Já existe', repetida['errors'][0])
        self.assertEqual(Product.objects.count(), 1)

    def test_import_creates_inactive_products_with_stock(self):
        c = self.client_for()
        rows = self.preview(c, create=True).json()['data']['rows']
        rows[2]['pricePixCents'] = 4990  # corrigido na prévia
        res = c.post('/api/v1/admin/products/import', data=json.dumps({'rows': rows, 'createCategories': True}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 201, res.content)
        body = res.json()['data']
        self.assertEqual([p['name'] for p in body['created']], ['Vestido Midi', 'Blusa Alça', 'Saia Sem Preço'])
        self.assertEqual(body['skipped'][0]['name'], 'Vestido Lua')
        midi = Product.objects.get(name='Vestido Midi')
        self.assertFalse(midi.is_active)
        self.assertEqual((midi.external_key, midi.weight_grams, midi.section), ('VST-1', 350, 'COLECAO'))
        self.assertEqual(Product.objects.get(name='Blusa Alça').section, 'DROP')
        self.assertEqual([bulk_import.SECTION_ALIASES.get(bulk_import._plain(t), 'COLECAO') for t in ('Novidades', 'Nova coleção', 'Estoque', 'Drop', '')],
                         ['DROP', 'COLECAO', 'ESTOQUE', 'DROP', 'COLECAO'])
        self.assertTrue(Category.objects.filter(name='Blusas').exists())
        self.assertEqual(ProductVariant.objects.filter(product=midi).count(), 3)
        self.assertEqual(sum(Inventory.objects.filter(variant__product=midi).values_list('quantity_on_hand', flat=True)), 9)
        self.assertEqual(InventoryMovement.objects.filter(variant__product__name='Blusa Alça', type='IN').count(), 2)
        # O servidor valida de novo: reenviar as mesmas linhas não duplica nada.
        again = c.post('/api/v1/admin/products/import', data=json.dumps({'rows': rows, 'createCategories': True}), content_type='application/json', **SAME)
        self.assertEqual(again.status_code, 400)
        self.assertEqual(Product.objects.count(), 4)

    def test_server_rejects_tampered_rows(self):
        c = self.client_for()
        rows = self.preview(c).json()['data']['rows']
        rows[0]['pricePixCents'] = -5
        res = c.post('/api/v1/admin/products/import', data=json.dumps({'rows': [rows[0]]}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 400)
        self.assertEqual(Product.objects.count(), 1)

    def test_permissions_origin_and_template(self):
        op = self.client_for('OPERATOR')
        self.assertEqual(self.preview(op).status_code, 403)
        self.assertEqual(op.post('/api/v1/admin/products/import', data='{"rows":[{}]}', content_type='application/json', **SAME).status_code, 403)
        c = self.client_for()
        foreign = c.post('/api/v1/admin/products/import/preview', {'file': SimpleUploadedFile('a.csv', CSV.encode())}, HTTP_SEC_FETCH_SITE='cross-site', HTTP_ORIGIN='https://evil.example')
        self.assertEqual(foreign.status_code, 403)
        self.assertEqual(Client().post('/api/v1/admin/products/import/preview').status_code, 401)
        tpl = c.get('/api/v1/admin/products/import/template')
        self.assertEqual(tpl.status_code, 200)
        self.assertIn('attachment', tpl['Content-Disposition'])
        self.assertEqual(len(bulk_import.read_file('m.csv', tpl.content)[0]), 2)

    def test_bad_file_message(self):
        res = self.preview(self.client_for(), data=b'%PDF-1.4 quebrado', name='x.pdf')
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.json()['error']['code'], 'UNREADABLE_FILE')

    def test_dry_run_checks_corrections_without_saving(self):
        c = self.client_for()
        rows = self.preview(c).json()['data']['rows']
        rows[1]['category'] = 'Vestidos'
        res = c.post('/api/v1/admin/products/import', data=json.dumps({'rows': rows, 'dryRun': True}), content_type='application/json', **SAME)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()['data']['valid'], 2)
        self.assertEqual(Product.objects.count(), 1)


CATALOG = [
    ([("MYLLER - Colecao Verao", 60, 780)], []),  # capa sem preço: ignorada
    ([("Vestido Midi Canelado", 320, 700), ("De R$ 209,90 por R$ 189,90", 320, 680), ("Malha canelada com fenda lateral.", 320, 660),
      ("Forro inteiro.", 320, 645), ("Tamanhos: P, M, G", 320, 625), ("Estoque: 2", 320, 610), ("Categoria: Vestidos", 320, 595)],
     [(FAKE_JPEG, 40, 400, 260, 380), (("rgb", 150, 150), 40, 200, 120, 120)]),
    ([("Blusa Alca Fina", 320, 700), ("R$ 79,90 no PIX", 320, 680), ("ou 3x de R$ 29,96", 320, 665)],
     [(("rgb", 200, 260), 40, 400, 200, 260), (("rgb", 40, 40), 500, 800, 20, 20)]),  # ícone pequeno: ignorado
]


class PdfPhotoTests(TestCase):
    def test_catalog_pages_keep_text_and_photos(self):
        rows, images = bulk_import.read_file("catalogo.pdf", make_photo_pdf(CATALOG))
        self.assertEqual([r["name"] for r in rows], ["Vestido Midi Canelado", "Blusa Alca Fina"])
        vestido, blusa = rows
        self.assertEqual((vestido["pricePix"], vestido["priceNormal"]), ("189,90", "209,90"))
        self.assertEqual(vestido["description"], "Malha canelada com fenda lateral.\nForro inteiro.")
        self.assertEqual((vestido["sizes"], vestido["stock"], vestido["category"]), ("P, M, G", "2", "Vestidos"))
        self.assertEqual(len(vestido["images"]), 2)
        self.assertEqual(images[vestido["images"][0]]["contentType"], "image/jpeg")  # a maior vem primeiro
        self.assertEqual(images[vestido["images"][1]]["data"][:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(len(blusa["images"]), 1)
        self.assertEqual(blusa["pricePix"], "79,90")
        self.assertEqual(blusa["description"], "")

    def test_table_rows_get_the_photo_at_their_height(self):
        pdf = make_photo_pdf([([("Nome | Categoria | Preco | Tamanhos | Estoque", 150, 800),
                                ("Short Linho | Shorts | 99,90 | P, M | 2", 150, 700),
                                ("Cropped Tule | Blusas | 69,90 | U | 5", 150, 500)],
                               [(("rgb", 130, 130), 30, 450, 100, 100), (FAKE_JPEG, 30, 660, 100, 100)])])
        rows, images = bulk_import.read_file("tabela.pdf", pdf)
        self.assertEqual([r["name"] for r in rows], ["Short Linho", "Cropped Tule"])
        self.assertEqual(images[rows[0]["images"][0]]["contentType"], "image/jpeg")
        self.assertEqual(images[rows[1]["images"][0]]["contentType"], "image/png")

    def test_repeated_logo_is_not_a_photo(self):
        logo = (("rgb", 160, 160), 500, 780, 60, 60)
        pages = [([(f"Peca {i}", 300, 700), (f"R$ {i}9,90", 300, 680)], [logo]) for i in range(1, 4)]
        rows, images = bulk_import.read_file("c.pdf", make_photo_pdf(pages))
        self.assertEqual(len(rows), 3)
        self.assertEqual(sum(len(r["images"]) for r in rows), 0)

    def test_pdf_without_pieces(self):
        with self.assertRaises(bulk_import.ImportFileError):
            bulk_import.read_file("c.pdf", make_photo_pdf([([("Somente texto", 100, 700)], [])]))


class PdfPhotoImportApiTests(TestCase):
    def setUp(self):
        self.media = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.media, True)
        now = timezone.now()
        AdminUser.objects.create(name='Admin', email='admin@myller.com', password_hash=hash_password(PWD), role='ADMIN', is_active=True, created_at=now, updated_at=now)
        Category.objects.create(name='Vestidos', slug='vestidos', sort_order=0, is_active=True, created_at=now, updated_at=now)
        self.c = Client(HTTP_HOST='localhost')
        self.c.post('/api/v1/admin/auth/login', data=json.dumps({'email': 'admin@myller.com', 'password': PWD}), content_type='application/json', **SAME)

    def test_preview_shows_photos_and_import_saves_them(self):
        pdf = make_photo_pdf(CATALOG)
        with override_settings(PRODUCT_IMAGE_STORAGE_BACKEND='local', PRODUCT_IMAGE_LOCAL_DIR=self.media):
            res = self.c.post('/api/v1/admin/products/import/preview', {'file': SimpleUploadedFile('cat.pdf', pdf), 'defaultCategory': 'Blusas', 'createCategories': 'true'}, **SAME)
            self.assertEqual(res.status_code, 200, res.content)
            data = res.json()['data']
            self.assertEqual((data['valid'], data['photos']), (2, 3))
            self.assertTrue(data['rows'][0]['photos'][0]['src'].startswith('data:image/jpeg;base64,'))
            self.assertEqual(data['rows'][1]['category'], 'Blusas')  # sem categoria na página: a escolhida
            payload = json.dumps({'rows': data['rows'], 'createCategories': True})
            res = self.c.post('/api/v1/admin/products/import', {'file': SimpleUploadedFile('cat.pdf', pdf), 'payload': payload}, **SAME)
            self.assertEqual(res.status_code, 201, res.content)
            self.assertEqual(res.json()['data']['photosSaved'], 3)
        vestido = Product.objects.get(name='Vestido Midi Canelado')
        self.assertEqual(vestido.description, 'Malha canelada com fenda lateral.\nForro inteiro.')
        self.assertEqual((vestido.price_pix_cents, vestido.price_normal_cents), (18990, 20990))
        imgs = list(ProductImage.objects.filter(product=vestido).order_by('position'))
        self.assertEqual([i.is_primary for i in imgs], [True, False])
        self.assertTrue(imgs[0].url.endswith('.jpg'))
        self.assertEqual(ProductImage.objects.filter(product__name='Blusa Alca Fina').count(), 1)

    def test_storage_failure_keeps_products(self):
        pdf = make_photo_pdf(CATALOG)
        rows = self.c.post('/api/v1/admin/products/import/preview', {'file': SimpleUploadedFile('cat.pdf', pdf), 'defaultCategory': 'Vestidos'}, **SAME).json()['data']['rows']
        from unittest import mock
        with mock.patch('apps.core.storage.LocalProductImageStorage.save', side_effect=OSError('disco cheio')), \
                override_settings(PRODUCT_IMAGE_STORAGE_BACKEND='local', PRODUCT_IMAGE_LOCAL_DIR=self.media):
            res = self.c.post('/api/v1/admin/products/import', {'file': SimpleUploadedFile('cat.pdf', pdf), 'payload': json.dumps({'rows': rows})}, **SAME)
        self.assertEqual(res.status_code, 201)
        self.assertEqual(sorted(res.json()['data']['photosFailed']), ['Blusa Alca Fina', 'Vestido Midi Canelado'])
        self.assertEqual(Product.objects.count(), 2)
        self.assertFalse(ProductImage.objects.exists())


class LabeledCatalogTests(TestCase):
    """Catálogo com rótulos (CATEGORIA:, PREÇO DE VENDA:...) e fotos em ASCII85."""

    def test_labeled_pages(self):
        import base64
        from apps.catalog import pdf_catalog
        lines = [
            "MYLLER - CATÁLOGO PARA CADASTRO", "Produto 17 de 24 - Registro individual",
            "17. Vestido Mily rosa floral", "CATEGORIA: Vestidos", "PREÇO DE VENDA: R$ 99,90",
            "CARACTERÍSTICAS: Estampa floral rosa. Preço anterior: R$ 120,00; preço promocional",
            "informado: R$ 99,90.", "TAMANHO: Não informado na conversa",
            "ESTOQUE/QUANTIDADE: Não informado na conversa.", "IDENTIFICADOR: MYLLER-017 - IMAGEM: x.jpg",
        ]
        item = pdf_catalog.labeled_row(lines)
        self.assertEqual(item["name"], "Vestido Mily rosa floral")
        self.assertEqual((item["pricePix"], item["priceNormal"]), ("99,90", "120,00"))
        self.assertEqual(item["category"], "Vestidos")
        self.assertEqual(item["code"], "MYLLER-017")
        self.assertNotIn("sizes", item)
        self.assertEqual(item["description"], "Estampa floral rosa. Preço anterior: R$ 120,00; preço promocional informado: R$ 99,90.")
        self.assertEqual(pdf_catalog._a85(base64.a85encode(b"abc") + b"~>"), b"abc")

    def test_repeated_header_dropped_but_labels_kept(self):
        from apps.catalog import pdf_catalog
        pages = [["Cabeçalho da loja", f"Produto {i} de 4", f"{i}. Vestido {i}", "CATEGORIA: Vestidos", "PREÇO: R$ 10,00"] for i in range(4)]
        out = pdf_catalog.drop_repeated_lines(pages)
        self.assertEqual(out[0], ["0. Vestido 0", "CATEGORIA: Vestidos", "PREÇO: R$ 10,00"])
