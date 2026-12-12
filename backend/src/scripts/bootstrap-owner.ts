import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { getPrisma } from '../database/prisma.js';
import { hashPassword, isValidEmail, normalizeEmail, validatePasswordStrength } from '../shared/security/password.js';

type BootstrapTargetEnv = 'preview' | 'production';

function readEnv(name: string): string | undefined {
  const v = process.env[name];
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t ? t : undefined;
}

function getMaskedDatabaseInfo(databaseUrl: string): { host: string; database: string; protocol: string } {
  try {
    const u = new URL(databaseUrl);
    const db = decodeURIComponent(u.pathname.replace(/^\//, '')) || '(unknown)';
    return { host: u.hostname || '(unknown)', database: db, protocol: u.protocol.replace(':', '') };
  } catch {
    return { host: '(unparseable)', database: '(unparseable)', protocol: '(unknown)' };
  }
}

function assertSafeExecutionContext(targetEnv: BootstrapTargetEnv) {
  // Never allow accidental execution in build/runtime contexts.
  const blocked = ['1', 'true', 'yes'];
  if (blocked.includes((readEnv('CI') || '').toLowerCase())) {
    throw new Error('Bootstrap bloqueado em ambiente CI. Execute manualmente.');
  }
  if (readEnv('VERCEL') && !readEnv('BOOTSTRAP_ALLOW_VERCEL_CLI')) {
    throw new Error('Bootstrap bloqueado em runtime/build da Vercel. Execute manualmente com confirmação explícita.');
  }
  const confirm = readEnv('BOOTSTRAP_CONFIRM');
  if (confirm !== 'CREATE_FIRST_OWNER') {
    throw new Error('Confirmação ausente. Defina BOOTSTRAP_CONFIRM=CREATE_FIRST_OWNER para execução manual explícita.');
  }
  const envConfirm = readEnv('BOOTSTRAP_TARGET_ENV');
  if (envConfirm !== targetEnv) {
    throw new Error('BOOTSTRAP_TARGET_ENV deve corresponder ao ambiente escolhido (preview ou production).');
  }
}

async function promptHidden(question: string): Promise<string> {
  const rl = createInterface({ input, output });
  const anyRl = rl as unknown as { _writeToOutput?: (s: string) => void; stdoutMuted?: boolean; output?: NodeJS.WriteStream };
  const original = anyRl._writeToOutput;
  anyRl.stdoutMuted = true;
  anyRl._writeToOutput = function writeToOutput(stringToWrite: string) {
    if (anyRl.stdoutMuted) {
      if (stringToWrite.includes('\n') || stringToWrite.includes('\r') || stringToWrite === question) {
        output.write(stringToWrite);
      }
      return;
    }
    output.write(stringToWrite);
  };
  try {
    const answer = await rl.question(question);
    output.write('\n');
    return answer;
  } finally {
    anyRl.stdoutMuted = false;
    if (original) anyRl._writeToOutput = original;
    rl.close();
  }
}

async function prompt(question: string): Promise<string> {
  const rl = createInterface({ input, output });
  try { return (await rl.question(question)).trim(); } finally { rl.close(); }
}

export async function bootstrapOwner(options?: { email?: string; password?: string; name?: string; targetEnv?: BootstrapTargetEnv; databaseUrl?: string; skipContextChecks?: boolean }) {
  const databaseUrl = options?.databaseUrl ?? readEnv('DATABASE_URL');
  if (!databaseUrl) throw new Error('DATABASE_URL é obrigatória.');
  const targetEnv = options?.targetEnv ?? (readEnv('BOOTSTRAP_TARGET_ENV') as BootstrapTargetEnv | undefined);
  if (targetEnv !== 'preview' && targetEnv !== 'production') {
    throw new Error('BOOTSTRAP_TARGET_ENV inválido. Use preview ou production.');
  }
  if (!options?.skipContextChecks) assertSafeExecutionContext(targetEnv);

  const dbInfo = getMaskedDatabaseInfo(databaseUrl);
  console.log(`[bootstrap-owner] Ambiente alvo: ${targetEnv}`);
  console.log(`[bootstrap-owner] Banco (não sensível): host=${dbInfo.host} db=${dbInfo.database} protocol=${dbInfo.protocol}`);
  console.log('[bootstrap-owner] Nenhuma senha/hash/segredo será exibida.');

  const email = normalizeEmail(options?.email ?? readEnv('OWNER_BOOTSTRAP_EMAIL') ?? '');
  const password = options?.password ?? readEnv('OWNER_BOOTSTRAP_PASSWORD') ?? '';
  const name = (options?.name ?? readEnv('OWNER_BOOTSTRAP_NAME') ?? 'Proprietária MYLLER').trim();

  if (!isValidEmail(email)) throw new Error('E-mail inválido.');
  if (!name || name.length < 2) throw new Error('Nome inválido.');
  const strengthError = validatePasswordStrength(password);
  if (strengthError) throw new Error(strengthError);

  const prisma = getPrisma();
  const result = await prisma.$transaction(async (tx) => {
    const existingOwner = await tx.adminUser.findFirst({
      where: { role: 'OWNER', isActive: true },
      select: { id: true },
    });
    if (existingOwner) {
      throw new Error('OWNER_ALREADY_EXISTS');
    }
    const existingEmail = await tx.adminUser.findUnique({ where: { email }, select: { id: true } });
    if (existingEmail) {
      throw new Error('EMAIL_ALREADY_EXISTS');
    }
    const passwordHash = hashPassword(password);
    const created = await tx.adminUser.create({
      data: { name, email, passwordHash, role: 'OWNER', isActive: true },
      select: { id: true, role: true, createdAt: true },
    });
    return created;
  });

  console.log('[bootstrap-owner] OWNER criado com sucesso.');
  console.log(JSON.stringify({ id: result.id, role: result.role, createdAt: result.createdAt, targetEnv }, null, 2));
  return result;
}

async function main() {
  const targetEnv = (readEnv('BOOTSTRAP_TARGET_ENV') as BootstrapTargetEnv | undefined);
  if (targetEnv !== 'preview' && targetEnv !== 'production') {
    throw new Error('Defina BOOTSTRAP_TARGET_ENV=preview (ou production somente com autorização explícita).');
  }
  if (!readEnv('DATABASE_URL')) {
    throw new Error('DATABASE_URL é obrigatória (use a DATABASE_URL do ambiente alvo).');
  }
  assertSafeExecutionContext(targetEnv);

  // If credentials not provided via env, prompt securely in TTY.
  let email = readEnv('OWNER_BOOTSTRAP_EMAIL');
  let password = readEnv('OWNER_BOOTSTRAP_PASSWORD');
  const name = readEnv('OWNER_BOOTSTRAP_NAME') || (process.stdin.isTTY ? await prompt('Nome do OWNER: ') : 'Proprietária MYLLER');

  if (!email && process.stdin.isTTY) email = await prompt('E-mail do OWNER: ');
  if (!password && process.stdin.isTTY) {
    const p1 = await promptHidden('Senha do OWNER (oculta): ');
    const p2 = await promptHidden('Confirme a senha (oculta): ');
    if (p1 !== p2) throw new Error('As senhas não conferem.');
    password = p1;
  }

  // If password came from env in non-interactive mode, no confirm prompt.
  if (!email || !password) {
    throw new Error('Forneça OWNER_BOOTSTRAP_EMAIL e OWNER_BOOTSTRAP_PASSWORD por variáveis de ambiente ou execute em terminal interativo.');
  }

  await bootstrapOwner({ email, password, name, targetEnv, skipContextChecks: true });
}

const isDirectRun = process.argv[1] && (process.argv[1].endsWith('bootstrap-owner.ts') || process.argv[1].endsWith('bootstrap-owner.js'));
if (isDirectRun) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : 'Falha no bootstrap do OWNER.';
    if (message === 'OWNER_ALREADY_EXISTS') {
      console.error('Error: Já existe um OWNER ativo. Nenhuma conta foi criada.');
    } else if (message === 'EMAIL_ALREADY_EXISTS') {
      console.error('Error: Já existe um usuário administrativo com este e-mail. Nenhuma conta foi criada.');
    } else {
      console.error(`Error: ${message}`);
    }
    process.exit(1);
  });
}
