/* Meus favoritos: cruza a lista da conta com o catálogo atual da loja. */
import { fetchCatalog } from '../modules/catalog-api.js?v=7f89536cdc';
import { createFavorites, loginUrl } from '../modules/favorites.js?v=60f0060d4c';

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const BRL = (n) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n);

const list = document.getElementById('favList');
const msg = document.getElementById('favMsg');
const favorites = createFavorites();
let products = [];

function cardHtml(p) {
  const media = p.image
    ? `<img src="${esc(p.image)}" alt="${esc(p.imageAlt || p.name)}" width="300" height="400" loading="lazy" decoding="async">`
    : '';
  return `<article class="fav-card">
    <a class="fav-card__media" href="/?peca=${encodeURIComponent(p.id)}" aria-label="Ver ${esc(p.name)} na loja">${media}</a>
    <div class="fav-card__body">
      <h2 class="fav-card__name">${esc(p.name)}</h2>
      <span class="fav-card__price">${BRL(p.pricePix)} no Pix</span>
      ${p.soldOut ? '<span class="fav-card__state">Esgotada no momento</span>' : ''}
      <div class="fav-card__actions">
        <a class="btn-myller" href="/?peca=${encodeURIComponent(p.id)}">Ver peça</a>
        <button type="button" class="btn-ghost" data-remove="${esc(p.id)}" aria-label="Remover ${esc(p.name)} dos favoritos">Remover</button>
      </div>
    </div>
  </article>`;
}

function render() {
  const byId = new Map(products.map((p) => [p.id, p]));
  const items = favorites.keys.map((k) => byId.get(k)).filter(Boolean);
  if (!items.length) {
    list.innerHTML =
      '<div class="acc-empty" style="grid-column:1/-1">Nenhuma peça favorita ainda. Toque no coração das peças da loja para guardar aqui.<br><br><a class="btn-myller" href="/#categorias" style="text-decoration:none;display:inline-block">Ver a loja</a></div>';
    return;
  }
  list.innerHTML = items.map(cardHtml).join('');
}

list.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-remove]');
  if (!btn) return;
  btn.disabled = true;
  const result = await favorites.toggle(btn.dataset.remove);
  if (result.needLogin) {
    globalThis.location.replace(loginUrl());
    return;
  }
  msg.textContent = result.ok ? 'Peça removida dos favoritos.' : result.message;
  render();
});

async function init() {
  list.innerHTML = '<p class="muted">Carregando…</p>';
  const logged = await favorites.load();
  if (!logged) {
    globalThis.location.replace(loginUrl());
    return;
  }
  try {
    ({ products } = await fetchCatalog());
  } catch {
    list.innerHTML =
      '<p class="muted">Não foi possível carregar as peças agora. Tente de novo em instantes.</p>';
    return;
  }
  render();
}

init();
