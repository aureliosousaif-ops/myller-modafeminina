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
- Added OWNER/ADMIN-only finance summary, append-only explicit expense registration, and
  sales-ranking APIs. Paid payments are queried by `paidAt` and refunds by `refundedAt`; retries are deduplicated
  per order; unknown historical costs/provider fees remain explicitly incomplete.
- Added storage for provider-reported fees and collection name/slug snapshots per order item.
  Sales reports include product/collection rankings, period totals and daily paid-revenue
  data; the admin UI now has date presets, financial cards, expense capture and tables.

## Still incomplete

- Financial APIs/UI are implemented locally but do not yet have a real-database or provider
  integration test. Partial-refund allocation is unavailable in the current payment model.
  Existing refunded payments have no persisted refund timestamp, so cannot be reliably
  assigned to a refund period.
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

Migrations `20261213100000_collections_product_cost_and_shipping_dimensions` and
`20261213110000_finance_expenses_fees_and_collection_snapshots` are additive.
Existing products receive no collection/cost/physical values; existing order items receive
NULL cost/collection snapshots, and existing payments receive NULL provider fees/refund
timestamps. Existing records are preserved. Prisma Migrate has no automatic rollback; a separately reviewed
compensating migration would be required after application.

## Next implementation sequence

1. Finish phase-level tests for finance, collection CRUD and period boundaries.
2. Implement Gallery data/API/UI and choose a Preview-only object-storage provider before
   enabling uploads.
3. Implement Melhor Envio only after verified Sandbox credentials and real product package
   dimensions; never purchase labels.
4. Complete responsive/accessibility and payment-flow regression tests.
5. Re-confirm Preview deployment and database targets before any push/deploy or migration.
