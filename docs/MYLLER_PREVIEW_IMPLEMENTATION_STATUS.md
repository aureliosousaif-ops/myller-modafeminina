# MYLLER Preview improvements — implementation status

Updated 2026-12-13. This is a local code checkpoint, not a claim that all requested
features are complete or deployed.

## Confirmed architecture and safety boundary

- Frontend: static HTML/CSS/ES modules; admin and checkout do not use a frontend framework.
- Backend: Express 5, TypeScript, Prisma 7, PostgreSQL/Neon.
- Existing data model includes products, categories, variants/inventory, orders, order
  items, Mercado Pago payments, customers and admin users/roles.
- Existing checkout payment status is set by provider/webhook handling. New orders are PIX
  only and wait for an admin-entered/manual or admin-selected Sandbox shipping quote.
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
  sales-ranking APIs. Paid payments are queried by `paidAt` and refunds by `refundedAt`;
  retries are deduplicated per order; unknown historical costs/provider fees remain
  explicitly incomplete.
- Added storage for provider-reported fees and collection name/slug snapshots per order item.
  Sales reports include product/collection rankings, period totals and daily paid-revenue
  data; the admin UI now has date presets, financial cards, expense capture and tables.
- Added a public responsive Gallery, admin media management (OWNER/ADMIN only), publication
  controls, product/collection association and product quick-view links.
- Added a Vercel Blob client-upload flow. Backend-issued tokens bind allowed MIME type,
  extension, storage prefix and a 20 MB image / 50 MB video maximum. Before a gallery row is
  created, the backend verifies the uploaded Blob with the configured token (prefix, MIME and
  provider-reported size); media is draft by default. Uploads stay disabled unless
  `BLOB_READ_WRITE_TOKEN` exists. The browser loads
  the Blob client SDK on demand from esm.sh; the upload flow and Preview store are not yet
  validated remotely.
- Added a Melhor Envio quote-only integration pinned in code to the documented Sandbox
  endpoint, fixed origin CEP `77750-000`, and real product weights/dimensions/prices from
  pending orders. Missing data blocks a quote; package dimensions in mm must convert exactly
  to whole cm. The admin can select a returned Sandbox price to release the PIX payment.
  The API has no shipment purchase/label endpoint and marks the admin note as Sandbox.

## Still incomplete

- Financial APIs/UI are implemented locally but do not yet have a real-database or provider
  integration test. Partial-refund allocation is unavailable in the current payment model.
  Existing refunded payments have no persisted refund timestamp, so cannot be reliably
  assigned to a refund period.
- The existing manual quote path remains available. Melhor Envio Sandbox tests use mocked
  responses only; actual provider credentials, service availability and values have not been
  validated. Quote details are noted on the order, but no durable structured quote snapshot
  or service-level audit model has been added.
- Admin premium redesign and complete responsive/accessibility verification are pending.
- PIX integration has not been exercised against Mercado Pago Sandbox in this session;
  only automated mock-based tests/build smoke tests ran.
- Blob content-type constraints are not malware scanning or byte-signature inspection.
  Use only trusted admin uploads; Preview storage/domain configuration and callback behavior
  require a real Vercel Preview test. The CDN-loaded upload SDK also requires browser network
  access to esm.sh.
- Melhor Envio requires Preview-only `ME_SANDBOX_TOKEN` and `ME_USER_AGENT` (with the real
  technical-support contact required by the provider). The quote URL is hard-coded to
  `sandbox.melhorenvio.com.br`; no Production URL is configurable or called. These variables
  and actual dimension records are not available/verified here.
- The migrations have not been applied. No Preview deployment is confirmed.
- `npm audit` reports 9 advisories (7 high, 2 moderate), including existing Prisma and
  Mercado Pago dependency chains and the Blob/OIDC chain. No forced/breaking audit fix was
  applied; resolve before release with a reviewed dependency update.
- Local validation checkpoint: backend Prisma validate/generate, typecheck, all 120 tests,
  TypeScript build, Vercel bundle and smoke test pass. Frontend `npm run qa`, explicit admin
  and Gallery HTML checks, JavaScript syntax/lint, Gallery CSS stylelint and formatting pass.
  Strict manual Prettier/stylelint checks over the legacy `frontend/admin` files still report
  formatting/style-rule violations; those files are not part of the existing frontend QA
  format/style globs.

## Migration notes

Migrations `20261213100000_collections_product_cost_and_shipping_dimensions`,
`20261213110000_finance_expenses_fees_and_collection_snapshots`, and
`20261213120000_gallery_media` are additive.
Existing products receive no collection/cost/physical values; existing order items receive
NULL cost/collection snapshots, and existing payments receive NULL provider fees/refund
timestamps. Existing records are preserved. Prisma Migrate has no automatic rollback; a
separately reviewed compensating migration would be required after application.

## Next implementation sequence

1. Finish phase-level tests for finance, collection CRUD and period boundaries.
2. Configure verified Preview-only Blob and Melhor Envio Sandbox credentials, then test real
   image/video upload and quote responses using real product package dimensions.
3. Complete responsive/accessibility and payment-flow regression tests. Keep shipment
   purchasing/labels out of scope.
4. Re-confirm Preview deployment and database targets before any push/deploy or migration.
