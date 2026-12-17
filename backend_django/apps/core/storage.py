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
    return LocalProductImageStorage()


class LocalProductImageStorage:
    """Local disk storage for development or persistent mounted volume."""

    def save(self, *, content: bytes, content_type: str, filename: str) -> StoredFile:
        ext = _ext_for(content_type, filename)
        name = f"{uuid.uuid4().hex}{ext}"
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

    def save(self, *, content: bytes, content_type: str, filename: str) -> StoredFile:
        if not self.bucket:
            raise RuntimeError('PRODUCT_IMAGE_S3_BUCKET must be configured for S3 storage backend.')
        ext = _ext_for(content_type, filename)
        key = f"{self.prefix}/{uuid.uuid4().hex}{ext}" if self.prefix else f"{uuid.uuid4().hex}{ext}"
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
