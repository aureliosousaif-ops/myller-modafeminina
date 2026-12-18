import os
import uuid
from dataclasses import dataclass
from typing import Optional

from django.conf import settings


@dataclass
class StoredFile:
    url: str
    storage_key: str
    local_path: str | None = None


def _ext_for(content_type: str, filename: str) -> str:
    ext = os.path.splitext(filename or '')[1].lower()
    if ext:
        return ext
    return { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }.get(content_type, '.bin')


def get_product_image_storage():
    backend = (getattr(settings, 'PRODUCT_IMAGE_STORAGE_BACKEND', 'local') or 'local').lower()
    if backend == 's3':
        return S3ProductImageStorage()
    if backend == 'cube_blob':
        return CubeBlobProductImageStorage()
    return LocalProductImageStorage()


class LocalProductImageStorage:
    """Local disk storage for development or persistent mounted volume."""

    def save(self, *, content: bytes, content_type: str, filename: str, stable_name: str | None = None) -> StoredFile:
        ext = _ext_for(content_type, filename)
        name = f"{stable_name or uuid.uuid4().hex}{ext}"
        out_dir = getattr(settings, 'PRODUCT_IMAGE_LOCAL_DIR', None) or os.path.join(settings.BASE_DIR, 'uploads', 'product-images')
        os.makedirs(out_dir, exist_ok=True)
        path = os.path.join(out_dir, name)
        with open(path, 'wb') as dest:
            dest.write(content)
        base = (getattr(settings, 'PRODUCT_IMAGE_PUBLIC_BASE_URL', '/uploads/product-images') or '/uploads/product-images').rstrip('/')
        return StoredFile(url=f"{base}/{name}", storage_key=name, local_path=path)

    def delete(self, *, storage_key: str | None = None, local_path: str | None = None, url: str | None = None) -> None:
        # Best-effort local delete. Caller should remove DB record only after success policy it chooses.
        path = local_path
        if not path and storage_key:
            out_dir = getattr(settings, 'PRODUCT_IMAGE_LOCAL_DIR', None) or os.path.join(settings.BASE_DIR, 'uploads', 'product-images')
            path = os.path.join(out_dir, storage_key)
        if not path and url:
            name = os.path.basename(str(url).split('?')[0])
            out_dir = getattr(settings, 'PRODUCT_IMAGE_LOCAL_DIR', None) or os.path.join(settings.BASE_DIR, 'uploads', 'product-images')
            path = os.path.join(out_dir, name)
        if path and os.path.exists(path):
            os.remove(path)


class S3ProductImageStorage:
    """Optional S3-compatible backend (requires boto3 installed and env config; no remote calls in tests)."""

    def __init__(self):
        self.bucket = getattr(settings, 'PRODUCT_IMAGE_S3_BUCKET', '')
        self.region = getattr(settings, 'PRODUCT_IMAGE_S3_REGION', '')
        self.endpoint_url = getattr(settings, 'PRODUCT_IMAGE_S3_ENDPOINT_URL', '')
        self.access_key = getattr(settings, 'PRODUCT_IMAGE_S3_ACCESS_KEY_ID', '')
        self.secret_key = getattr(settings, 'PRODUCT_IMAGE_S3_SECRET_ACCESS_KEY', '')
        self.public_base = (getattr(settings, 'PRODUCT_IMAGE_S3_PUBLIC_BASE_URL', '') or '').rstrip('/')
        self.prefix = (getattr(settings, 'PRODUCT_IMAGE_S3_PREFIX', 'product-images') or 'product-images').strip('/')

    def _client(self):
        try:
            import boto3  # type: ignore
        except Exception as e:
            raise RuntimeError('S3 storage backend requires boto3 to be installed in the target environment.') from e
        params = {}
        if self.endpoint_url:
            params['endpoint_url'] = self.endpoint_url
        if self.region:
            params['region_name'] = self.region
        if self.access_key and self.secret_key:
            params['aws_access_key_id'] = self.access_key
            params['aws_secret_access_key'] = self.secret_key
        return boto3.client('s3', **params)

    def save(self, *, content: bytes, content_type: str, filename: str, stable_name: str | None = None) -> StoredFile:
        if not self.bucket:
            raise RuntimeError('PRODUCT_IMAGE_S3_BUCKET must be configured for S3 storage backend.')
        ext = _ext_for(content_type, filename)
        name = f"{stable_name or uuid.uuid4().hex}{ext}"
        key = f"{self.prefix}/{name}" if self.prefix else name
        self._client().put_object(Bucket=self.bucket, Key=key, Body=content, ContentType=content_type)
        if self.public_base:
            url = f"{self.public_base}/{key}"
        else:
            url = key
        return StoredFile(url=url, storage_key=key, local_path=None)

    def delete(self, *, storage_key: str | None = None, local_path: str | None = None, url: str | None = None) -> None:
        key = storage_key
        if not key and url:
            key = str(url).split('?')[0]
            if self.public_base and key.startswith(self.public_base + '/'):
                key = key[len(self.public_base)+1:]
        if not key or not self.bucket:
            return
        self._client().delete_object(Bucket=self.bucket, Key=key)


class CubeBlobError(RuntimeError):
    """Falha no Blob da Cube. A mensagem nunca contém a chave nem cabeçalhos.

    `code` e `required_scope` vêm do corpo de erro documentado pela Cube
    (ex.: 403 insufficient_scope com requiredScope "blob:write").
    """

    def __init__(self, message, *, status=None, code='', required_scope='', retry_after=None):
        super().__init__(message)
        self.status = status
        self.code = code or ''
        self.required_scope = required_scope or ''
        self.retry_after = retry_after


TRANSIENT_STATUS = {429, 502, 503, 504}


def _sleep(seconds):
    import time

    time.sleep(seconds)


class CubeBlobProductImageStorage:
    """Blob da Cube Hosting (API HTTP própria, não S3).

    Envio em 3 passos (docs.cubehosting.com.br/hosting/blob):
    POST /blob/objects -> PUT do arquivo no link assinado (sem a chave) -> POST /blob/objects/{id}/complete.
    As fotos são públicas: o link https://cdn.cubehost.dev/<id>/<nome> não vence.
    """

    CDN_PREFIX = 'https://cdn.cubehost.dev/'

    def __init__(self):
        self.api_base = (getattr(settings, 'CUBE_BLOB_API_BASE_URL', '') or 'https://app.cubehosting.com.br/api').rstrip('/')
        self.api_key = getattr(settings, 'CUBE_BLOB_API_KEY', '') or ''
        self.prefix = (getattr(settings, 'CUBE_BLOB_PREFIX', 'myller/product-images') or 'myller/product-images').strip('/')
        self.timeout = float(getattr(settings, 'CUBE_BLOB_TIMEOUT_SECONDS', 20) or 20)

    # -- HTTP -------------------------------------------------------------
    def _request(self, method: str, url: str, *, body: bytes | None = None, headers: dict | None = None, auth: bool = True,
                 retry_network: bool = True):
        """Uma nova tentativa em falha passageira (429/5xx documentados ou queda de rede).

        `retry_network=False` para a criação do arquivo: sem resposta não dá para saber se ele foi criado.
        """
        try:
            return self._request_once(method, url, body=body, headers=headers, auth=auth)
        except CubeBlobError as e:
            transient = e.status in TRANSIENT_STATUS or (e.status is None and e.code == 'network' and retry_network)
            if not transient:
                raise
            _sleep(min(float(e.retry_after or 1), 3.0))
        return self._request_once(method, url, body=body, headers=headers, auth=auth)

    def _request_once(self, method, url, *, body=None, headers=None, auth=True):
        import json
        import urllib.error
        import urllib.request

        hdrs = dict(headers or {})
        if auth:
            if not self.api_key:
                raise CubeBlobError('Chave do Blob não configurada (MYLLER_BLOB_API_KEY).', code='missing_key')
            hdrs['Authorization'] = f'Bearer {self.api_key}'
        req = urllib.request.Request(url, data=body, method=method, headers=hdrs)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                status, raw = resp.status, resp.read()
        except urllib.error.HTTPError as e:
            code, scope, retry_after = '', '', None
            try:
                payload = json.loads(e.read() or b'{}')
                code = str(payload.get('code') or (payload.get('error') or {}).get('code') or '')[:60]
                scope = str(payload.get('requiredScope') or '')[:40]
            except Exception:
                pass
            try:
                retry_after = float((e.headers or {}).get('Retry-After') or 0) or None
            except (TypeError, ValueError):
                retry_after = None
            detail = f' (permissão necessária: {scope})' if scope else ''
            raise CubeBlobError(f'Blob respondeu HTTP {e.code} {code}'.strip() + detail, status=e.code, code=code,
                                required_scope=scope, retry_after=retry_after) from None
        except Exception as e:
            raise CubeBlobError(f'Falha de comunicação com o Blob ({type(e).__name__}).', code='network') from None
        if not raw:
            return status, {}
        try:
            return status, json.loads(raw)
        except ValueError:
            return status, {}

    def _api(self, method: str, path: str, payload: dict | None = None, *, retry_network: bool = True):
        import json
        body = json.dumps(payload).encode() if payload is not None else None
        headers = {'Content-Type': 'application/json', 'Accept': 'application/json'} if body is not None else {'Accept': 'application/json'}
        return self._request(method, f'{self.api_base}{path}', body=body, headers=headers, retry_network=retry_network)

    # -- API pública da classe -----------------------------------------
    def save(self, *, content: bytes, content_type: str, filename: str, stable_name: str | None = None) -> StoredFile:
        ext = _ext_for(content_type, filename)
        name = f"{stable_name or uuid.uuid4().hex}{ext}"
        path = f"{self.prefix}/{name}" if self.prefix else name
        try:
            _s, created = self._api('POST', '/blob/objects', {
                'path': path,
                'sizeBytes': len(content),
                'contentType': content_type,
                'visibility': 'public',
                'shouldOverwrite': False,
            }, retry_network=False)
        except CubeBlobError as e:
            # Mesmo conteúdo já enviado antes (ex.: envio que caiu depois de concluir): reaproveita o arquivo pronto.
            if e.code == 'object_exists' and stable_name:
                found = self._find_object(f'{self.CDN_PREFIX}x/{name}')
                if found and str(found.get('publicUrl') or '').startswith(self.CDN_PREFIX):
                    return StoredFile(url=str(found['publicUrl']), storage_key=str(found.get('id') or ''), local_path=None)
            raise
        obj = created.get('object') or {}
        upload = created.get('upload') or {}
        object_id = str(obj.get('id') or '')
        if not object_id or upload.get('type', 'single') != 'single' or not str(upload.get('url') or '').startswith('https://'):
            raise CubeBlobError('Resposta inesperada do Blob ao criar o arquivo.')
        try:
            put_headers = {str(k): str(v) for k, v in (upload.get('headers') or {}).items()}
            put_headers.setdefault('content-type', content_type)
            self._request(str(upload.get('method') or 'PUT').upper(), str(upload['url']), body=content, headers=put_headers, auth=False)
            _s, done = self._api('POST', f'/blob/objects/{object_id}/complete')
            public_url = str((done.get('object') or {}).get('publicUrl') or '')
            if not public_url.startswith(self.CDN_PREFIX):
                raise CubeBlobError('Blob não devolveu um link público válido.')
        except Exception:
            # Não deixa arquivo pendente ocupando cota.
            try:
                self._api('DELETE', f'/blob/objects/{object_id}')
            except Exception:
                pass
            raise
        return StoredFile(url=public_url, storage_key=object_id, local_path=None)

    def _find_object_id_by_url(self, url: str | None) -> str | None:
        """O link do CDN não traz o id do arquivo: procura pelo nome (único, gerado no envio)."""
        found = self._find_object(url)
        return str(found.get('id') or '') or None if found else None

    def _find_object(self, url: str | None) -> dict | None:
        if not url or not str(url).startswith(self.CDN_PREFIX):
            return None
        from urllib.parse import urlencode
        name = str(url).split('?')[0].rstrip('/').rsplit('/', 1)[-1]
        if not name:
            return None
        query = {'search': name, 'limit': 20}
        if self.prefix:
            query['prefix'] = f'{self.prefix}/'
        _s, listing = self._api('GET', f'/blob/objects?{urlencode(query)}')
        for obj in listing.get('objects') or []:
            path = str(obj.get('path') or '')
            if obj.get('publicUrl') == url or path == name or path.endswith('/' + name):
                return obj
        return None

    def delete(self, *, storage_key: str | None = None, local_path: str | None = None, url: str | None = None) -> None:
        if url and str(url).startswith(self.CDN_PREFIX):
            object_id = storage_key if storage_key and not local_path else self._find_object_id_by_url(url)
            if object_id:
                self._api('DELETE', f'/blob/objects/{object_id}')
            return
        # Foto antiga gravada no disco (antes do Blob): apaga do jeito antigo.
        if local_path or (url and not str(url).startswith('http')):
            LocalProductImageStorage().delete(storage_key=None, local_path=local_path, url=url)
