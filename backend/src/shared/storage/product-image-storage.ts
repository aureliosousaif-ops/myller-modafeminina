import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export type StoredImage = {
  url: string;
  storageKey: string;
  provider: 'local' | 'vercel-blob';
};

const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

export const PRODUCT_IMAGE_MAX_BYTES = 5 * 1024 * 1024; // 5MB
export const PRODUCT_IMAGE_MAX_COUNT = 8;

export function isAllowedImageMime(mime: string): mime is keyof typeof ALLOWED_MIME_TO_EXT {
  return Object.prototype.hasOwnProperty.call(ALLOWED_MIME_TO_EXT, mime);
}

export function getImageExtension(mime: string): string | null {
  return ALLOWED_MIME_TO_EXT[mime] ?? null;
}

export function getLocalUploadDir(): string {
  const configured = process.env.PRODUCT_IMAGE_LOCAL_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.resolve(process.cwd(), 'uploads', 'product-images');
}

export function getPublicImageBaseUrl(): string {
  const configured = process.env.PRODUCT_IMAGE_PUBLIC_BASE_URL?.trim();
  if (configured) return configured.replace(/\/$/, '');
  return '/uploads/product-images';
}

function getBlobToken(): string | null {
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  return token ? token : null;
}

export function getImageStorageProvider(): 'local' | 'vercel-blob' {
  return getBlobToken() ? 'vercel-blob' : 'local';
}

async function saveToVercelBlob(params: { productId: string; mime: string; buffer: Buffer }): Promise<StoredImage> {
  const token = getBlobToken();
  if (!token) throw new Error('BLOB_TOKEN_MISSING');
  const ext = getImageExtension(params.mime);
  if (!ext) throw new Error('UNSUPPORTED_IMAGE_TYPE');
  const safeProductId = params.productId.replace(/[^a-zA-Z0-9-]/g, '');
  const key = `products/${safeProductId}/${Date.now()}-${randomUUID()}${ext}`;
  // Dynamic import to keep local/dev working even if package resolution differs.
  const { put } = await import('@vercel/blob');
  const blob = await put(key, params.buffer, {
    access: 'public',
    contentType: params.mime,
    token,
    addRandomSuffix: false,
  });
  return { url: blob.url, storageKey: key, provider: 'vercel-blob' };
}

async function deleteFromVercelBlob(urlOrKey: string): Promise<void> {
  const token = getBlobToken();
  if (!token) return;
  const { del } = await import('@vercel/blob');
  await del(urlOrKey, { token });
}

export async function saveProductImageLocally(params: {
  productId: string;
  mime: string;
  buffer: Buffer;
}): Promise<StoredImage> {
  const ext = getImageExtension(params.mime);
  if (!ext) {
    throw new Error('UNSUPPORTED_IMAGE_TYPE');
  }
  if (params.buffer.byteLength === 0) {
    throw new Error('EMPTY_FILE');
  }
  if (params.buffer.byteLength > PRODUCT_IMAGE_MAX_BYTES) {
    throw new Error('FILE_TOO_LARGE');
  }

  const dir = getLocalUploadDir();
  await fs.mkdir(dir, { recursive: true });

  const safeProductId = params.productId.replace(/[^a-zA-Z0-9-]/g, '');
  const fileName = `${safeProductId}-${Date.now()}-${randomUUID()}${ext}`;
  const filePath = path.join(dir, fileName);

  await fs.writeFile(filePath, params.buffer);

  return {
    storageKey: fileName,
    url: `${getPublicImageBaseUrl()}/${fileName}`,
    provider: 'local',
  };
}

export async function saveProductImage(params: { productId: string; mime: string; buffer: Buffer }): Promise<StoredImage> {
  if (params.buffer.byteLength === 0) throw new Error('EMPTY_FILE');
  if (params.buffer.byteLength > PRODUCT_IMAGE_MAX_BYTES) throw new Error('FILE_TOO_LARGE');
  if (!isAllowedImageMime(params.mime)) throw new Error('UNSUPPORTED_IMAGE_TYPE');
  if (getImageStorageProvider() === 'vercel-blob') {
    return saveToVercelBlob(params);
  }
  return saveProductImageLocally(params);
}

export async function deleteProductImageLocally(storageKeyOrUrl: string): Promise<void> {
  const key = storageKeyOrUrl.includes('/') ? (storageKeyOrUrl.split('/').pop() ?? '') : storageKeyOrUrl;
  if (!key || key.includes('..') || key.includes('\\') || key.includes('/')) return;
  const dir = getLocalUploadDir();
  const filePath = path.join(dir, key);
  try {
    await fs.unlink(filePath);
  } catch {
    // best-effort cleanup
  }
}

export async function deleteStoredProductImage(storageKeyOrUrl: string): Promise<void> {
  if (!storageKeyOrUrl) return;
  // Vercel Blob public URLs are https://...; local are /uploads/... or file names.
  if (/^https?:\/\//i.test(storageKeyOrUrl) && getImageStorageProvider() === 'vercel-blob') {
    await deleteFromVercelBlob(storageKeyOrUrl);
    return;
  }
  await deleteProductImageLocally(storageKeyOrUrl);
}
