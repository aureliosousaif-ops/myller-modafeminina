import { Router } from 'express';
import { getPrisma } from '../database/prisma.js';

export const catalogRouter = Router();

function mapProduct(p: any) {
  const primary = p.images?.find((i: any) => i.isPrimary) ?? p.images?.[0] ?? null;
  const sizes = (p.variants ?? [])
    .filter((v: any) => v.isActive && v.size)
    .map((v: any) => ({ label: v.size.label, available: (v.inventory?.quantityOnHand ?? 0) - (v.inventory?.quantityReserved ?? 0) > 0 }))
    .sort((a: any, b: any) => a.label.localeCompare(b.label));
  return {
    id: p.externalKey || p.id,
    dbId: p.id,
    name: p.name,
    slug: p.slug,
    category: p.category?.name ?? 'Outros',
    categorySlug: p.category?.slug ?? null,
    collection: p.collection ? { name: p.collection.name, slug: p.collection.slug } : null,
    priceNormal: p.priceNormalCents == null ? null : p.priceNormalCents / 100,
    pricePix: p.pricePixCents == null ? null : p.pricePixCents / 100,
    section: String(p.section || '').toLowerCase(),
    sizes: sizes.map((s: any) => s.label),
    sizeAvailability: Object.fromEntries(sizes.map((s: any) => [s.label, s.available])),
    image: primary?.url ?? '',
    localImage: primary?.url ?? '',
    srcset: '',
    images: (p.images ?? []).map((i: any) => ({ url: i.url, altText: i.altText ?? p.name, isPrimary: !!i.isPrimary })),
    description: p.description ?? '',
    isActive: p.isActive,
  };
}

catalogRouter.get('/catalog/products', async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const section = typeof req.query.section === 'string' ? req.query.section.trim().toUpperCase() : '';
    const where: any = { isActive: true };
    if (q) {
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { externalKey: { contains: q, mode: 'insensitive' } },
      ];
    }
    if (category) {
      where.category = { is: { OR: [{ slug: category }, { name: { equals: category, mode: 'insensitive' } }] } };
    }
    if (section === 'DROP' || section === 'COLECAO') where.section = section;
    const items = await prisma.product.findMany({
      where,
      orderBy: [{ section: 'asc' }, { updatedAt: 'desc' }],
      take: 200,
      include: {
        category: { select: { name: true, slug: true } },
        collection: { select: { name: true, slug: true } },
        images: { orderBy: [{ isPrimary: 'desc' }, { position: 'asc' }], take: 8 },
        variants: { where: { isActive: true }, include: { size: { select: { label: true, sortOrder: true } }, inventory: { select: { quantityOnHand: true, quantityReserved: true } } } },
      },
    });
    res.status(200).json({ success: true, data: { items: items.map(mapProduct) } });
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (message.includes('DATABASE_URL')) return void res.status(503).json({ success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Database unavailable.' } });
    next(err);
  }
});

catalogRouter.get('/catalog/products/:key', async (req, res, next) => {
  try {
    const prisma = getPrisma();
    const key = String(req.params.key);
    const p = await prisma.product.findFirst({
      where: { isActive: true, OR: [{ externalKey: key }, { slug: key }, { id: key }] },
      include: {
        category: { select: { name: true, slug: true } },
        collection: { select: { name: true, slug: true } },
        images: { orderBy: [{ isPrimary: 'desc' }, { position: 'asc' }], take: 8 },
        variants: { where: { isActive: true }, include: { size: { select: { label: true, sortOrder: true } }, inventory: { select: { quantityOnHand: true, quantityReserved: true } } } },
      },
    });
    if (!p) { res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Produto não encontrado.' } }); return; }
    res.status(200).json({ success: true, data: { product: mapProduct(p) } });
  } catch (err) { next(err); }
});

catalogRouter.get('/catalog/categories', async (_req, res, next) => {
  try {
    const prisma = getPrisma();
    const items = await prisma.category.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, slug: true } });
    res.status(200).json({ success: true, data: { items } });
  } catch (err) { next(err); }
});

catalogRouter.get('/catalog/collections', async (_req, res, next) => {
  try {
    const items = await getPrisma().collection.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, slug: true, description: true, imageUrl: true, _count: { select: { products: { where: { isActive: true } } } } },
    });
    res.json({ success: true, data: { items } });
  } catch (err) { next(err); }
});

catalogRouter.get('/catalog/collections/:slug/products', async (req, res, next) => {
  try {
    const collection = await getPrisma().collection.findFirst({
      where: { slug: String(req.params.slug), isActive: true },
      include: {
        products: {
          where: { isActive: true },
          orderBy: { updatedAt: 'desc' },
          include: {
            category: { select: { name: true, slug: true } },
            collection: { select: { name: true, slug: true } },
            images: { orderBy: [{ isPrimary: 'desc' }, { position: 'asc' }], take: 8 },
            variants: { where: { isActive: true }, include: { size: { select: { label: true, sortOrder: true } }, inventory: { select: { quantityOnHand: true, quantityReserved: true } } } },
          },
        },
      },
    });
    if (!collection) return void res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Coleção não encontrada.' } });
    res.json({ success: true, data: { collection: { id: collection.id, name: collection.name, slug: collection.slug, description: collection.description, imageUrl: collection.imageUrl }, items: collection.products.map(mapProduct) } });
  } catch (err) { next(err); }
});

catalogRouter.get('/gallery', async (req, res, next) => {
  try {
    const take = Math.min(60, Math.max(1, Number(req.query.limit) || 30));
    const items = await getPrisma().galleryMedia.findMany({
      where: {
        isPublished: true,
        OR: [{ productId: null }, { product: { is: { isActive: true } } }],
        AND: [{ OR: [{ collectionId: null }, { collection: { is: { isActive: true } } }] }],
      },
      orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
      take,
      select: {
        id: true,
        url: true,
        mediaType: true,
        contentType: true,
        altText: true,
        caption: true,
        product: {
          select: {
            name: true,
            slug: true,
            externalKey: true,
            isActive: true,
          },
        },
        collection: { select: { name: true, slug: true, isActive: true } },
      },
    });
    res.json({
      success: true,
      data: {
        items: items.map(({ product, collection, ...item }) => ({
          ...item,
          product: product?.isActive ? {
            name: product.name,
            slug: product.slug,
            key: product.externalKey || product.slug,
          } : null,
          collection: collection?.isActive ? { name: collection.name, slug: collection.slug } : null,
        })),
      },
    });
  } catch (err) { next(err); }
});
