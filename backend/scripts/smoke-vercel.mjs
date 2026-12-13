import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

// Force the read-only catalogue route to fail closed before Prisma can connect
// to any inherited local or remote database configuration.
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';

const entrypointPath = path.resolve('src/vercel-entry.mjs');
const { default: app } = await import(pathToFileURL(entrypointPath).href);
const server = createServer(app);

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});

try {
  const address = server.address();
  assert(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const root = await fetch(`${baseUrl}/`);
  assert.equal(root.status, 200);
  assert.equal((await root.json()).data.service, 'myller-backend');

  const health = await fetch(`${baseUrl}/api/v1/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).data.status, 'ok');

  const publicHealth = await fetch(`${baseUrl}/health`);
  assert.equal(publicHealth.status, 200);
  assert.equal((await publicHealth.json()).data.status, 'ok');

  const catalogue = await fetch(`${baseUrl}/api/v1/catalog/products`);
  assert.equal(catalogue.status, 503);
  assert.equal((await catalogue.json()).error.code, 'SERVICE_UNAVAILABLE');

  const cors = await fetch(`${baseUrl}/api/v1/health`, {
    headers: { origin: 'http://localhost:4173' },
  });
  assert.equal(cors.status, 200);
  assert.equal(cors.headers.get('access-control-allow-origin'), 'http://localhost:4173');

  console.log('Vercel bundle smoke test passed: /, /health, /api/v1/health, fail-closed catalogue, and CORS.');
} finally {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
