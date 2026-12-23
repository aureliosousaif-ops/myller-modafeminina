import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const { store } = await import('../js/modules/storage.js');
const { waLink } = await import('../js/modules/whatsapp.js');
const { createCart } = await import('../js/modules/cart.js');
const { initNewsletter } = await import('../js/modules/newsletter.js');
const { createCatalog } = await import('../js/modules/catalog.js');

const html = await readFile('index.html', 'utf8');
const main = await readFile('js/main.js', 'utf8');
const productView = await readFile('js/modules/product-view.js', 'utf8');
const catalogApi = await readFile('js/modules/catalog-api.js', 'utf8');
const { adaptProduct, fetchCatalog } = await import('../js/modules/catalog-api.js');
const theme = await readFile('css/themes.css', 'utf8');
const animations = await readFile('css/animations.css', 'utf8');
const themeModule = await readFile('js/modules/theme.js', 'utf8');
const components = await readFile('css/components.css', 'utf8');
const sections = await readFile('css/sections.css', 'utf8');

for (const path of [
  'js/config.js',
  'js/modules/catalog-api.js',
  'js/modules/site-content.js',
  'js/main.js',
  'js/modules/theme.js',
  'js/modules/scroll-effects.js',
  'js/modules/storage.js',
  'js/modules/whatsapp.js',
  'js/modules/product-view.js',
  'js/modules/cart.js',
  'js/modules/newsletter.js',
  'js/modules/catalog.js',
  'css/tokens.css',
  'css/base.css',
  'css/components.css',
  'css/sections.css',
  'css/overlays.css',
  'css/floating.css',
  'css/themes.css',
  'css/animations.css',
]) {
  await readFile(path);
}

assert.doesNotMatch(html, /<style\b/i, 'index.html deve carregar CSS externo');
assert.match(
  html,
  /<script type="module" src="js\/main\.js"><\/script>/,
  'main.js deve ser carregado como módulo',
);
assert.match(
  main,
  /import\s+\{\s*CONFIG\s*\}\s+from\s+'\.\/config\.js'/,
  'configuração deve ser importada',
);
assert.match(
  main,
  /import\s+\{\s*ALL_FILTER,\s*fetchCatalog\s*\}\s+from\s+'\.\/modules\/catalog-api\.js'/,
  'catálogo deve vir da API Django',
);
assert.match(
  main,
  /import\s+\{\s*store\s*\}\s+from\s+'\.\/modules\/storage\.js'/,
  'storage deve ser importado',
);
assert.match(
  main,
  /import\s+\{\s*waLink\s*\}\s+from\s+'\.\/modules\/whatsapp\.js'/,
  'WhatsApp deve ser importado',
);
assert.match(
  productView,
  /width="600" height="800" loading="lazy" decoding="async"/,
  'imagens devem reservar proporção e decodificar de forma assíncrona',
);
assert.doesNotMatch(html, /topbar|topbar__|Pausar/, 'faixa promocional deve ser removida');
assert.doesNotMatch(main, /topbar|topbar__/, 'lógica exclusiva da faixa deve ser removida');
assert.doesNotMatch(sections, /\.topbar/, 'estilos exclusivos da faixa devem ser removidos');
assert.match(
  await readFile('js/modules/newsletter.js', 'utf8'),
  /if \(!openWindow\(/,
  'newsletter deve detectar bloqueio do WhatsApp',
);
assert.match(html, /css\/themes\.css/, 'tema deve ser carregado');
assert.match(themeModule, /role="switch"/, 'alternador de tema deve expor semântica de switch');
assert.match(
  themeModule,
  /toggle\.checked = theme === 'dark'/,
  'switch deve acompanhar o tema atual',
);
assert.match(components, /\.input:focus-visible \+ \.toggle/, 'switch deve ter foco visível');
assert.match(html, /css\/animations\.css/, 'animações devem ser carregadas');
assert.match(main, /window\.__myllerReady\s*=\s*true/, 'bootstrap deve sinalizar prontidão');
const overlays = await readFile('js/modules/overlays.js', 'utf8');
assert.match(overlays, /toggleAttribute\('inert'/, 'overlays devem isolar o fundo com inert');
assert.doesNotMatch(main, /image\s*:\s*["']{2}/, 'catálogo não deve voltar a usar imagens vazias');
assert.doesNotMatch(main, /data\/products\.js/, 'loja não pode depender de catálogo estático');
assert.match(catalogApi, /\/api\/v1\/public\/catalog\/products/, 'catálogo deve usar a API pública do Django');
{
  const adapted = adaptProduct({
    externalKey: 'vestido-teste', name: 'Vestido Teste', section: 'DROP', description: 'd',
    pricePixCents: 8990, priceNormalCents: 12000, category: { name: 'Vestidos' },
    images: [{ url: 'https://cdn.exemplo.com/b.jpg', position: 1 }, { url: 'https://cdn.exemplo.com/a.jpg', position: 0, isPrimary: true }],
    variants: [
      { size: 'P', isActive: true, inStock: true, maxQuantity: 3 },
      { size: 'M', isActive: true, inStock: false, maxQuantity: 0 },
      { size: 'G', isActive: false, inStock: true, maxQuantity: 5 },
    ],
  });
  assert.equal(adapted.id, 'vestido-teste');
  assert.equal(adapted.pricePix, 89.9);
  assert.equal(adapted.priceNormal, 120);
  assert.equal(adapted.section, 'drop');
  assert.deepEqual(adapted.sizes, ['P']);
  assert.deepEqual(adapted.allSizes, ['P', 'M']);
  assert.equal(adapted.stock.P, 3);
  assert.equal(adapted.image, 'https://cdn.exemplo.com/a.jpg');
  assert.equal(adapted.soldOut, false);
  assert.equal(adaptProduct({ externalKey: 'x', name: 'x', variants: [] }), null, 'produto sem preço é ignorado');
  const empty = await fetchCatalog({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { items: [] } }) }) });
  assert.deepEqual(empty, { products: [], filters: ['Todos'] });
  await assert.rejects(fetchCatalog({ fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) }));
}
assert.match(theme, /--night:\s*#0b1017/, 'paleta deve manter o preto profundo');
assert.match(
  await readFile('css/tokens.css', 'utf8'),
  /--on-brand:\s*#dce8ef/i,
  'texto sobre marca deve usar token',
);
assert.match(animations, /prefers-reduced-motion/, 'animações devem ter fallback');
assert.equal(
  (html.match(/"@type"\s*:\s*"Product"/g) ?? []).length,
  0,
  'HTML não pode trazer produtos fixos no schema (catálogo vem da API)',
);
assert.doesNotMatch(html, /wa\.me\//, 'URLs do WhatsApp devem ficar centralizadas no JavaScript');
assert.doesNotMatch(html, /href="#"/, 'HTML não deve conter links temporários sem destino');
assert.doesNotMatch(
  main,
  /role="radiogroup"/,
  'fieldset de tamanhos não deve duplicar a semântica de radio',
);
assert.equal(
  (html.match(/class="layer[^>]*\sinert/g) ?? []).length,
  3,
  'camadas fechadas devem iniciar inert',
);
assert.match(
  overlays,
  /toggleAttribute\('inert', layer !== active\)/,
  'camada ativa deve ser a única interativa',
);
assert.equal(
  store.get('quality-missing-storage', 'fallback'),
  'fallback',
  'storage deve ter fallback',
);
assert.equal(
  store.set('quality-memory-only', { ok: true }),
  false,
  'storage deve reportar indisponibilidade',
);
assert.deepEqual(
  store.get('quality-memory-only', null),
  { ok: true },
  'storage deve manter fallback em memória',
);
assert.match(waLink('Olá MYLLER'), /%C3%98|%C3%A1/, 'WhatsApp deve codificar a mensagem');

let submitHandler;
let newsletterText = '';
let testEmail = ' CLIENTE@EXEMPLO.COM ';
const newsletterInput = {
  value: testEmail,
  removeAttribute() {},
  setAttribute() {},
  focus() {},
  addEventListener() {},
};
const newsletterForm = {
  addEventListener(type, handler) {
    if (type === 'submit') submitHandler = handler;
  },
  removeEventListener() {},
  reset() {},
};
const newsletterMessage = {
  className: '',
  innerHTML: '',
  querySelector: () => ({
    set textContent(value) {
      newsletterText = value;
    },
  }),
};
initNewsletter({
  form: newsletterForm,
  input: newsletterInput,
  message: newsletterMessage,
  endpoint: 'https://newsletter.example/subscribe',
  createWhatsAppLink: () => '',
  request: async (_endpoint, options) => ({
    ok: JSON.parse(options.body).email === 'cliente@exemplo.com',
  }),
  openWindow: () => ({}),
});
await submitHandler({ preventDefault() {} });
assert.match(
  newsletterMessage.className,
  /is-success/,
  'newsletter deve confirmar resposta HTTP ok',
);
assert.match(newsletterText, /Cadastro confirmado/);

const catalog = createCatalog({
  products: [
    { id: 'a', category: 'Vestidos', section: 'drop' },
    { id: 'b', category: 'Blusas', section: 'colecao' },
  ],
  filters: ['Todos', 'Vestidos', 'Blusas'],
});
assert.equal(catalog.visibleProducts().length, 2, 'filtro inicial mostra todo catálogo');
assert.equal(catalog.select('inexistente'), false, 'catálogo rejeita filtros desconhecidos');
catalog.select('Vestidos');
assert.deepEqual(
  catalog.visibleProducts().map((product) => product.id),
  ['a'],
);
assert.deepEqual(
  catalog.list('colecao').map((product) => product.id),
  ['b'],
);

const cartMemory = new Map();
const cartStorage = {
  get: (key, fallback) => cartMemory.get(key) ?? fallback,
  set: (key, value) => cartMemory.set(key, structuredClone(value)),
};
const model = createCart({
  products: [{ id: 'item', sizes: ['P', 'M'], pricePix: 9.99 }],
  storage: cartStorage,
  storageKey: 'cart-test',
});
assert.equal(model.add('item', 'P', 2), true, 'sacola deve aceitar item e tamanho válidos');
assert.equal(model.add('missing', 'P', 1), false, 'sacola deve rejeitar produto inválido');
assert.equal(model.add('item', 'X', 1), false, 'sacola deve rejeitar tamanho inválido');
assert.equal(model.total(), 19.98, 'total deve usar centavos inteiros');
model.change('item', 'P', 1);
assert.equal(model.count(), 3, 'quantidade deve atualizar pelo modelo');
model.remove('item', 'P');
assert.equal(model.count(), 0, 'remoção deve limpar o estado da sacola');

// CMS: textos publicados entram só por textContent, nunca como HTML.
{
  const { applyTexts, loadSiteContent } = await import('../js/modules/site-content.js');
  const makeEl = (key, text) => ({ dataset: { cms: key }, textContent: text });
  const els = [makeEl('hero.subtitle', 'Original'), makeEl('hero.badge_1', 'Pix'), makeEl('other', 'Fica')];
  const root = { querySelectorAll: (sel) => (sel === '[data-cms]' ? els : []) };
  const n = applyTexts({ 'hero.subtitle': '<b>Novo</b>', 'hero.badge_1': '   ', other: 42 }, root);
  assert.equal(n, 1, 'só textos válidos são aplicados');
  assert.equal(els[0].textContent, '<b>Novo</b>', 'texto vai como textContent (literal, sem HTML)');
  assert.equal(els[1].textContent, 'Pix', 'texto vazio mantém o original');
  assert.equal(els[2].textContent, 'Fica', 'valor não-texto mantém o original');
  assert.equal(applyTexts(null, root), 0, 'sem dados não altera nada');
  const fail = await loadSiteContent({ root, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(fail.applied, 0, 'API fora do ar mantém os textos originais');
  const ok = await loadSiteContent({
    root,
    fetchImpl: async (url) => {
      assert.equal(url, '/api/v1/public/site-content', 'endpoint público dos textos');
      return { ok: true, json: async () => ({ success: true, data: { texts: { 'hero.badge_1': 'Pix na hora' } } }) };
    },
  });
  assert.equal(ok.applied, 1, 'textos publicados chegam à página');
  assert.equal(els[1].textContent, 'Pix na hora');
  assert.match(html, /<script type="module" src="js\/modules\/site-content\.js"><\/script>/, 'loja carrega o módulo do CMS');
  assert.equal((html.match(/data-cms="/g) || []).length, 36, 'textos editáveis marcados no HTML');
}

// Vitrine: busca sem acento, tamanho, disponibilidade e ordenação.
{
  const { normalizeText, sortSizes } = await import('../js/modules/catalog.js');
  const mk = (id, name, category, pricePix, allSizes, sizes, description = '') => ({
    id, name, category, pricePix, allSizes, sizes, soldOut: sizes.length === 0, description, section: 'colecao',
  });
  const items = [
    mk('a', 'Saia Midi Plissada', 'Saias', 129.9, ['P', 'M'], ['M']),
    mk('b', 'Vestido Longo', 'Vestidos', 189.9, ['G'], [], 'Viscose floral'),
    mk('c', 'Blusa Cetim', 'Blusas', 59.9, ['P', 'GG'], ['P', 'GG']),
  ];
  const cat = createCatalog({ products: items, filters: ['Todos', 'Blusas', 'Saias', 'Vestidos'] });
  const ids = () => cat.visibleProducts().map((p) => p.id).join('');
  assert.equal(normalizeText('  SAÍA Plissáda '), 'saia plissada', 'busca ignora acento e caixa');
  assert.deepEqual(sortSizes(['GG', '40', 'M', 'P', '38', 'XYZ', 'M']), ['P', 'M', 'GG', '38', '40', 'XYZ']);
  assert.deepEqual(cat.sizes, ['P', 'M', 'G', 'GG'], 'tamanhos em ordem de grade');
  assert.equal(ids(), 'acb', 'sem filtro: ordem da API, com as esgotadas no fim');
  assert.equal(cat.list('colecao').map((p) => p.id).join(''), 'acb', 'lançamentos: esgotadas no fim');
  cat.setQuery('saía');
  assert.equal(ids(), 'a', 'busca sem acento encontra pelo nome');
  cat.setQuery('floral');
  assert.equal(ids(), 'b', 'busca também na descrição');
  cat.setQuery('blusas cetim');
  assert.equal(ids(), 'c', 'várias palavras: todas precisam bater');
  cat.setQuery('');
  cat.setSize('P');
  assert.equal(ids(), 'ac', 'tamanho: peças que têm o tamanho');
  cat.setOnlyAvailable(true);
  assert.equal(ids(), 'c', 'tamanho + disponível: só com estoque naquele tamanho');
  cat.setSize('');
  assert.equal(ids(), 'ac', 'só disponíveis esconde esgotadas');
  assert.equal(cat.isRefined, true);
  cat.clearRefinements();
  assert.equal(cat.isRefined, false, 'limpar filtros volta ao padrão');
  cat.setSort('price_asc');
  assert.equal(ids(), 'cab', 'menor preço primeiro');
  cat.setSort('price_desc');
  assert.equal(ids(), 'acb', 'maior preço primeiro, esgotadas no fim');
  cat.setSort('hack');
  assert.equal(cat.sort, 'recent', 'ordem inválida volta ao padrão');
  cat.select('Saias');
  cat.setQuery('vestido');
  assert.equal(ids(), '', 'busca respeita a categoria escolhida');
  // "U", "Único" e "Tamanho único" viram uma opção só, sem mudar o valor enviado no pedido.
  const uni = createCatalog({
    products: [mk('u1', 'Um', 'X', 10, ['Único'], ['Único']), mk('u2', 'Dois', 'X', 10, ['Tamanho único'], ['Tamanho único'])],
    filters: ['Todos', 'X'],
  });
  assert.deepEqual(uni.sizes, ['Tamanho único'], 'filtro sem tamanho único duplicado');
  uni.setSize('Tamanho único');
  assert.equal(uni.visibleProducts().length, 2, 'filtro Tamanho único encontra as duas grafias');
  const { sizeText } = await import('../js/modules/catalog.js');
  assert.deepEqual([sizeText('Único'), sizeText('M')], ['Tamanho único (veste do 36 ao 42)', 'Tamanho M'], 'texto do tamanho');
  const both = adaptProduct({
    externalKey: 'v', name: 'V', pricePixCents: 1000,
    variants: [
      { size: 'Tamanho único', inStock: false, maxQuantity: 0 },
      { size: 'Único', inStock: true, maxQuantity: 1 },
    ],
  });
  assert.deepEqual(both.allSizes, ['Único'], 'mesma peça com as duas grafias mostra a que tem estoque');
  const { spotlightItems } = await import('../js/modules/spotlight.js');
  assert.equal(spotlightItems(items).map((p) => p.id).join(''), 'ac', 'vitrine: só peças disponíveis');
  assert.equal(spotlightItems([items[1]]).length, 1, 'vitrine: tudo esgotado ainda mostra as peças');
  assert.equal(spotlightItems(Array.from({ length: 12 }, () => items[0])).length, 8, 'vitrine: no máximo 8');
  const sectionOf = (section) => adaptProduct({ externalKey: 'v', name: 'V', pricePixCents: 1000, section }).section;
  assert.deepEqual(['DROP', 'COLECAO', 'ESTOQUE'].map(sectionOf), ['drop', 'colecao', 'estoque'], 'onde a peça aparece');
  const { hasSingleSize } = await import('../js/modules/product-view.js');
  assert.equal(hasSingleSize(both), true);
  assert.equal(hasSingleSize(items[0]), false, 'com grade de tamanhos a cliente escolhe');
  assert.doesNotMatch(html, /yampi\.io|vercel\.app/, 'a loja não aponta para os endereços antigos');
  assert.match(html, /id="catalogSearch"[^>]*type="search"|type="search"[^>]*id="catalogSearch"/, 'campo de busca na vitrine');
  assert.match(html, /<span class="sr-only">Buscar peças<\/span>/, 'busca com rótulo acessível');
  assert.match(main, /PAGE_SIZE = 12/, 'vitrine mostra 12 peças por vez');
}

{
  // Conta da cliente: mesmo visual do login do painel e checkout só com login.
  const login = await readFile('conta/login/index.html', 'utf8');
  const register = await readFile('conta/cadastro/index.html', 'utf8');
  const account = await readFile('js/pages/account.js', 'utf8');
  const checkoutJs = await readFile('js/pages/checkout.js', 'utf8');
  const checkoutHtml = await readFile('checkout/index.html', 'utf8');
  for (const [name, page] of [['login', login], ['cadastro', register]]) {
    assert.match(page, /href="\/css\/auth\.css"/, `${name} usa o visual do painel`);
    assert.match(page, /class="login-card"/, `${name} no cartão de login`);
    assert.match(page, /role="alert"/, `${name} anuncia erros`);
  }
  assert.match(account, /raw\.startsWith\('\/\/'\)/, 'next não aceita outro site');
  assert.match(checkoutJs, /\/conta\/login\/\?next=/, 'checkout manda para o login');
  assert.match(checkoutJs, /await requireAccount\(\)/, 'checkout confere a conta antes de tudo');
  assert.match(checkoutJs, /\/api\/v1\/checkout\/coupon/, 'checkout confere cupom no servidor');
  assert.match(checkoutHtml, /id="coupon-code"/, 'campo de cupom no checkout');
}

{
  // Favoritos e acompanhamento do pedido
  const { createFavorites, loginUrl } = await import('../js/modules/favorites.js');
  assert.equal(loginUrl({ pathname: '/', search: '?peca=x' }), '/conta/login/?next=%2F%3Fpeca%3Dx');
  const calls = [];
  const fake = async (url, opts = {}) => {
    calls.push([opts.method || 'GET', url]);
    if (!opts.method) return { ok: true, status: 200, json: async () => ({ success: true, data: { keys: ['a'] } }) };
    if (url.endsWith('/erro')) return { ok: false, status: 500, json: async () => ({ success: false }) };
    return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
  };
  const guest = createFavorites({ fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ success: false }) }) });
  assert.equal(await guest.load(), false);
  assert.equal((await guest.toggle('a')).needLogin, true, 'sem login pede login');
  const fav = createFavorites({ fetchImpl: fake });
  assert.equal(await fav.load(), true);
  assert.ok(fav.has('a'));
  assert.equal((await fav.toggle('b')).favorite, true);
  assert.deepEqual(calls.at(-1), ['PUT', '/api/v1/store/me/favorites/b']);
  await fav.toggle('a');
  assert.deepEqual(calls.at(-1), ['DELETE', '/api/v1/store/me/favorites/a']);
  const failed = await fav.toggle('erro');
  assert.equal(failed.ok, false);
  assert.equal(fav.has('erro'), false, 'falha desfaz o coração');
  const view = await readFile('js/modules/product-view.js', 'utf8');
  assert.match(view, /data-fav="/, 'card tem coração');
  const favPage = await readFile('conta/favoritos/index.html', 'utf8');
  assert.match(favPage, /src="\/js\/pages\/favorites\.js"/, 'página de favoritos carrega o script');
  const accountJs = await readFile('js/pages/account.js', 'utf8');
  assert.match(accountJs, /order-timeline/, 'pedido mostra o histórico');
  assert.match(accountJs, /trackingCode/, 'pedido mostra o rastreio');
  const home = await readFile('index.html', 'utf8');
  assert.match(home, /href="\/conta\/favoritos\/"/, 'menu da conta leva aos favoritos');
}

{
  // Relatórios no painel
  const dash = await readFile('admin/dashboard.js', 'utf8');
  assert.match(dash, /id: 'reports'[\s\S]*?perm: 'reports:read'/, 'tela de relatórios exige permissão');
  assert.match(dash, /\/api\/v1\/admin\/dashboard\/reports\?/, 'relatório usa a API do período');
  assert.match(dash, /can\('reports:export'\)/, 'planilha só para quem pode exportar');
}

{
  // Frete etapa 1: CEP automático, entrega no pedido e tela Entregas
  const co = await readFile('js/pages/checkout.js', 'utf8');
  const coHtml = await readFile('checkout/index.html', 'utf8');
  assert.match(co, /\/api\/v1\/public\/cep\//, 'checkout consulta o CEP no servidor');
  assert.match(coHtml, /id="cep-status"[^>]*role="status"/, 'resultado do CEP é anunciado');
  assert.match(coHtml, /inputmode="numeric"/, 'teclado numérico para o CEP');
  const acc = await readFile('js/pages/account.js', 'utf8');
  assert.match(acc, /Movimentações da entrega/, 'cliente vê as movimentações');
  const dash = await readFile('admin/dashboard.js', 'utf8');
  assert.match(dash, /id: 'deliveries'[\s\S]*?perm: 'deliveries:read'/, 'tela Entregas exige permissão');
  assert.match(dash, /can\('deliveries:write'\)/, 'só quem pode altera a entrega');
}

{
  // Frete Melhor Envio + Correios: cotação no servidor, escolha obrigatória e etiqueta só com confirmação
  const co = await readFile('js/pages/checkout.js', 'utf8');
  assert.match(co, /\/api\/v1\/checkout\/shipping-quotes/, 'checkout cota o frete no servidor');
  assert.match(co, /!isPickup\(\) && quoting/, 'checkout não fecha o pedido com a cotação em andamento');
  assert.match(co, /shippingQuoteId/, 'pedido envia a cotação escolhida');
  assert.doesNotMatch(co, /shippingCents\s*:/, 'checkout não envia valor de frete');
  const payHtml = await readFile('checkout/index.html', 'utf8');
  assert.match(payHtml, /id="pay-form"/, 'checkout gera o Pix com o documento de quem paga');
  assert.doesNotMatch(co + payHtml + (await readFile('admin/dashboard.js', 'utf8')), /asaas/i, 'só existe Pix pelo Mercado Pago');
  assert.doesNotMatch(co, /amountCents\s*:/, 'checkout não envia valor do pagamento');
  assert.doesNotMatch(co + payHtml, /ACCESS_TOKEN|access_token|aact_|APP_USR/, 'nenhuma credencial de pagamento no checkout');
  assert.doesNotMatch(co, /MELHORENVIO_|CORREIOS_/, 'nenhuma credencial no navegador');
  const dash = await readFile('admin/dashboard.js', 'utf8');
  assert.match(dash, /confirmPriceCents/, 'compra de etiqueta exige o valor confirmado');
  assert.match(dash, /can\('shipping:labels'\)/, 'só quem pode compra etiqueta');
  assert.match(dash, /\/api\/v1\/admin\/shipping\/settings/, 'central de configurações de frete no painel');
  assert.match(dash, /perm: 'shipping:integrations'/, 'configurações de frete só para quem tem permissão');
  assert.match(dash, /type="password" autocomplete="new-password"/, 'credenciais de frete em campo de senha, sem valor preenchido');
}

// Vídeos (/galeria/): página à parte, aberta pelo menu da loja, sem citar a rede de origem.
{
  const page = await readFile('galeria/index.html', 'utf8');
  const script = await readFile('js/pages/gallery.js', 'utf8');
  const home = await readFile('index.html', 'utf8');
  assert.match(page, /name="robots" content="noindex"/, 'a galeria não entra na busca do Google');
  assert.equal(home.match(/<a href="\/galeria\/"/g)?.length, 2, 'link da galeria no menu do computador e no do celular');
  assert.doesNotMatch(script, /_blank|video\.url\)\}"/, 'a cliente assiste sem sair da MYLLER: nenhum botão leva para a outra rede');
  assert.doesNotMatch(page.replace(/<!--[\s\S]*?-->/g, ''), /TikTok|Instagram|<iframe|embed\.js/i, 'nada das redes antes de o vídeo aparecer');
  assert.doesNotMatch(script, /(?:fail|noticeHtml)\([^)]*(?:TikTok|Instagram)/, 'mensagens para a cliente não citam a rede');
  assert.doesNotMatch(script, /instagram/i, 'galeria só com TikTok');
  assert.match(script, /e\.origin !== TIKTOK_ORIGIN/, 'só aceita mensagens do player oficial');
}

const audit = spawnSync(process.execPath, ['scripts/audit-source.mjs', 'index.html'], {
  encoding: 'utf8',
});
assert.equal(audit.status, 0, `preflight falhou:\n${audit.stdout}\n${audit.stderr}`);
console.log('MYLLER quality tests: PASS');
