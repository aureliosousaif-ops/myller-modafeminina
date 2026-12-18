import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const file = resolve(process.argv[2] ?? 'index.html');
const source = await readFile(file, 'utf8');
const root = resolve(file, '..');
let linkedTheme = '';
let linkedMain = '';
let linkedData = '';
let linkedNewsletter = '';
try {
  linkedTheme = await readFile(resolve(root, 'css/themes.css'), 'utf8');
} catch {
  // The check below will report a missing theme implementation.
}
try {
  linkedMain = await readFile(resolve(root, 'js/main.js'), 'utf8');
} catch {
  // The check below will report a missing newsletter implementation.
}
try {
  linkedData = await readFile(resolve(root, 'js/modules/catalog-api.js'), 'utf8');
} catch {
  // The check below will report missing product data.
}
try {
  linkedNewsletter = await readFile(resolve(root, 'js/modules/newsletter.js'), 'utf8');
} catch {
  // The check below will report missing newsletter behavior.
}
const scannedSource = `${source}\n${linkedTheme}\n${linkedMain}\n${linkedData}\n${linkedNewsletter}`;

const checks = [
  {
    id: 'placeholder-city',
    pass: !source.includes('[CIDADE]'),
    detail: 'endereço não contém [CIDADE]',
  },
  {
    id: 'newsletter-endpoint',
    pass:
      /request\(endpoint/.test(scannedSource) ||
      /action\s*=/.test(scannedSource) ||
      /openWindow\(createWhatsAppLink\(/.test(scannedSource),
    detail: 'newsletter possui endpoint HTTP ou fallback explícito no WhatsApp',
  },
  {
    id: 'social-image',
    pass: /property=["']og:image["']/.test(source),
    detail: 'og:image está definido',
  },
  {
    id: 'canonical',
    pass: /rel=["']canonical["']/.test(source),
    detail: 'link canonical está definido',
  },
  {
    id: 'schema',
    pass: /application\/ld\+json|schema\.org/.test(source),
    detail: 'dados estruturados estão definidos',
  },
  {
    id: 'real-product-images',
    pass: !/image\s*:\s*["']{2}/.test(scannedSource),
    detail: 'produtos possuem imagens não vazias',
  },
  {
    id: 'temporary-links',
    pass: !/<a\b[^>]*data-placeholder/.test(source),
    detail: 'não há links temporários de produção',
  },
  {
    id: 'semantic-theme',
    pass: /--surface\s*:|data-theme|prefers-color-scheme/.test(scannedSource),
    detail: 'tema usa tokens/estado semântico',
  },
];

const metrics = {
  lines: source.split(/\r?\n/).length,
  styleTags: (source.match(/<style\b/gi) ?? []).length,
  scriptTags: (source.match(/<script\b/gi) ?? []).length,
  inlineStyles: (source.match(/\sstyle\s*=/gi) ?? []).length,
  hardcodedWhiteTokens: (source.match(/#fff(?:fff)?\b/gi) ?? []).length,
  whatsappUrls: (source.match(/https:\/\/wa\.me\//g) ?? []).length,
};

console.log(`MYLLER source audit: ${file}`);
for (const check of checks)
  console.log(`${check.pass ? 'PASS' : 'FAIL'} ${check.id}: ${check.detail}`);
console.log(`metrics: ${JSON.stringify(metrics)}`);

if (checks.some((check) => !check.pass)) process.exitCode = 1;
