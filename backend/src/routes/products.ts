import express, { Router, type Request, type Response } from 'express';
import { getPrisma } from '../database/prisma.js';
import { requireAdmin } from '../middlewares/require-admin.js';
import { requirePermission } from '../middlewares/require-permission.js';
import { requireTrustedOrigin } from '../middlewares/require-trusted-origin.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  deleteStoredProductImage,
  getImageExtension,
  isAllowedImageMime,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_MAX_COUNT,
  saveProductImage,
} from '../shared/storage/product-image-storage.js';

const productRouter = Router();

productRouter.use(requireAdmin);
productRouter.use(requireTrustedOrigin);

const PRODUCT_SECTIONS = ['DROP', 'COLECAO'] as const;
type ProductSection = (typeof PRODUCT_SECTIONS)[number];

type ProductImageInput = {
  url: string;
  altText?: string;
  isPrimary?: boolean;
  position?: number;
};

type ProductVariantInput = {
  sizeLabel: string;
  isActive?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asOptionalString(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asIntCents(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  return value;
}

function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  return undefined;
}

function parseSection(value: unknown): ProductSection | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  return (PRODUCT_SECTIONS as readonly string[]).includes(value) ? (value as ProductSection) : null;
}

function parseImages(value: unknown): ProductImageInput[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;
  const images: ProductImageInput[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const url = asTrimmedString(item.url);
    if (!url) return null;
    const altText = asOptionalString(item.altText);
    const isPrimary = asBoolean(item.isPrimary);
    const position = typeof item.position === 'number' && Number.isInteger(item.position) && item.position >= 0 ? item.position : undefined;
    const img: ProductImageInput = { url };
    if (typeof altText === 'string') img.altText = altText;
    if (isPrimary !== undefined) img.isPrimary = isPrimary;
    if (position !== undefined) img.position = position;
    images.push(img);
  }
  return images;
}

function parseVariants(value: unknown): ProductVariantInput[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;
  const variants: ProductVariantInput[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const sizeLabel = asTrimmedString(item.sizeLabel);
    if (!sizeLabel) return null;
    const isActive = asBoolean(item.isActive);
    const v: ProductVariantInput = { sizeLabel };
    if (isActive !== undefined) v.isActive = isActive;
    variants.push(v);
  }
  return variants;
}

function getParamId(req: Request): string {
  const id = req.params.id;
  return typeof id === 'string' ? id : '';
}

function isPrismaNotFound(err: unknown): boolean {
  return isRecord(err) && err.code === 'P2025';
}

function isPrismaUnique(err: unknown): boolean {
  return isRecord(err) && err.code === 'P2002';
}

function badRequest(res: Response, message: string, code = 'INVALID_INPUT') {
  return res.status(400).json({ success: false, error: { code, message } });
}

function notFound(res: Response) {
  return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Product not found.' } });
}

function serverError(res: Response) {
  return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' } });
}

const SORT_FIELDS = new Set(['name', 'createdAt', 'updatedAt', 'pricePixCents', 'isActive', 'section']);

async function resolveVariantCreates(
  prisma: ReturnType<typeof getPrisma>,
  variants: ProductVariantInput[],
): Promise<Prisma.ProductVariantCreateWithoutProductInput[]> {
  const creates: Prisma.ProductVariantCreateWithoutProductInput[] = [];
  for (const v of variants) {
    const label = v.sizeLabel.trim();
    const existing = await prisma.size.findUnique({ where: { label } });
    const size = existing ?? (await prisma.size.create({ data: { label } }));
    creates.push({
      isActive: v.isActive ?? true,
      size: { connect: { id: size.id } },
    });
  }
  return creates;
}

function mapProductListItem(p: {
  id: string;
  name: string;
  slug: string;
  externalKey: string;
  categoryId: string;
  section: ProductSection;
  description: string | null;
  pricePixCents: number;
  priceNormalCents: number | null;
  isActive: boolean;
  category: { id: string; name: string; slug: string } | null;
  images?: { url: string }[];
  _count: { orderItems: number; images: number; variants: number };
}) {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    externalKey: p.externalKey,
    categoryId: p.categoryId,
    category: p.category,
    section: p.section,
    description: p.description,
    pricePixCents: p.pricePixCents,
    priceNormalCents: p.priceNormalCents,
    isActive: p.isActive,
    imageCount: p._count.images,
    variantCount: p._count.variants,
    orderItemCount: p._count.orderItems,
    primaryImageUrl: p.images?.[0]?.url ?? null,
  };
}

productRouter.get('/', requirePermission('products:read'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const pageRaw = Number(req.query.page);
    const pageSizeRaw = Number(req.query.pageSize);
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
    const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? Math.min(50, Math.floor(pageSizeRaw)) : 10;
    const skip = (page - 1) * pageSize;
    const sortByRaw = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'updatedAt';
    const sortBy = SORT_FIELDS.has(sortByRaw) ? sortByRaw : 'updatedAt';
    const sortOrder: 'asc' | 'desc' = req.query.sortOrder === 'asc' ? 'asc' : 'desc';

    const where: Prisma.ProductWhereInput = {};
    if (typeof req.query.name === 'string' && req.query.name.trim()) {
      where.name = { contains: req.query.name.trim(), mode: 'insensitive' };
    }
    if (typeof req.query.categoryId === 'string' && req.query.categoryId.trim()) {
      where.categoryId = req.query.categoryId.trim();
    }
    if (typeof req.query.section === 'string' && (PRODUCT_SECTIONS as readonly string[]).includes(req.query.section)) {
      where.section = req.query.section as ProductSection;
    }
    if (typeof req.query.isActive === 'string') {
      if (req.query.isActive === 'true') where.isActive = true;
      if (req.query.isActive === 'false') where.isActive = false;
    }

    const orderBy: Prisma.ProductOrderByWithRelationInput = { [sortBy]: sortOrder } as Prisma.ProductOrderByWithRelationInput;

    const [total, items] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({
        where,
        skip,
        take: pageSize,
        orderBy,
        include: {
          category: { select: { id: true, name: true, slug: true } },
          images: { select: { url: true }, orderBy: [{ isPrimary: 'desc' }, { position: 'asc' }], take: 1 },
          _count: { select: { orderItems: true, images: true, variants: true } },
        },
      }),
    ]);

    return res.json({
      success: true,
      data: {
        items: items.map((p) => mapProductListItem(p as Parameters<typeof mapProductListItem>[0])),
        pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      },
    });
  } catch {
    return serverError(res);
  }
});

productRouter.post('/', requirePermission('products:create'), async (req: Request, res: Response) => {
  try {
    const body: unknown = req.body;
    if (!isRecord(body)) return badRequest(res, 'Invalid product data.');

    const name = asTrimmedString(body.name);
    const slug = asTrimmedString(body.slug);
    const categoryId = asTrimmedString(body.categoryId);
    const section = parseSection(body.section) ?? 'COLECAO';
    const description = asOptionalString(body.description);
    const pricePixCents = asIntCents(body.pricePixCents);
    const priceNormalCents = asIntCents(body.priceNormalCents);
    const isActive = asBoolean(body.isActive) ?? true;
    const externalKey = asTrimmedString(body.externalKey) ?? slug;
    const images = parseImages(body.images);
    const variants = parseVariants(body.variants);

    if (!name || !slug || !categoryId || pricePixCents === null || pricePixCents === undefined) {
      return badRequest(res, 'Invalid product data. name, slug, categoryId and pricePixCents are required.');
    }
    if (parseSection(body.section) === null) return badRequest(res, 'Invalid section.');
    if (body.priceNormalCents !== undefined && body.priceNormalCents !== null && asIntCents(body.priceNormalCents) === null) {
      return badRequest(res, 'Invalid priceNormalCents.');
    }
    if (images === null) return badRequest(res, 'Invalid images.');
    if (variants === null) return badRequest(res, 'Invalid variants.');
    if (!externalKey) return badRequest(res, 'Invalid externalKey.');

    const prisma = getPrisma();
    const category = await prisma.category.findUnique({ where: { id: categoryId }, select: { id: true } });
    if (!category) return badRequest(res, 'Category not found.', 'CATEGORY_NOT_FOUND');

    const slugExists = await prisma.product.findUnique({ where: { slug }, select: { id: true } });
    if (slugExists) return badRequest(res, 'Slug already exists.', 'SLUG_EXISTS');
    const extExists = await prisma.product.findUnique({ where: { externalKey }, select: { id: true } });
    if (extExists) return badRequest(res, 'externalKey already exists.', 'EXTERNAL_KEY_EXISTS');

    const variantCreates = variants && variants.length > 0 ? await resolveVariantCreates(prisma, variants) : [];

    const data: Prisma.ProductCreateInput = {
      name,
      slug,
      externalKey,
      section,
      pricePixCents,
      isActive,
      category: { connect: { id: categoryId } },
      ...(typeof description === 'string' ? { description } : {}),
      ...(typeof priceNormalCents === 'number' ? { priceNormalCents } : {}),
      ...(images && images.length > 0
        ? {
            images: {
              create: images.map((img, index) => ({
                url: img.url,
                position: img.position ?? index,
                isPrimary: img.isPrimary ?? index === 0,
                ...(typeof img.altText === 'string' ? { altText: img.altText } : {}),
              })),
            },
          }
        : {}),
      ...(variantCreates.length > 0 ? { variants: { create: variantCreates } } : {}),
    };

    const product = await prisma.product.create({
      data,
      include: {
        category: { select: { id: true, name: true, slug: true } },
        images: { orderBy: { position: 'asc' } },
        variants: { include: { size: true } },
      },
    });

    return res.status(201).json({ success: true, data: product });
  } catch (err) {
    if (isPrismaUnique(err)) return badRequest(res, 'Product uniqueness constraint violated.', 'CONFLICT');
    return serverError(res);
  }
});

productRouter.get('/:id', requirePermission('products:read'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const id = getParamId(req);
    if (!id) return badRequest(res, 'Invalid product id.');

    const product = await prisma.product.findUnique({
      where: { id },
      include: {
        category: { select: { id: true, name: true, slug: true } },
        images: { orderBy: { position: 'asc' } },
        variants: { include: { size: true, inventory: true } },
      },
    });

    if (!product) return notFound(res);
    return res.json({ success: true, data: product });
  } catch {
    return serverError(res);
  }
});

productRouter.patch('/:id', requirePermission('products:update'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const id = getParamId(req);
    if (!id) return badRequest(res, 'Invalid product id.');
    const body: unknown = req.body;
    if (!isRecord(body)) return badRequest(res, 'Invalid product data.');

    const name = asTrimmedString(body.name);
    const slug = asTrimmedString(body.slug);
    const categoryId = asTrimmedString(body.categoryId);
    const section = parseSection(body.section);
    const description = asOptionalString(body.description);
    const pricePixCents = asIntCents(body.pricePixCents);
    const priceNormalCents = asIntCents(body.priceNormalCents);
    const isActive = asBoolean(body.isActive);
    const images = parseImages(body.images);
    const variants = parseVariants(body.variants);

    if (body.name !== undefined && !name) return badRequest(res, 'Invalid name.');
    if (body.slug !== undefined && !slug) return badRequest(res, 'Invalid slug.');
    if (body.categoryId !== undefined && !categoryId) return badRequest(res, 'Invalid categoryId.');
    if (body.section !== undefined && section === null) return badRequest(res, 'Invalid section.');
    if (body.pricePixCents !== undefined && (pricePixCents === null || pricePixCents === undefined)) return badRequest(res, 'Invalid pricePixCents.');
    if (body.priceNormalCents !== undefined && body.priceNormalCents !== null && asIntCents(body.priceNormalCents) === null) return badRequest(res, 'Invalid priceNormalCents.');
    if (body.isActive !== undefined && isActive === undefined) return badRequest(res, 'Invalid isActive.');
    if (images === null) return badRequest(res, 'Invalid images.');
    if (variants === null) return badRequest(res, 'Invalid variants.');

    const existing = await prisma.product.findUnique({ where: { id }, select: { id: true } });
    if (!existing) return notFound(res);

    if (slug) {
      const slugExists = await prisma.product.findFirst({ where: { slug, NOT: { id } }, select: { id: true } });
      if (slugExists) return badRequest(res, 'Slug already exists.', 'SLUG_EXISTS');
    }
    if (categoryId) {
      const category = await prisma.category.findUnique({ where: { id: categoryId }, select: { id: true } });
      if (!category) return badRequest(res, 'Category not found.', 'CATEGORY_NOT_FOUND');
    }

    const data: Prisma.ProductUpdateInput = {};
    if (name) data.name = name;
    if (slug) data.slug = slug;
    if (categoryId) data.category = { connect: { id: categoryId } };
    if (section) data.section = section;
    if (body.description !== undefined) {
      if (typeof description === 'string') data.description = description;
      else data.description = null;
    }
    if (typeof pricePixCents === 'number') data.pricePixCents = pricePixCents;
    if (body.priceNormalCents !== undefined) {
      data.priceNormalCents = typeof priceNormalCents === 'number' ? priceNormalCents : null;
    }
    if (isActive !== undefined) data.isActive = isActive;

    if (images !== undefined) {
      data.images = {
        deleteMany: {},
        ...(images.length > 0
          ? {
              create: images.map((img, index) => ({
                url: img.url,
                position: img.position ?? index,
                isPrimary: img.isPrimary ?? index === 0,
                ...(typeof img.altText === 'string' ? { altText: img.altText } : {}),
              })),
            }
          : {}),
      };
    }

    if (variants !== undefined) {
      // Replace variants only when explicitly provided. Existing variant records may have historical
      // inventory/order references; deleting them can fail if referenced. We report a conflict.
      const variantCreates = variants.length > 0 ? await resolveVariantCreates(prisma, variants) : [];
      data.variants = {
        deleteMany: {},
        ...(variantCreates.length > 0 ? { create: variantCreates } : {}),
      };
    }

    const product = await prisma.product.update({
      where: { id },
      data,
      include: {
        category: { select: { id: true, name: true, slug: true } },
        images: { orderBy: { position: 'asc' } },
        variants: { include: { size: true } },
      },
    });

    return res.json({ success: true, data: product });
  } catch (err) {
    if (isPrismaNotFound(err)) return notFound(res);
    if (isPrismaUnique(err)) return badRequest(res, 'Product uniqueness constraint violated.', 'CONFLICT');
    // P2003/P2014 indicate relation constraints (e.g. deleting variants referenced by orders/inventory)
    if (isRecord(err) && (err.code === 'P2003' || err.code === 'P2014')) {
      return res.status(409).json({ success: false, error: { code: 'CONFLICT', message: 'Cannot modify variants because they are referenced by existing records.' } });
    }
    return serverError(res);
  }
});

productRouter.delete('/:id', requirePermission('products:delete'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const id = getParamId(req);
    if (!id) return badRequest(res, 'Invalid product id.');

    const product = await prisma.product.update({
      where: { id },
      data: { isActive: false },
      select: { id: true, name: true, slug: true, isActive: true },
    });

    return res.json({ success: true, data: product });
  } catch (err) {
    if (isPrismaNotFound(err)) return notFound(res);
    return serverError(res);
  }
});

productRouter.patch('/:id/toggle', requirePermission('products:toggle'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const id = getParamId(req);
    if (!id) return badRequest(res, 'Invalid product id.');

    const product = await prisma.$transaction(async (tx) => {
      const current = await tx.product.findUnique({ where: { id }, select: { id: true, name: true, isActive: true } });
      if (!current) return null;
      return tx.product.update({
        where: { id },
        data: { isActive: !current.isActive },
        select: { id: true, name: true, isActive: true },
      });
    });

    if (!product) return notFound(res);
    return res.json({ success: true, data: product });
  } catch {
    return serverError(res);
  }
});

// Upload real de imagem (binário). Aceita image/jpeg, image/png, image/webp.
// Armazenamento local em disco (configurável por env). Para Vercel serverless, usar storage externo persistente.
productRouter.post(
  '/:id/images/upload',
  requirePermission('products:update'),
  express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: PRODUCT_IMAGE_MAX_BYTES }),
  async (req: Request, res: Response) => {
    try {
      const prisma = getPrisma();
      const id = getParamId(req);
      if (!id) return badRequest(res, 'Invalid product id.');

      const product = await prisma.product.findUnique({
        where: { id },
        select: { id: true, _count: { select: { images: true } } },
      });
      if (!product) return notFound(res);
      if (product._count.images >= PRODUCT_IMAGE_MAX_COUNT) {
        return res.status(409).json({ success: false, error: { code: 'LIMIT_EXCEEDED', message: `Maximum of ${PRODUCT_IMAGE_MAX_COUNT} images per product.` } });
      }

      const contentType = (req.headers['content-type'] || '').split(';')[0]?.trim().toLowerCase() ?? '';
      if (!isAllowedImageMime(contentType) || !getImageExtension(contentType)) {
        return res.status(415).json({ success: false, error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Only JPEG, PNG and WEBP images are allowed.' } });
      }

      const body = req.body as unknown;
      if (!Buffer.isBuffer(body) || body.byteLength === 0) {
        return badRequest(res, 'Empty or invalid image payload.');
      }
      if (body.byteLength > PRODUCT_IMAGE_MAX_BYTES) {
        return res.status(413).json({ success: false, error: { code: 'FILE_TOO_LARGE', message: 'Image exceeds maximum size.' } });
      }

      const stored = await saveProductImage({ productId: id, mime: contentType, buffer: body });

      const position = product._count.images;
      const created = await prisma.productImage.create({
        data: {
          productId: id,
          url: stored.url,
          position,
          isPrimary: position === 0,
          altText: null,
        },
      });

      return res.status(201).json({ success: true, data: created });
    } catch (err) {
      if (err instanceof Error && err.message === 'UNSUPPORTED_IMAGE_TYPE') {
        return res.status(415).json({ success: false, error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Unsupported image type.' } });
      }
      if (err instanceof Error && err.message === 'FILE_TOO_LARGE') {
        return res.status(413).json({ success: false, error: { code: 'FILE_TOO_LARGE', message: 'Image exceeds maximum size.' } });
      }
      return serverError(res);
    }
  },
);

productRouter.delete('/:id/images/:imageId', requirePermission('products:update'), async (req: Request, res: Response) => {
  try {
    const prisma = getPrisma();
    const id = getParamId(req);
    const imageIdParam = req.params.imageId;
    const imageId = typeof imageIdParam === 'string' ? imageIdParam : '';
    if (!id || !imageId) return badRequest(res, 'Invalid id.');

    const image = await prisma.productImage.findUnique({ where: { id: imageId } });
    if (!image || image.productId !== id) return notFound(res);

    await prisma.productImage.delete({ where: { id: imageId } });
    await deleteStoredProductImage(image.url);

    return res.json({ success: true, data: { id: imageId, deleted: true } });
  } catch (err) {
    if (isPrismaNotFound(err)) return notFound(res);
    return serverError(res);
  }
});

export default productRouter;
