import { del, head } from '@vercel/blob';
import { handleUpload } from '@vercel/blob/client';
import { Router } from 'express';
import { z } from 'zod';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { requireAdminRoles } from '../middlewares/require-admin-role.js';
import { isTrustedOrigin } from '../shared/security/session.js';

export const adminGalleryRouter = Router();
adminGalleryRouter.use(requireAdmin, requireAdminRoles('OWNER', 'ADMIN'));

const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];
const videoTypes = ['video/mp4', 'video/webm'];
const mediaSchema = z.object({
  url: z.string().url().max(2048),
  mediaType: z.enum(['image', 'video']),
  contentType: z.string().max(80),
  altText: z.string().trim().max(240).optional().nullable(),
  caption: z.string().trim().max(500).optional().nullable(),
  productId: z.string().uuid().optional().nullable(),
  collectionId: z.string().uuid().optional().nullable(),
  isPublished: z.boolean().optional(),
  position: z.number().int().min(0).max(100000).optional(),
});

function trusted(req: any, res: any) {
  if (isTrustedOrigin(req)) return true;
  res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin.' } });
  return false;
}

function validBlobUrl(raw: string) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.hostname.endsWith('.blob.vercel-storage.com');
  } catch {
    return false;
  }
}

adminGalleryRouter.get('/gallery', async (_req, res, next) => {
  try {
    const items = await getPrisma().galleryMedia.findMany({
      orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
      include: {
        product: { select: { id: true, name: true, slug: true, externalKey: true, isActive: true } },
        collection: { select: { id: true, name: true, slug: true } },
      },
    });
    res.json({ success: true, data: { items, uploadsEnabled: Boolean(process.env.BLOB_READ_WRITE_TOKEN) } });
  } catch (err) { next(err); }
});

adminGalleryRouter.post('/gallery/upload-token', async (req, res) => {
  if (!trusted(req, res)) return;
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return void res.status(503).json({ success: false, error: { code: 'STORAGE_UNAVAILABLE', message: 'Uploads indisponíveis: Vercel Blob não está configurado.' } });
  }
  try {
    const result = await handleUpload({
      request: req,
      body: req.body,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        let payload: { mediaType?: string; contentType?: string } = {};
        try { payload = clientPayload ? JSON.parse(clientPayload) : {}; } catch { throw new Error('Invalid upload metadata.'); }
        const allowed = payload.mediaType === 'video' ? videoTypes : imageTypes;
        if (!payload.contentType || !allowed.includes(payload.contentType)) throw new Error('Unsupported media type.');
        if (!pathname.startsWith('gallery/') || pathname.includes('..')) throw new Error('Invalid upload path.');
        const extension = pathname.split('.').pop()?.toLowerCase() || '';
        const validExtension = payload.mediaType === 'video'
          ? ['mp4', 'webm'].includes(extension)
          : ['jpg', 'jpeg', 'png', 'webp', 'avif'].includes(extension);
        if (!validExtension) throw new Error('File extension does not match media type.');
        return {
          allowedContentTypes: [payload.contentType],
          maximumSizeInBytes: payload.mediaType === 'video' ? 50 * 1024 * 1024 : 20 * 1024 * 1024,
          addRandomSuffix: true,
          tokenPayload: JSON.stringify({ requestedByAdminId: req.admin!.id }),
        };
      },
    });
    res.json(result);
  } catch {
    res.status(400).json({ success: false, error: { code: 'UPLOAD_REJECTED', message: 'Upload rejeitado; confira o formato e o tamanho do arquivo.' } });
  }
});

adminGalleryRouter.post('/gallery', async (req, res, next) => {
  try {
    if (!trusted(req, res)) return;
    const parsed = mediaSchema.safeParse(req.body);
    if (!parsed.success || !validBlobUrl(parsed.data?.url ?? '')) {
      return void res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Mídia inválida ou fora do storage autorizado.' } });
    }
    const value = parsed.data;
    const allowed = value.mediaType === 'video' ? videoTypes : imageTypes;
    if (!allowed.includes(value.contentType)) {
      return void res.status(400).json({ success: false, error: { code: 'INVALID_MEDIA_TYPE', message: 'Formato de mídia não permitido.' } });
    }
    const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
    if (!blobToken) {
      return void res.status(503).json({ success: false, error: { code: 'STORAGE_UNAVAILABLE', message: 'Validação do storage indisponível.' } });
    }
    let blobMetadata;
    try {
      blobMetadata = await head(value.url, { token: blobToken });
    } catch {
      return void res.status(400).json({ success: false, error: { code: 'INVALID_BLOB', message: 'Arquivo não encontrado no storage autorizado.' } });
    }
    const maxSize = value.mediaType === 'video' ? 50 * 1024 * 1024 : 20 * 1024 * 1024;
    if (!blobMetadata.pathname.startsWith('gallery/') ||
        blobMetadata.contentType !== value.contentType ||
        blobMetadata.size <= 0 || blobMetadata.size > maxSize) {
      return void res.status(400).json({ success: false, error: { code: 'INVALID_BLOB', message: 'Arquivo no storage não corresponde ao tipo ou limite permitido.' } });
    }
    const media = await getPrisma().galleryMedia.create({
      data: {
        url: value.url,
        mediaType: value.mediaType,
        contentType: value.contentType,
        altText: value.altText ?? null,
        caption: value.caption ?? null,
        productId: value.productId ?? null,
        collectionId: value.collectionId ?? null,
        isPublished: value.isPublished ?? false,
        position: value.position ?? 0,
      },
    });
    res.status(201).json({ success: true, data: { media } });
  } catch (err: any) {
    if (err?.code === 'P2003') return void res.status(400).json({ success: false, error: { code: 'INVALID_REFERENCE', message: 'Produto ou coleção inválido.' } });
    next(err);
  }
});

adminGalleryRouter.patch('/gallery/:id', async (req, res, next) => {
  try {
    if (!trusted(req, res)) return;
    const parsed = mediaSchema.partial().safeParse(req.body);
    if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
      return void res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'Alterações inválidas.' } });
    }
    if (parsed.data.url && !validBlobUrl(parsed.data.url)) {
      return void res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'URL fora do storage autorizado.' } });
    }
    const current = await getPrisma().galleryMedia.findUnique({
      where: { id: String(req.params.id) },
      select: { id: true, mediaType: true, contentType: true },
    });
    if (!current) return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Mídia não encontrada.' } });
    const mediaType = parsed.data.mediaType ?? current.mediaType;
    const contentType = parsed.data.contentType ?? current.contentType;
    if (!(mediaType === 'video' ? videoTypes : imageTypes).includes(contentType)) {
      return void res.status(400).json({ success: false, error: { code: 'INVALID_MEDIA_TYPE', message: 'Formato de mídia não permitido.' } });
    }
    const media = await getPrisma().galleryMedia.update({ where: { id: String(req.params.id) }, data: parsed.data as any });
    res.json({ success: true, data: { media } });
  } catch (err: any) {
    if (err?.code === 'P2025') return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Mídia não encontrada.' } });
    if (err?.code === 'P2003') return void res.status(400).json({ success: false, error: { code: 'INVALID_REFERENCE', message: 'Produto ou coleção inválido.' } });
    next(err);
  }
});

adminGalleryRouter.delete('/gallery/:id', async (req, res, next) => {
  try {
    if (!trusted(req, res)) return;
    const prisma = getPrisma();
    const id = String(req.params.id);
    const media = await prisma.galleryMedia.findUnique({ where: { id }, select: { id: true, url: true } });
    if (!media) return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Mídia não encontrada.' } });
    const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
    if (!blobToken) return void res.status(503).json({ success: false, error: { code: 'STORAGE_UNAVAILABLE', message: 'Exclusão do arquivo indisponível sem storage configurado.' } });
    if (validBlobUrl(media.url)) await del(media.url, { token: blobToken });
    await prisma.galleryMedia.delete({ where: { id } });
    res.json({ success: true, data: { deleted: true } });
  } catch (err) { next(err); }
});
