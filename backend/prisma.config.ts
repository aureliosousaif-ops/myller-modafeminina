import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Supabase/Vercel: prefira URL direta (sem pooler/transaction pooler) para Prisma CLI/migrations.
// O app em runtime usa DATABASE_URL (pooler Supabase/Supavisor, quando aplicável) via backend/src/config/env.ts.
// Projeto Supabase de destino (existente): mdppztrdnnsomjrkfyev.
const databaseUrl =
  process.env.DATABASE_URL_UNPOOLED ??
  process.env.DIRECT_URL ??
  process.env.DATABASE_URL ??
  '';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  // Sem banco conectado, URL pode ficar vazia: `prisma generate` funciona.
  // Comandos que exigem conexão real (migrate/db push/studio) exigirão URL válida.
  datasource: {
    url: databaseUrl,
  },
});
