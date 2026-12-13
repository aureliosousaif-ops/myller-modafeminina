# MYLLER Preview improvements — implementation status

Updated 2026-12-13. This is a local code checkpoint, not a claim that all requested
features are complete or deployed.

## Confirmed architecture and safety boundary

- Frontend: static HTML/CSS/ES modules; admin and checkout do not use a frontend framework.
- Backend: Express 5, TypeScript, Prisma 7, PostgreSQL/Neon.
- Existing data model includes products, categories, variants/inventory, orders, order
  items, Mercado Pago payments, customers and admin users/roles.
- Existing checkout creates PIX or CARD orders; payment status is set by provider/webhook
  handling. The checkout currently waits for a manual shipping quote before payment.
- Product images are currently URL references. No suitable upload/object-storage
  integration was found in the repository.
- The repository's Preview migration setup document says Preview database isolation and
  Vercel environment variables have not been proven. No remote database has been read or
  modified as part of this work.

## Local changes implemented in this checkpoint

- Added optional collections and product association; public catalog APIs expose active
  collections and products within a collection.
- Added administrative collection create/edit/archive-or-delete APIs with validation and
  role/session protection. Collections with products are archived, not deleted.
- Added private product-cost tables and OWNER/ADMIN-only cost read/write APIs. Cost changes
  are appended to a history table. Generic product/catalog API responses do not include
  the separate cost relation.
- Added nullable cost snapshots to order items. New checkout orders snapshot current cost;
  historic orders remain NULL and must be reported as “cost unavailable,” not estimated.
- Added optional product weight and package dimensions. These are not defaults and are not
  used as fake shipping values.
- Restricted new checkout orders and payment creation to PIX. CARD enum/history and
  existing payment/webhook reconciliation were not removed.
- Added the first admin UI for product cost, cost history, collections, and physical package
  fields. Product prices are entered in BRL and converted to integer cents in the browser.
- Applied the requested MYLLER navy/blue/light-blue/gold palette to the existing admin shell
  and added responsive form layout rules.

## Still incomplete

- Financial dashboard, fee/expense capture, filters, reports and rankings are not built.
  Payment fee data is not presently persisted in a reliably reportable shape.
- Public MYLLER Gallery, protected media management, upload storage, validation and
  `VER PRODUTO` linking are not built. Do not treat URL-only product images as gallery
  upload support.
- Checkout shipping still uses the existing manual admin quote. Melhor Envio Sandbox
  integration, real quote validation and quote snapshots are not built.
- Admin premium redesign and complete responsive/accessibility verification are pending.
- PIX integration has not been exercised against Mercado Pago Sandbox in this session;
  only automated mock-based tests/build smoke tests ran.
- The new migration has not been applied. No Preview deployment is confirmed.

## Migration notes

Migration `20261213100000_collections_product_cost_and_shipping_dimensions` is additive.
Existing products receive no collection/cost/physical values; existing order items receive
NULL cost snapshots. Existing records are preserved. Prisma Migrate has no automatic
rollback; a separately reviewed compensating migration would be required after application.

## Next implementation sequence

1. Finish admin product/collection screens and tests.
2. Build financial aggregation from paid/refunded payment facts, cost snapshots and
   explicitly recorded fees/expenses; keep missing historical cost/fee values unknown.
3. Add reports and period filters, then verify role-based API access.
4. Implement Gallery data/API/UI and choose a Preview-only object-storage provider before
   enabling uploads.
5. Implement Melhor Envio only after verified Sandbox credentials and real product package
   dimensions; never purchase labels.
6. Complete responsive/accessibility and payment-flow regression tests.
7. Re-confirm Preview deployment and database targets before any push/deploy or migration.
