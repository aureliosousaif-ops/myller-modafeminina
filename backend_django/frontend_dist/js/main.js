import { CONFIG } from './config.js?v=b0f1048ea4';
import { ALL_FILTER, fetchCatalog } from './modules/catalog-api.js?v=7f89536cdc';
import { store } from './modules/storage.js?v=253307ea73';
import { waLink } from './modules/whatsapp.js?v=af413551b0';
import { createProductView, hasSingleSize, notifyLink } from './modules/product-view.js?v=67b34df374';
import { createCart } from './modules/cart.js?v=8453a5a10b';
import { initNewsletter } from './modules/newsletter.js?v=fdfbe28e03';
import { ONE_SIZE_FIT, createCatalog, isOneSize, sizeLabel, sizeText } from './modules/catalog.js?v=8cf8d0588b';
import { createSpotlight } from './modules/spotlight.js?v=0d11899820';
import { createOverlayController } from './modules/overlays.js?v=cb2c8a94a7';
import { createFavorites, loginUrl, paintFavoriteButtons } from './modules/favorites.js?v=60f0060d4c';

/* =========================================================
   MYLLER — script
   1. Dados  2. Config  3. Utilitários  4. Overlays
   5. Header/scrollspy  6. Produtos  7. Filtros  8. Modal
   9. Sacola  10. Newsletter  11. Reveal  12. Extras  13. Init
   ========================================================= */
(function () {
  'use strict';

  /* ---------- 3. UTILITÁRIOS ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const BRL = (n) =>
    new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n);
  const esc = (s) =>
    String(s).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  // Catálogo oficial: preenchido pela API Django (nenhum produto fixo no código).
  const PRODUCTS = [];
  const FILTERS = [ALL_FILTER];
  const catalogState = { status: 'loading' };
  const byId = (id) => PRODUCTS.find((p) => p.id === id);
  const isReduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const productView = createProductView({ formatCurrency: BRL, escape: esc });
  const catalog = createCatalog({ products: PRODUCTS, filters: FILTERS });

  /* Toast */
  let toastTimer;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-show'), 2600);
  }

  /* ---------- 4. OVERLAYS (menu, sacola, modal) ---------- */
  const { openLayer, closeLayer, closeAllLayers } = createOverlayController({
    document,
    window,
    menuButton: $('#burger'),
    menuLayer: $('#menuLayer'),
  });

  /* ---------- 5. HEADER, SCROLLSPY, ÂNCORAS ---------- */
  const header = $('#header');
  const navLinks = $$('[data-nav]');
  let spyCurrent = 'home',
    atBottom = false;

  function setActive(id) {
    navLinks.forEach((a) => {
      const on = a.getAttribute('href') === '#' + id;
      a.classList.toggle('is-active', on);
      if (on) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    });
  }
  function initScrollspy() {
    if (!('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((en) => {
          if (en.isIntersecting) {
            spyCurrent = en.target.id;
            if (!atBottom) setActive(spyCurrent);
          }
        });
      },
      { rootMargin: '-40% 0px -55% 0px' },
    );
    ['home', 'novidades', 'colecoes', 'categorias', 'sobre', 'contato'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    });
    setActive('home');
  }

  let ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      const y = window.scrollY || window.pageYOffset;
      header.classList.toggle('is-scrolled', y > 20);
      $('#toTop').classList.toggle('is-visible', y > 400);
      const bottom = window.innerHeight + y >= document.documentElement.scrollHeight - 3 && y > 200;
      if (bottom !== atBottom) {
        atBottom = bottom;
        setActive(bottom ? 'contato' : spyCurrent);
      }
    });
  }
  window.addEventListener('scroll', onScroll, { passive: true });

  /* Âncoras com rolagem suave (e menu/overlays fechando antes) */
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (!a) return;
    const href = a.getAttribute('href');
    if (href === '#' || a.hasAttribute('data-placeholder')) {
      e.preventDefault();
      if (a.hasAttribute('data-placeholder')) toast('Política de trocas e devoluções em breve.');
      return;
    }
    const target = document.getElementById(href.slice(1));
    if (!target) return;
    e.preventDefault();
    if (a.dataset.filter) setFilter(a.dataset.filter);
    closeAllLayers();
    const behavior = isReduced() ? 'auto' : 'smooth';
    requestAnimationFrame(() => {
      if (href === '#home') window.scrollTo({ top: 0, behavior });
      else target.scrollIntoView({ behavior, block: 'start' });
    });
    try {
      history.replaceState(null, '', href);
    } catch {
      // History replacement is optional in restricted browsing contexts.
    }
  });

  $('#burger').addEventListener('click', () => openLayer($('#menuLayer')));
  $('#toTop').addEventListener('click', () =>
    window.scrollTo({ top: 0, behavior: isReduced() ? 'auto' : 'smooth' }),
  );

  /* ---------- 6. PRODUTOS ---------- */
  function toggleSection(id, visible) {
    const section = document.getElementById(id);
    if (section) section.hidden = !visible;
    $$(`a[href="#${id}"]`).forEach((a) => {
      const item = a.closest('li') || a;
      item.hidden = !visible;
    });
  }
  function renderDrop() {
    const list = catalog.list('drop');
    $('#dropTrack').innerHTML = list.map((p, i) => productView.card(p, i, 'drop')).join('');
    toggleSection('novidades', catalogState.status !== 'ready' || list.length > 0);
  }
  const spotlight = createSpotlight({
    root: $('#spotlight'),
    view: productView,
    isReduced,
    onChange: () => paintFavorites(),
  });
  function renderCollection() {
    const list = catalog.list('colecao');
    spotlight.render(list);
    toggleSection('colecoes', catalogState.status !== 'ready' || list.length > 0);
  }

  /* Favoritos (coração): salvos na conta da cliente */
  const favorites = createFavorites();
  const paintFavorites = () => paintFavoriteButtons(favorites);
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-fav]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    if (!favorites.logged) {
      globalThis.location.assign(loginUrl());
      return;
    }
    btn.disabled = true;
    const result = await favorites.toggle(btn.dataset.fav);
    btn.disabled = false;
    if (result.needLogin) {
      globalThis.location.assign(loginUrl());
      return;
    }
    paintFavorites();
    if (!result.ok) globalThis.alert(result.message);
  }, true);

  /* delegação: abrir modal pelo card / botão "Adicionar à sacola" */
  document.addEventListener('click', (e) => {
    const open = e.target.closest('[data-open]');
    if (open) {
      openModal(open.dataset.open);
      return;
    }
    const quick = e.target.closest('[data-quick]');
    if (quick) openModal(quick.dataset.quick, { hint: true }); // tamanho é obrigatório → abre o modal
  });

  /* Carrossel: setas */
  function initCarousel() {
    const track = $('#dropTrack');
    const step = (dir) =>
      track.scrollBy({
        left: dir * track.clientWidth * 0.8,
        behavior: isReduced() ? 'auto' : 'smooth',
      });
    $('#dropPrev').addEventListener('click', () => step(-1));
    $('#dropNext').addEventListener('click', () => step(1));
  }

  /* ---------- 7. FILTROS ---------- */
  let swapTimer;
  const PAGE_SIZE = 12;
  let shownCount = PAGE_SIZE;
  function buildFilters() {
    $('#filters').hidden = FILTERS.length <= 1;
    $('#catalogTools').hidden = PRODUCTS.length === 0;
    const sizes = catalog.sizes;
    if (catalog.size && !sizes.includes(catalog.size)) catalog.setSize('');
    $('#catalogSize').innerHTML =
      '<option value="">Tamanho</option>' +
      sizes.map((t) => `<option value="${esc(t)}">${esc(isOneSize(t) ? t : `Tamanho ${t}`)}</option>`).join('');
    $('#catalogSize').value = catalog.size;
    $('#catalogSize').closest('label').hidden = sizes.length === 0;
    $('#filters').innerHTML = FILTERS.map(
      (f) =>
        `<button type="button" class="pill" data-filter-btn="${esc(f)}" aria-pressed="${f === catalog.filter}">${esc(f)}</button>`,
    ).join('');
    $('#footerCats').innerHTML = FILTERS.slice(1)
      .map((f) => `<li><a href="#categorias" data-filter="${esc(f)}">${esc(f)}</a></li>`)
      .join('');
  }
  function renderGrid() {
    const grid = $('#productGrid');
    const list = catalog.visibleProducts();
    const currentFilter = catalog.filter;
    if (catalogState.status === 'loading') {
      grid.setAttribute('aria-busy', 'true');
      grid.innerHTML = Array.from({ length: 4 }, () => '<div class="card card--skeleton" aria-hidden="true"><div class="card__media"></div><div class="card__body"><span></span><span></span><span></span></div></div>').join('');
      $('#resultsInfo').textContent = 'Carregando peças…';
      return;
    }
    grid.removeAttribute('aria-busy');
    if (catalogState.status === 'error') {
      grid.innerHTML = `<div class="empty" role="alert"><svg class="ico" aria-hidden="true"><use href="#i-hanger"/></svg>
      <h3>Não foi possível carregar as peças</h3>
      <p>Verifique sua conexão e tente novamente. Se preferir, fale com a gente pelo WhatsApp.</p>
      <div class="empty__actions"><button type="button" class="btn btn--primary" data-catalog-retry>Tentar novamente</button>
      <a class="btn btn--ghost" href="${waLink('Olá! Quero ver as peças disponíveis na MYLLER.')}" target="_blank" rel="noopener noreferrer">WhatsApp</a></div></div>`;
      $('#resultsInfo').textContent = 'Catálogo indisponível no momento.';
      return;
    }
    if (!PRODUCTS.length) {
      const msg = 'Olá! Gostaria de ser avisada quando chegarem novidades na MYLLER.';
      grid.innerHTML = `<div class="empty"><svg class="ico" aria-hidden="true"><use href="#i-hanger"/></svg>
      <h3>Nova coleção em preparação</h3>
      <p>Estamos selecionando as próximas peças. Quer ser avisada quando chegarem?</p>
      <a class="btn btn--primary" href="${waLink(msg)}" target="_blank" rel="noopener noreferrer"><svg class="ico ico--fill" aria-hidden="true"><use href="#i-wa"/></svg>Avise-me pelo WhatsApp</a></div>`;
      $('#resultsInfo').textContent = 'Nenhuma peça disponível no momento.';
      return;
    }
    if (!list.length && catalog.isRefined) {
      const msg = catalog.query
        ? `Olá! Procurei por "${catalog.query}" na loja e não encontrei. Vocês têm algo parecido?`
        : 'Olá! Não encontrei o que procurava na loja. Podem me ajudar?';
      grid.innerHTML = `<div class="empty"><svg class="ico" aria-hidden="true"><use href="#i-search"/></svg>
      <h3>Nenhuma peça encontrada</h3>
      <p>${catalog.query ? `Não achamos peças para “${esc(catalog.query)}”` : 'Nenhuma peça combina com esses filtros'}${currentFilter === ALL_FILTER ? '' : ` em ${esc(currentFilter)}`}. Tente outra palavra ou limpe os filtros.</p>
      <div class="empty__actions"><button type="button" class="btn btn--primary" data-catalog-clear>Limpar filtros</button>
      <a class="btn btn--ghost" href="${waLink(msg)}" target="_blank" rel="noopener noreferrer">Perguntar no WhatsApp</a></div></div>`;
      $('#resultsInfo').textContent = 'Nenhuma peça encontrada.';
      $('#catalogMore').hidden = true;
      return;
    }
    if (!list.length) {
      const msg = `Olá! Gostaria de ser avisada quando chegarem novidades em ${currentFilter} na MYLLER.`;
      grid.innerHTML = `<div class="empty reveal"><svg class="ico" aria-hidden="true"><use href="#i-hanger"/></svg>
      <h3>Novidades chegando em breve ✨</h3>
      <p>Ainda não temos peças em ${esc(currentFilter)}, mas logo teremos novidades.</p>
      <a class="btn btn--primary" href="${waLink(msg)}" target="_blank" rel="noopener noreferrer"><svg class="ico ico--fill" aria-hidden="true"><use href="#i-wa"/></svg>Avise-me pelo WhatsApp</a></div>`;
      $('#resultsInfo').textContent = 'Nenhuma peça nesta categoria por enquanto.';
      $('#catalogMore').hidden = true;
    } else {
      const shown = list.slice(0, shownCount);
      grid.innerHTML = shown.map((p, i) => productView.card(p, i)).join('');
      const where = currentFilter === ALL_FILTER ? 'todas as categorias' : currentFilter;
      const total = `${list.length} ${list.length === 1 ? 'peça' : 'peças'}`;
      $('#resultsInfo').textContent =
        (catalog.query ? `${total} para “${catalog.query}” em ${where}` : `${total} em ${where}`) +
        (shown.length < list.length ? ` · mostrando ${shown.length}` : '');
      const rest = list.length - shown.length;
      $('#catalogMore').hidden = rest <= 0;
      $('#catalogMoreText').textContent = rest === 1 ? 'Ver mais 1 peça' : `Ver mais ${rest} peças`;
      $('#catalogMoreBar').style.width = `${Math.round((shown.length / list.length) * 100)}%`;
    }
    observeReveals(grid);
  }
  function setFilter(cat) {
    if (!catalog.filters.includes(cat)) return;
    const changed = cat !== catalog.filter;
    catalog.select(cat);
    const bar = $('#filters');
    $$('.pill', bar).forEach((b) => {
      const on = b.dataset.filterBtn === catalog.filter;
      b.setAttribute('aria-pressed', String(on));
      if (on)
        bar.scrollTo({
          left: b.offsetLeft - (bar.clientWidth - b.offsetWidth) / 2,
          behavior: isReduced() ? 'auto' : 'smooth',
        });
    });
    if (!changed) return;
    refreshGrid({ animate: true });
  }
  /** Setas do carrossel de peças: andam uma "tela" de peças e somem nas pontas.
      `moreBox`/`moreBtn` (opcionais): "Ver mais peças", acionado pela seta no fim da faixa. */
  function initCardCarousel(box, moreBox, moreBtn) {
    const grid = $('.grid', box);
    const prev = $('.carousel__arrow--prev', box);
    const next = $('.carousel__arrow--next', box);
    const more = () => !!moreBox && !moreBox.hidden;
    const update = () => {
      const max = grid.scrollWidth - grid.clientWidth;
      const atEnd = grid.scrollLeft >= max - 4;
      box.classList.toggle('is-static', max <= 4 && !more());
      prev.disabled = grid.scrollLeft <= 4;
      next.disabled = atEnd && !more();
    };
    const step = (dir) => {
      const max = grid.scrollWidth - grid.clientWidth;
      if (dir > 0 && grid.scrollLeft >= max - 4 && more()) {
        moreBtn.click(); // fim da faixa: traz mais peças
        return;
      }
      grid.scrollBy({ left: dir * grid.clientWidth * 0.9, behavior: isReduced() ? 'auto' : 'smooth' });
    };
    prev.addEventListener('click', () => step(-1));
    next.addEventListener('click', () => step(1));
    grid.addEventListener('scroll', update, { passive: true });
    grid.addEventListener('keydown', (e) => {
      if (e.target !== grid) return;
      if (e.key === 'ArrowRight') step(1);
      else if (e.key === 'ArrowLeft') step(-1);
    });
    globalThis.addEventListener('resize', update, { passive: true });
    new globalThis.MutationObserver(update).observe(grid, { childList: true });
    if (moreBox) new globalThis.MutationObserver(update).observe(moreBox, { attributes: true });
    update();
  }
  /** Redesenha a grade voltando à primeira página de resultados. */
  function refreshGrid({ animate = false } = {}) {
    shownCount = PAGE_SIZE;
    const grid = $('#productGrid');
    grid.scrollTo({ left: 0 });
    clearTimeout(swapTimer);
    if (!animate || isReduced()) {
      grid.classList.remove('is-swapping');
      renderGrid();
      return;
    }
    grid.classList.add('is-swapping'); // fade out → troca → fade in
    swapTimer = setTimeout(() => {
      renderGrid();
      grid.classList.remove('is-swapping');
    }, 300);
  }
  $('#filters').addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter-btn]');
    if (b) setFilter(b.dataset.filterBtn);
  });
  let searchTimer;
  $('#catalogSearch').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      catalog.setQuery(e.target.value.trim());
      refreshGrid();
    }, 200);
  });
  $('#catalogTools').addEventListener('submit', (e) => {
    e.preventDefault(); // Enter no celular: aplica na hora e fecha o teclado
    clearTimeout(searchTimer);
    catalog.setQuery($('#catalogSearch').value.trim());
    refreshGrid();
    $('#catalogSearch').blur();
  });
  $('#catalogSize').addEventListener('change', (e) => {
    catalog.setSize(e.target.value);
    refreshGrid({ animate: true });
  });
  $('#catalogSort').addEventListener('change', (e) => {
    catalog.setSort(e.target.value);
    refreshGrid({ animate: true });
  });
  $('#catalogAvailable').addEventListener('change', (e) => {
    catalog.setOnlyAvailable(e.target.checked);
    refreshGrid({ animate: true });
  });
  $('#catalogMoreBtn').addEventListener('click', () => {
    const before = shownCount;
    shownCount += PAGE_SIZE;
    renderGrid();
    // Leva o foco (e a faixa) para a primeira peça nova (teclado e leitor de tela).
    const first = $$('#productGrid .card')[before];
    first?.querySelector('a, button')?.focus({ preventScroll: true });
    first?.scrollIntoView({ behavior: isReduced() ? 'auto' : 'smooth', block: 'nearest', inline: 'start' });
  });
  initCardCarousel($('#productCarousel'), $('#catalogMore'), $('#catalogMoreBtn'));
  $('#productGrid').addEventListener('click', (e) => {
    if (!e.target.closest('[data-catalog-clear]')) return;
    catalog.clearRefinements();
    $('#catalogSearch').value = '';
    $('#catalogSize').value = '';
    $('#catalogAvailable').checked = false;
    refreshGrid();
    $('#catalogSearch').focus();
  });

  /* ---------- 8. MODAL DE VISUALIZAÇÃO RÁPIDA ---------- */
  const modalLayer = $('#modalLayer');
  const qvContent = $('#qvContent');
  const modal = { product: null, size: null, qty: 1 };

  function modalWaText() {
    const p = modal.product;
    return (
      'Olá! Tenho interesse nesta peça da MYLLER:\n\n' +
      '• Peça: ' +
      p.name +
      '\n' +
      '• ' +
      (modal.size ? sizeText(modal.size) : 'Tamanho a definir') +
      '\n' +
      '• Quantidade: ' +
      modal.qty +
      '\n' +
      '• Valor no Pix: ' +
      BRL(p.pricePix) +
      (modal.qty > 1 ? ' cada (total ' + BRL(p.pricePix * modal.qty) + ')' : '')
    );
  }
  function updateModalLinks() {
    const a = $('#qvWa');
    if (a) a.href = waLink(modalWaText());
    const out = $('#qvQty');
    if (out) out.textContent = modal.qty;
    const minus = $('[data-qv="minus"]');
    if (minus) minus.disabled = modal.qty <= 1;
  }
  function qvMessage(msg, isError) {
    const w = $('#qvWarn');
    w.textContent = msg;
    w.hidden = false;
    w.setAttribute('role', isError ? 'alert' : 'status');
    w.classList.toggle('is-error', !!isError);
    if (isError) {
      [w, $('.sizes', qvContent)].forEach((el) => {
        el.classList.remove('shake');
        void el.offsetWidth;
        el.classList.add('shake');
      });
      const first = $('.sizes input:not(:disabled)', qvContent);
      if (first) first.focus({ preventScroll: true });
      // O botão de compra fica fixo: traz os tamanhos para a vista.
      $('.qv fieldset').scrollIntoView({ behavior: isReduced() ? 'auto' : 'smooth', block: 'center' });
    }
  }
  function openModal(id, opts) {
    const p = byId(id);
    if (!p) return;
    modal.product = p;
    modal.size = hasSingleSize(p) ? p.sizes[0] : null;
    modal.qty = 1;
    qvContent.innerHTML = `
    <div class="qv__media">${productView.media(p, PRODUCTS.indexOf(p), true)}</div>
    <div class="qv__info">
      <p class="card__cat">${esc(p.category)}</p>
      <div class="qv__head"><h2 class="qv__title" id="qvTitle">${esc(p.name)}</h2>${productView.favButton(p, ' qv__fav')}</div>
      ${productView.price(p)}
      <p class="qv__desc">${esc(p.description || '')}</p>
      <fieldset>
        <legend>Tamanho</legend>
        <div class="sizes">
          ${(p.allSizes || p.sizes).map((s) => { const off = !p.sizes.includes(s); return `<label class="size${off ? ' is-off' : ''}"><input type="radio" name="size" value="${esc(s)}"${off ? ' disabled' : ''}${s === modal.size ? ' checked' : ''}><span>${esc(sizeLabel(s))}</span>${off ? '<span class="sr-only"> (esgotado)</span>' : ''}</label>`; }).join('')}
        </div>
        ${(p.allSizes || p.sizes).some(isOneSize) ? `<p class="size-fit">${ONE_SIZE_FIT}</p>` : ''}
      </fieldset>
      <p class="qv__warn" id="qvWarn" role="status" hidden></p>
      ${p.soldOut ? `<p class="qv__soldout">Esgotado no momento.</p>
      <div class="qv__buy"><a class="btn btn--primary" id="qvNotify" href="${esc(notifyLink(p))}" target="_blank" rel="noopener noreferrer"><svg class="ico ico--fill" aria-hidden="true"><use href="#i-wa"/></svg>Avise-me quando chegar</a></div>` : `<div class="qv__row"><span id="qvQtyLabel">Quantidade</span>
        <div class="qty" role="group" aria-labelledby="qvQtyLabel">
          <button type="button" data-qv="minus" aria-label="Diminuir quantidade">−</button>
          <output id="qvQty" aria-live="polite">1</output>
          <button type="button" data-qv="plus" aria-label="Aumentar quantidade">+</button>
        </div>
      </div>
      <div class="qv__buy"><button type="button" class="btn btn--primary" data-qv="add">Adicionar à sacola</button></div>
      <a class="btn btn--ghost" id="qvWa" href="#contato" target="_blank" rel="noopener noreferrer"><svg class="ico ico--fill" aria-hidden="true"><use href="#i-wa"/></svg>Comprar pelo WhatsApp</a>`}
    </div>`;
    updateModalLinks();
    paintFavorites();
    if (opts && opts.hint && !modal.size) qvMessage('Escolha o tamanho para adicionar à sacola.', false);
    openLayer(modalLayer, p.soldOut ? '#qvNotify' : '.sizes input:not(:disabled)');
  }
  qvContent.addEventListener('change', (e) => {
    if (e.target.name === 'size') {
      modal.size = e.target.value;
      const w = $('#qvWarn');
      w.hidden = true;
      w.textContent = '';
      updateModalLinks();
    }
  });
  qvContent.addEventListener('click', (e) => {
    const wa = e.target.closest('#qvWa');
    if (wa) {
      if (!modal.size) {
        e.preventDefault();
        qvMessage('Selecione um tamanho para continuar.', true);
      }
      return;
    }
    const btn = e.target.closest('[data-qv]');
    if (!btn) return;
    const act = btn.dataset.qv;
    if (act === 'minus') {
      modal.qty = Math.max(1, modal.qty - 1);
      updateModalLinks();
    }
    if (act === 'plus') {
      modal.qty = Math.min(modal.size ? cart.limit(modal.product.id, modal.size) : 10, modal.qty + 1);
      updateModalLinks();
    }
    if (act === 'add') {
      if (!modal.size) {
        qvMessage('Selecione um tamanho para continuar.', true);
        return;
      }
      addToCart(modal.product.id, modal.size, modal.qty);
      closeLayer(modalLayer);
    }
  });

  /* ---------- 9. SACOLA ---------- */
  const cart = createCart({ products: PRODUCTS, storage: store, storageKey: CONFIG.cartKey });

  function addToCart(id, size, qty) {
    if (!cart.add(id, size, qty)) return;
    renderCart();
    const badge = $('#cartCount');
    badge.classList.remove('bump');
    void badge.offsetWidth;
    badge.classList.add('bump');
    toast('Peça adicionada à sacola');
  }
  function renderCart() {
    const items = cart.items;
    const count = cart.count();
    const btn = $('#cartBtn');
    $('#cartCount').textContent = count > 99 ? '99+' : count;
    btn.classList.toggle('has-items', count > 0);
    btn.setAttribute(
      'aria-label',
      count ? `Abrir sacola, ${count} ${count === 1 ? 'item' : 'itens'}` : 'Abrir sacola, vazia',
    );
    $('#cartSub').textContent = count ? `(${count} ${count === 1 ? 'item' : 'itens'})` : '';

    const body = $('#cartBody'),
      foot = $('#cartFoot');
    if (!items.length) {
      foot.hidden = true;
      body.innerHTML = `<div class="cart-empty"><svg class="ico" aria-hidden="true"><use href="#i-bag"/></svg>
      <h3>Sua sacola está vazia</h3><p>Que tal dar uma olhadinha nas nossas peças? Tem muita novidade linda por aqui.</p>
      <a class="btn btn--primary" href="#categorias">Ver peças</a></div>`;
      return;
    }
    foot.hidden = false;
    body.innerHTML =
      '<ul class="cart-list">' +
      items
        .map((i) => {
          const p = byId(i.id);
          return `<li class="cart-item" data-id="${esc(i.id)}" data-size="${esc(i.size)}">
      <div class="cart-item__thumb">${productView.cartThumbnail(p)}</div>
      <div>
        <p class="cart-item__name">${esc(p.name)}</p>
        <p class="cart-item__meta">${esc(sizeText(i.size))}</p>
        <p class="cart-item__price">${BRL(p.pricePix * i.qty)} <span class="cart-item__price-note">no Pix</span></p>
        <div class="qty" role="group" aria-label="Quantidade de ${esc(p.name)}, ${esc(sizeText(i.size))}">
          <button type="button" data-cart="minus" aria-label="Diminuir quantidade" ${i.qty <= 1 ? 'disabled' : ''}>−</button>
          <output>${i.qty}</output>
          <button type="button" data-cart="plus" aria-label="Aumentar quantidade">+</button>
        </div>
      </div>
      <button type="button" class="remove" data-cart="remove" aria-label="Remover ${esc(p.name)}, ${esc(sizeText(i.size))}, da sacola"><svg class="ico" aria-hidden="true"><use href="#i-trash"/></svg></button>
    </li>`;
        })
        .join('') +
      '</ul>';
    $('#cartTotal').textContent = BRL(cart.total());

    const lines = items.map((i, n) => {
      const p = byId(i.id);
      return `${n + 1}. ${p.name} — ${sizeText(i.size)} — ${i.qty}x — ${BRL(p.pricePix * i.qty)}`;
    });
    const msg =
      'Olá! Gostaria de finalizar meu pedido na MYLLER:\n\n' +
      lines.join('\n') +
      '\n\nTotal no Pix: ' +
      BRL(cart.total()) +
      '\n\nPode me passar o valor do frete? Obrigada!';
    $('#checkoutBtn').href = waLink(msg);
  }
  $('#cartBody').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cart]');
    if (!b) return;
    const li = b.closest('.cart-item');
    const act = b.dataset.cart;
    const id = li.dataset.id;
    const size = li.dataset.size;
    if (act === 'plus') cart.change(id, size, 1);
    if (act === 'minus') cart.change(id, size, -1);
    if (act === 'remove') cart.remove(id, size);
    renderCart();
    if (act === 'remove') {
      const next = $('.remove', $('#cartBody')) || $('#cartBody a.btn');
      if (next) next.focus({ preventScroll: true });
    }
  });
  $('#cartBtn').addEventListener('click', () => openLayer($('#cartLayer')));

  /* ---------- 10. NEWSLETTER ---------- */
  initNewsletter({
    form: $('#nlForm'),
    input: $('#nlEmail'),
    message: $('#nlMsg'),
    endpoint: CONFIG.newsletterEndpoint,
    createWhatsAppLink: waLink,
  });

  /* ---------- 11. REVEAL ON SCROLL ---------- */
  let revealIO = null;
  function observeReveals(root) {
    const els = $$('.reveal:not(.is-visible)', root || document);
    if (!els.length) return;
    if (!('IntersectionObserver' in window)) {
      els.forEach((el) => el.classList.add('is-visible'));
      return;
    }
    if (!revealIO) {
      revealIO = new IntersectionObserver(
        (entries) => {
          entries.forEach((en) => {
            if (en.isIntersecting) {
              en.target.classList.add('is-visible');
              revealIO.unobserve(en.target);
            } // anima só uma vez
          });
        },
        { threshold: 0.12, rootMargin: '0px 0px -6% 0px' },
      );
    }
    els.forEach((el) => revealIO.observe(el));
  }

  /* ---------- 12. EXTRAS ---------- */
  /* Links de WhatsApp com a mensagem padrão (codificada) */
  $$('a[data-wa]').forEach((a) => {
    a.href = waLink(a.dataset.waMessage || CONFIG.defaultMsg);
  });
  $$('a[data-wa-policy]').forEach((a) => {
    a.href = waLink(CONFIG.policyMsg);
  });

  /* ---------- 12b. CONTA DO CLIENTE (navbar) ---------- */
  function initAccountMenu() {
    const btn = $('#accountBtn');
    const dd = $('#accountDropdown');
    const guest = dd?.querySelector('[data-account-guest]');
    const auth = dd?.querySelector('[data-account-auth]');
    const logoutBtn = $('#accountLogoutBtn');
    if (!btn || !dd) return;

    const close = () => { dd.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    const open = () => { dd.hidden = false; btn.setAttribute('aria-expanded', 'true'); };
    btn.addEventListener('click', (e) => { e.preventDefault(); dd.hidden ? open() : close(); });
    document.addEventListener('click', (e) => { if (!dd.hidden && !e.target.closest('#accountMenu')) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

    async function refresh() {
      try {
        const res = await fetch('/api/v1/store/auth/me', { credentials: 'include' });
        const data = await res.json().catch(() => null);
        const logged = !!(res.ok && data?.success && data?.data?.customer);
        if (guest) guest.hidden = logged;
        if (auth) auth.hidden = !logged;
        initAdminNavLink();
      } catch {
        if (guest) guest.hidden = false;
        if (auth) auth.hidden = true;
      }
    }

    logoutBtn?.addEventListener('click', async () => {
      try {
        await fetch('/api/v1/store/auth/logout', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' } });
      } catch {}
      close();
      refresh();
      initAdminNavLink();
    });

    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  }

  /* ---------- 13. ADMIN NAV LINK (visibilidade confirmada pelo backend) ---------- */
  async function initAdminNavLink() {
    const links = $$('[data-admin-link]');
    if (!links.length) return;
    try {
      const res = await fetch('/api/v1/admin/auth/me', { credentials: 'include' });
      const data = await res.json().catch(() => null);
      const admin = data?.data?.admin;
      // Visibilidade confirmada pelo backend (sessão + permissão calculada no servidor)
      // Só aparece quando o servidor confirma explicitamente o acesso ao painel.
      const canAccess = !!(res.ok && data?.success && admin && admin.canAccessAdminPanel === true);
      links.forEach((el) => {
        el.hidden = !canAccess;
        el.setAttribute('aria-hidden', String(!canAccess));
      });
    } catch {
      links.forEach((el) => {
        el.hidden = true;
        el.setAttribute('aria-hidden', 'true');
      });
    }
  }

  /* ---------- 14. CATÁLOGO (API Django) ---------- */
  function renderCatalog() {
    buildFilters();
    renderDrop();
    renderCollection();
    renderGrid();
  }
  async function loadCatalog() {
    catalogState.status = 'loading';
    renderCatalog();
    try {
      const { products, filters } = await fetchCatalog();
      PRODUCTS.splice(0, PRODUCTS.length, ...products);
      FILTERS.splice(0, FILTERS.length, ...filters);
      if (!FILTERS.includes(catalog.filter)) catalog.select(ALL_FILTER);
      catalogState.status = 'ready';
      cart.reload();
    } catch {
      catalogState.status = 'error';
    }
    renderCatalog();
    renderCart();
    observeReveals(document);
    paintFavorites();
    openLinkedProduct();
  }
  /* /?peca=<id> abre a peça direto (link vindo de Meus favoritos) */
  function openLinkedProduct() {
    const id = new globalThis.URLSearchParams(globalThis.location.search).get('peca');
    if (id && byId(id)) openModal(id);
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-catalog-retry]')) loadCatalog();
  });

  /* ---------- 15. INIT ---------- */
  renderCart();
  loadCatalog();
  favorites.load().then(paintFavorites);
  initCarousel();
  initScrollspy();
  observeReveals(document);
  initAccountMenu();
  initAdminNavLink();
  window.addEventListener('focus', () => { initAdminNavLink(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) initAdminNavLink(); });
  onScroll();
  window.__myllerReady = true;
})();
