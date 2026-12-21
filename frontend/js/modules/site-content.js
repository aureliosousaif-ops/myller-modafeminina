/**
 * Textos editáveis da loja (CMS do painel).
 *
 * Cada elemento com data-cms="<chave>" já traz no HTML o texto original.
 * Este módulo busca só os textos alterados e publicados e troca com textContent
 * (nunca innerHTML). Se a API falhar ou demorar, o texto original fica.
 * Com ?cms_preview=1 e sessão do painel, mostra os rascunhos (prévia).
 */
export const SITE_CONTENT_ENDPOINT = '/api/v1/public/site-content';
const TIMEOUT_MS = 2500;

export function applyTexts(texts, root = globalThis.document) {
  if (!root || !texts || typeof texts !== 'object') return 0;
  let applied = 0;
  root.querySelectorAll('[data-cms]').forEach((el) => {
    const value = texts[el.dataset.cms];
    if (typeof value === 'string' && value.trim() && el.textContent !== value) {
      el.textContent = value;
      applied += 1;
    }
  });
  root.querySelectorAll('img[data-cms-img]').forEach((img) => {
    const value = texts[img.dataset.cmsImg];
    // Só endereços do próprio site ou https (fotos das peças); nada de javascript: ou data:.
    if (typeof value !== 'string' || !/^(\/(?!\/)|https:\/\/)/.test(value.trim())) return;
    img.src = value.trim();
    img.hidden = false;
    img.parentElement?.classList.add('has-photo');
    applied += 1;
  });
  return applied;
}

function previewRequested() {
  try {
    return new globalThis.URLSearchParams(globalThis.location?.search || '').get('cms_preview') === '1';
  } catch {
    return false;
  }
}

function showPreviewBar() {
  const doc = globalThis.document;
  if (!doc?.body || doc.getElementById('cmsPreviewBar')) return;
  const bar = doc.createElement('div');
  bar.id = 'cmsPreviewBar';
  bar.className = 'cms-preview-bar';
  bar.setAttribute('role', 'status');
  const text = doc.createElement('span');
  text.textContent = 'Prévia dos rascunhos: só quem está no painel vê estas alterações.';
  const exit = doc.createElement('a');
  exit.href = globalThis.location?.pathname || '/';
  exit.textContent = 'Sair da prévia';
  bar.append(text, exit);
  doc.body.prepend(bar);
}

export async function loadSiteContent({ fetchImpl = globalThis.fetch, root = globalThis.document } = {}) {
  if (!root || typeof fetchImpl !== 'function') return { applied: 0, preview: false };
  const preview = previewRequested();
  const controller = new globalThis.AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(SITE_CONTENT_ENDPOINT + (preview ? '?preview=1' : ''), {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      cache: preview ? 'no-store' : 'no-cache',
      signal: controller.signal,
    });
    if (!res.ok) return { applied: 0, preview: false };
    const data = await res.json().catch(() => null);
    if (!data?.success) return { applied: 0, preview: false };
    const applied = applyTexts(data.data?.texts, root);
    const isPreview = Boolean(preview && data.data?.preview);
    if (isPreview) showPreviewBar();
    return { applied, preview: isPreview };
  } catch {
    return { applied: 0, preview: false };
  } finally {
    clearTimeout(timer);
  }
}

/** Resolve quando os textos foram aplicados (ou desistiu): outros módulos esperam por isto. */
export const contentReady = globalThis.document ? loadSiteContent() : Promise.resolve({ applied: 0, preview: false });
