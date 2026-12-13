const nameEl = document.getElementById('admin-name');
const roleEl = document.getElementById('admin-role');
const emailEl = document.getElementById('admin-email');
const noticeEl = document.getElementById('global-notice');
const logoutBtn = document.getElementById('logout-btn');
const mobileMenuBtn = document.getElementById('mobile-menu-btn');
const sidebar = document.getElementById('sidebar');

function showNotice(message, kind = '') {
  noticeEl.textContent = message;
  noticeEl.className = `notice ${kind}`.trim();
  noticeEl.style.display = message ? 'block' : 'none';
}

function formatMoney(cents, currency = 'BRL') {
  if (cents === null || cents === undefined || Number.isNaN(Number(cents))) return 'â€”';
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(
    Number(cents) / 100,
  );
}

function formatDate(iso) {
  if (!iso) return 'â€”';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'â€”';
  return d.toLocaleString('pt-BR');
}

function localDateInputValue(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function applyPeriodPreset(target, preset) {
  const fromInput = document.getElementById(`${target}-from`);
  const toInput = document.getElementById(`${target}-to`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let from = new Date(today);
  const to = new Date(today);
  if (preset === '7d' || preset === '30d' || preset === '90d') {
    from.setDate(from.getDate() - Number(preset.slice(0, -1)) + 1);
  } else if (preset === 'month') {
    from = new Date(today.getFullYear(), today.getMonth(), 1);
  } else if (preset === 'previous-month') {
    from = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    to.setDate(0);
  } else if (preset === 'custom') {
    return;
  }
  fromInput.value = localDateInputValue(from);
  toInput.value = localDateInputValue(to);
}

function getPeriodQuery(target) {
  const from = document.getElementById(`${target}-from`).value;
  const to = document.getElementById(`${target}-to`).value;
  if (!from || !to || from > to) return '';
  return `?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
}

function statusClass(value) {
  return String(value || '').toLowerCase();
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'include',
    headers: {
      'X-Requested-With': 'fetch',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => null);
  return { res, data };
}

async function requireSession() {
  const { res, data } = await api('/api/v1/admin/auth/me');
  if (!res.ok || !data?.success) {
    window.location.replace('/admin/login/');
    return null;
  }
  return data.data.admin;
}

function renderAdmin(admin) {
  nameEl.textContent = admin.name || 'Administrador';
  roleEl.textContent = admin.role || '';
  emailEl.textContent = admin.email || '';
  const settingsBtn = document.getElementById('nav-settings');
  if (settingsBtn) settingsBtn.style.display = admin.role === 'OWNER' ? '' : 'none';
  _canManageCosts = ['OWNER', 'ADMIN'].includes(admin.role);
  const costField = document.getElementById('product-cost-field');
  if (costField) costField.style.display = _canManageCosts ? '' : 'none';
  for (const id of ['nav-finance', 'nav-reports']) {
    const button = document.getElementById(id);
    if (button) button.style.display = _canManageCosts ? '' : 'none';
  }
  const galleryNav = document.querySelector('[data-view="gallery"]');
  if (galleryNav) galleryNav.style.display = ['OWNER', 'ADMIN'].includes(admin.role) ? '' : 'none';
}

async function loadSummary() {
  const { res, data } = await api('/api/v1/admin/dashboard/summary');
  if (!res.ok || !data?.success) {
    const msg = data?.error?.message || 'NÃ£o foi possÃ­vel carregar os indicadores.';
    showNotice(msg, 'warn');
    return;
  }
  const s = data.data;
  document.getElementById('metric-total-products').textContent = s.totalProducts ?? 'â€”';
  document.getElementById('metric-active-products').textContent = s.activeProducts ?? 'â€”';
  document.getElementById('metric-total-orders').textContent = s.totalOrders ?? 'â€”';
  document.getElementById('metric-pending-payment').textContent = s.pendingPaymentOrders ?? 'â€”';
  document.getElementById('metric-paid-revenue').textContent = formatMoney(
    s.paidRevenueCents ?? 0,
    'BRL',
  );
  document.getElementById('metric-recent-count').textContent = s.recentOrdersCount ?? 'â€”';
}

async function loadRecentOrders() {
  const loading = document.getElementById('orders-loading');
  const empty = document.getElementById('orders-empty');
  const wrap = document.getElementById('orders-table-wrap');
  const tbody = document.getElementById('orders-tbody');
  const meta = document.getElementById('orders-meta');
  loading.style.display = 'block';
  empty.style.display = 'none';
  wrap.style.display = 'none';
  tbody.innerHTML = '';

  const { res, data } = await api('/api/v1/admin/dashboard/recent-orders?page=1&pageSize=10');
  loading.style.display = 'none';
  if (!res.ok || !data?.success) {
    const msg = data?.error?.message || 'NÃ£o foi possÃ­vel carregar os pedidos.';
    showNotice(msg, 'warn');
    empty.style.display = 'block';
    empty.textContent = 'NÃ£o foi possÃ­vel carregar os pedidos no momento.';
    return;
  }

  const items = data.data.items || [];
  const p = data.data.pagination;
  meta.textContent = p ? `${p.total} pedido(s)` : '';
  if (items.length === 0) {
    empty.style.display = 'block';
    return;
  }

  for (const o of items) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${escapeHtml(o.code)}</td>
      <td>${escapeHtml(formatDate(o.createdAt))}</td>
      <td>${escapeHtml(o.channel || 'â€”')}</td>
      <td><span class="status ${statusClass(o.status)}">${escapeHtml(o.status || 'â€”')}</span></td>
      <td><span class="status ${statusClass(o.paymentStatus)}">${escapeHtml(o.paymentStatus || 'â€”')}</span></td>
      <td>${o.itemsCount ?? 0}</td>
      <td>${escapeHtml(formatMoney(o.totalCents, o.currency || 'BRL'))}</td>
    `;
    tbody.appendChild(tr);
  }
  wrap.style.display = 'block';
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function loadShippingOrders() {
  const loading = document.getElementById('shipping-loading');
  const empty = document.getElementById('shipping-empty');
  const wrap = document.getElementById('shipping-table-wrap');
  const tbody = document.getElementById('shipping-tbody');
  const meta = document.getElementById('shipping-meta');
  loading.style.display = 'block';
  empty.style.display = 'none';
  wrap.style.display = 'none';
  tbody.innerHTML = '';
  const { res, data } = await api('/api/v1/admin/orders/awaiting-shipping');
  loading.style.display = 'none';
  if (!res.ok || !data?.success) {
    showNotice(
      data?.error?.message || 'NÃ£o foi possÃ­vel carregar pedidos aguardando frete.',
      'warn',
    );
    empty.style.display = 'block';
    empty.textContent = 'Erro ao carregar.';
    return;
  }
  const items = data.data.items || [];
  meta.textContent = items.length + ' pedido(s)';
  if (!items.length) {
    empty.style.display = 'block';
    return;
  }
  for (const o of items) {
    const tr = document.createElement('tr');
    const dest = [o.shippingCity, o.shippingState, o.shippingCep].filter(Boolean).join(' / ');
    tr.innerHTML = `
      <td>${escapeHtml(o.code)}</td>
      <td>${escapeHtml(formatDate(o.createdAt))}</td>
      <td>${escapeHtml(dest || '-')}</td>
      <td>${escapeHtml(formatMoney(o.subtotalCents, 'BRL'))}</td>
      <td><input type="number" min="0" step="0.01" required data-ship-input="${escapeHtml(o.id)}" style="width:110px" /></td>
      <td>
        <button type="button" class="nav-item" data-me-quote="${escapeHtml(o.id)}">Cotar (Sandbox)</button>
        <select data-me-select="${escapeHtml(o.id)}" aria-label="Cotação Sandbox para ${escapeHtml(o.code)}">
          <option value="">Selecione cotação recebida</option>
        </select>
        <button type="button" class="nav-item" data-ship-save="${escapeHtml(o.id)}">Aplicar frete</button>
      </td>
    `;
    tbody.appendChild(tr);
  }
  tbody.querySelectorAll('[data-me-quote]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-me-quote');
      btn.disabled = true;
      const { res, data } = await api(`/api/v1/admin/orders/${encodeURIComponent(id)}/shipping/me-sandbox-quote`, { method: 'POST' });
      btn.disabled = false;
      if (!res.ok || !data?.success) {
        showNotice(data?.error?.message || 'Falha ao consultar Melhor Envio Sandbox.', 'warn');
        return;
      }
      const select = tbody.querySelector(`[data-me-select="${CSS.escape(id)}"]`);
      const quotes = data.data.quotes || [];
      select.innerHTML = '<option value="">Selecione cotação recebida</option>' + quotes.map((quote, index) =>
        `<option value="${index}" data-cents="${Number(quote.priceCents)}" data-service="${escapeHtml(`${quote.company} ${quote.name}`.trim())}" data-days="${Number(quote.deliveryDays || 0)}">${escapeHtml(quote.company)} ${escapeHtml(quote.name)} — ${escapeHtml(formatMoney(quote.priceCents))}${quote.deliveryDays ? ` · ${Number(quote.deliveryDays)} dias` : ''}</option>`,
      ).join('');
      select.dataset.quotes = JSON.stringify(quotes);
      showNotice(`Retornaram ${quotes.length} opção(ões) de Melhor Envio Sandbox. Nenhuma etiqueta foi contratada.`, '');
    });
  });
  tbody.querySelectorAll('[data-me-select]').forEach((select) => {
    select.addEventListener('change', () => {
      const option = select.selectedOptions[0];
      const cents = option?.dataset.cents;
      if (cents === undefined || cents === '') return;
      const input = tbody.querySelector(`[data-ship-input="${CSS.escape(select.dataset.meSelect)}"]`);
      if (input) input.value = (Number(cents) / 100).toFixed(2);
    });
  });
  tbody.querySelectorAll('[data-ship-input]').forEach((input) => {
    input.addEventListener('input', () => {
      const select = tbody.querySelector(`[data-me-select="${CSS.escape(input.dataset.shipInput)}"]`);
      if (select) select.value = '';
    });
  });
  tbody.querySelectorAll('[data-ship-save]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-ship-save');
      const input = tbody.querySelector('[data-ship-input="' + CSS.escape(id) + '"]');
      if (!input.value.trim()) {
        showNotice('Informe o valor do frete ou selecione uma cotação.', 'warn');
        return;
      }
      const reais = Number(input.value);
      if (!Number.isFinite(reais) || reais < 0) {
        showNotice('Valor de frete invÃ¡lido.', 'warn');
        return;
      }
      const shippingCents = Math.round(reais * 100);
      const quoteSelect = tbody.querySelector(`[data-me-select="${CSS.escape(id)}"]`);
      const quoteOption = quoteSelect?.selectedOptions?.[0];
      const quoteSource = quoteSelect?.value ? {
        quoteSource: 'ME_SANDBOX',
        quoteServiceName: quoteOption.dataset.service,
        ...(Number(quoteOption.dataset.days) > 0 ? { quoteDeliveryDays: Number(quoteOption.dataset.days) } : {}),
      } : {};
      btn.disabled = true;
      const { res, data } = await api(
        '/api/v1/admin/orders/' + encodeURIComponent(id) + '/shipping',
        { method: 'PATCH', body: JSON.stringify({ shippingCents, ...quoteSource }) },
      );
      btn.disabled = false;
      if (!res.ok || !data?.success) {
        showNotice(data?.error?.message || 'Falha ao salvar frete.', 'warn');
        return;
      }
      showNotice(
        'Frete cotado para ' + (data.data?.order?.code || 'pedido') + '. Pagamento liberado.',
        '',
      );
      await loadShippingOrders();
      await loadSummary();
    });
  });
  wrap.style.display = 'block';
}

let _productsCache = [];
let _categoriesCache = [];
let _sizesCache = [];
let _selectedProductId = '';
let _collectionsCache = [];
let _canManageCosts = false;
let _galleryItems = [];
let _galleryUploadsEnabled = false;

async function loadCategories() {
  const sel = document.getElementById('product-category');
  if (!sel) return;
  const { res, data } = await api('/api/v1/admin/categories');
  if (!res.ok || !data?.success) return;
  _categoriesCache = data.data.items || [];
  const current = sel.value;
  sel.innerHTML =
    '<option value="">Selecione...</option>' +
    _categoriesCache
      .map((c) => '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(c.name) + '</option>')
      .join('');
  if (current) sel.value = current;
}

async function loadCollections() {
  const { res, data } = await api('/api/v1/admin/collections');
  if (!res.ok || !data?.success) return;
  _collectionsCache = data.data.items || [];
  const productSelect = document.getElementById('product-collection');
  if (productSelect) {
    const current = productSelect.value;
    productSelect.innerHTML = '<option value="">Sem coleção</option>' + _collectionsCache
      .map((collection) => `<option value="${escapeHtml(collection.id)}">${escapeHtml(collection.name)}${collection.isActive ? '' : ' (inativa)'}</option>`)
      .join('');
    if (current) productSelect.value = current;
  }
  const categorySelect = document.getElementById('collection-category');
  if (categorySelect) {
    const current = categorySelect.value;
    categorySelect.innerHTML = '<option value="">Sem categoria</option>' + _categoriesCache
      .map((category) => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>`)
      .join('');
    if (current) categorySelect.value = current;
  }
  renderCollections();
}

function renderCollections() {
  const loading = document.getElementById('collections-loading');
  const wrap = document.getElementById('collections-table-wrap');
  const tbody = document.getElementById('collections-tbody');
  if (!loading || !wrap || !tbody) return;
  loading.style.display = 'none';
  wrap.style.display = _collectionsCache.length ? 'block' : 'none';
  document.getElementById('collections-meta').textContent = `${_collectionsCache.length} coleção(ões)`;
  tbody.innerHTML = _collectionsCache.map((collection) => `
    <tr>
      <td>${escapeHtml(collection.name)}</td>
      <td>${escapeHtml(collection.slug)}</td>
      <td>${Number(collection._count?.products ?? 0)}</td>
      <td>${collection.isActive ? 'Ativa' : 'Inativa'}</td>
      <td><button class="nav-item" type="button" data-edit-collection="${escapeHtml(collection.id)}">Editar</button>
      <button class="nav-item" type="button" data-delete-collection="${escapeHtml(collection.id)}">${collection._count?.products ? 'Arquivar' : 'Excluir'}</button></td>
    </tr>`).join('');
  tbody.querySelectorAll('[data-edit-collection]').forEach((button) => {
    button.addEventListener('click', () => {
      const collection = _collectionsCache.find((item) => item.id === button.dataset.editCollection);
      if (!collection) return;
      document.getElementById('collection-id').value = collection.id;
      document.getElementById('collection-form-title').textContent = 'Editar coleção';
      document.getElementById('collection-name').value = collection.name || '';
      document.getElementById('collection-slug').value = collection.slug || '';
      document.getElementById('collection-image').value = collection.imageUrl || '';
      document.getElementById('collection-category').value = collection.categoryId || '';
      document.getElementById('collection-active').value = String(collection.isActive);
      document.getElementById('collection-order').value = collection.sortOrder ?? 0;
      document.getElementById('collection-description').value = collection.description || '';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
  tbody.querySelectorAll('[data-delete-collection]').forEach((button) => {
    button.addEventListener('click', async () => {
      const collection = _collectionsCache.find((item) => item.id === button.dataset.deleteCollection);
      if (!collection || !window.confirm(`Arquivar/excluir a coleção “${collection.name}”?`)) return;
      const { res, data } = await api(`/api/v1/admin/collections/${encodeURIComponent(collection.id)}`, { method: 'DELETE' });
      if (!res.ok || !data?.success) return showNotice(data?.error?.message || 'Falha ao remover coleção.', 'warn');
      showNotice(data.data.archived ? 'Coleção arquivada; os produtos foram preservados.' : 'Coleção excluída.', '');
      await loadCollections();
    });
  });
}

function setupCollectionForm() {
  const form = document.getElementById('collection-form');
  if (!form) return;
  document.getElementById('collection-reset').addEventListener('click', () => {
    form.reset();
    document.getElementById('collection-id').value = '';
    document.getElementById('collection-form-title').textContent = 'Nova coleção';
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = document.getElementById('collection-id').value;
    const body = {
      name: document.getElementById('collection-name').value.trim(),
      slug: document.getElementById('collection-slug').value.trim(),
      imageUrl: document.getElementById('collection-image').value.trim() || null,
      categoryId: document.getElementById('collection-category').value || null,
      isActive: document.getElementById('collection-active').value === 'true',
      sortOrder: Number(document.getElementById('collection-order').value || 0),
      description: document.getElementById('collection-description').value.trim() || null,
    };
    const { res, data } = await api(id ? `/api/v1/admin/collections/${encodeURIComponent(id)}` : '/api/v1/admin/collections', {
      method: id ? 'PATCH' : 'POST', body: JSON.stringify(body),
    });
    const message = document.getElementById('collection-form-msg');
    message.className = `notice ${res.ok && data?.success ? 'ok' : 'warn'}`;
    message.textContent = res.ok && data?.success ? 'Coleção salva.' : data?.error?.message || 'Falha ao salvar coleção.';
    message.style.display = 'block';
    if (res.ok && data?.success) {
      form.reset();
      document.getElementById('collection-id').value = '';
      document.getElementById('collection-form-title').textContent = 'Nova coleção';
      await loadCollections();
      await loadProducts();
    }
  });
}

async function loadGallery() {
  const { res, data } = await api('/api/v1/admin/gallery');
  const loading = document.getElementById('gallery-loading');
  if (!res.ok || !data?.success) {
    loading.textContent = data?.error?.message || 'Não foi possível carregar a galeria.';
    return;
  }
  _galleryItems = data.data.items || [];
  _galleryUploadsEnabled = Boolean(data.data.uploadsEnabled);
  const state = document.getElementById('gallery-upload-state');
  state.textContent = _galleryUploadsEnabled
    ? 'Vercel Blob configurado'
    : 'Upload desativado: falta configurar storage no ambiente Preview';
  const file = document.getElementById('gallery-file');
  file.disabled = !_galleryUploadsEnabled;
  document.getElementById('gallery-upload-button').disabled = !_galleryUploadsEnabled;
  const productSelect = document.getElementById('gallery-product');
  productSelect.innerHTML = '<option value="">Sem produto</option>' + _productsCache
    .filter((product) => product.isActive)
    .map((product) => `<option value="${escapeHtml(product.id)}">${escapeHtml(product.name)}</option>`)
    .join('');
  const collectionSelect = document.getElementById('gallery-collection');
  collectionSelect.innerHTML = '<option value="">Sem coleção</option>' + _collectionsCache
    .filter((collection) => collection.isActive)
    .map((collection) => `<option value="${escapeHtml(collection.id)}">${escapeHtml(collection.name)}</option>`)
    .join('');
  loading.style.display = 'none';
  const wrap = document.getElementById('gallery-table-wrap');
  const tbody = document.getElementById('gallery-tbody');
  wrap.style.display = _galleryItems.length ? 'block' : 'none';
  document.getElementById('gallery-meta').textContent = `${_galleryItems.length} mídia(s)`;
  tbody.innerHTML = _galleryItems.length ? _galleryItems.map((media) => `
    <tr>
      <td>${media.mediaType === 'video'
        ? `<video class="admin-gallery-preview" src="${escapeHtml(media.url)}" controls preload="none"></video>`
        : `<img class="admin-gallery-preview" src="${escapeHtml(media.url)}" alt="${escapeHtml(media.altText || '')}" loading="lazy">`}</td>
      <td>${escapeHtml(media.caption || media.altText || 'Sem legenda')}<br>
        <span class="muted">${escapeHtml(media.product?.name || 'Sem produto')}${media.collection ? ` · ${escapeHtml(media.collection.name)}` : ''}</span></td>
      <td>${media.mediaType === 'video' ? 'Vídeo' : 'Foto'}</td>
      <td>${media.isPublished ? 'Publicado' : 'Rascunho'}</td>
      <td><button class="nav-item" type="button" data-gallery-publish="${escapeHtml(media.id)}">${media.isPublished ? 'Retirar' : 'Publicar'}</button>
      <button class="nav-item" type="button" data-gallery-delete="${escapeHtml(media.id)}">Excluir</button></td>
    </tr>`).join('') : '<tr><td colspan="5" class="muted">Nenhuma mídia cadastrada.</td></tr>';
  tbody.querySelectorAll('[data-gallery-publish]').forEach((button) => {
    button.addEventListener('click', async () => {
      const media = _galleryItems.find((item) => item.id === button.dataset.galleryPublish);
      if (!media) return;
      const result = await api(`/api/v1/admin/gallery/${encodeURIComponent(media.id)}`, {
        method: 'PATCH', body: JSON.stringify({ isPublished: !media.isPublished }),
      });
      if (!result.res.ok || !result.data?.success) return showNotice(result.data?.error?.message || 'Falha ao atualizar publicação.', 'warn');
      await loadGallery();
    });
  });
  tbody.querySelectorAll('[data-gallery-delete]').forEach((button) => {
    button.addEventListener('click', async () => {
      const media = _galleryItems.find((item) => item.id === button.dataset.galleryDelete);
      if (!media || !window.confirm('Excluir esta mídia da galeria e do storage?')) return;
      const result = await api(`/api/v1/admin/gallery/${encodeURIComponent(media.id)}`, { method: 'DELETE' });
      if (!result.res.ok || !result.data?.success) return showNotice(result.data?.error?.message || 'Falha ao excluir mídia.', 'warn');
      await loadGallery();
    });
  });
}

function setupGalleryForm() {
  document.getElementById('gallery-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const file = document.getElementById('gallery-file').files?.[0];
    const message = document.getElementById('gallery-message');
    if (!file || !_galleryUploadsEnabled) return;
    const isVideo = file.type.startsWith('video/');
    const allowedTypes = isVideo
      ? ['video/mp4', 'video/webm']
      : ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];
    const maxSize = isVideo ? 50 * 1024 * 1024 : 20 * 1024 * 1024;
    if (!allowedTypes.includes(file.type) || file.size <= 0 || file.size > maxSize) {
      message.className = 'notice warn';
      message.textContent = 'Formato inválido ou arquivo acima do limite permitido.';
      message.style.display = 'block';
      return;
    }
    const button = document.getElementById('gallery-upload-button');
    button.disabled = true;
    message.className = 'notice';
    message.textContent = 'Enviando mídia diretamente ao storage…';
    message.style.display = 'block';
    try {
      const { upload: uploadBlob } = await import('https://esm.sh/@vercel/blob@2.9.0/client');
      const extension = file.name.split('.').pop()?.toLowerCase() || (isVideo ? 'mp4' : 'jpg');
      const blob = await uploadBlob(`gallery/${crypto.randomUUID()}.${extension}`, file, {
        access: 'public',
        handleUploadUrl: '/api/v1/admin/gallery/upload-token',
        contentType: file.type,
        clientPayload: JSON.stringify({ mediaType: isVideo ? 'video' : 'image', contentType: file.type }),
      });
      const saved = await api('/api/v1/admin/gallery', {
        method: 'POST',
        body: JSON.stringify({
          url: blob.url,
          mediaType: isVideo ? 'video' : 'image',
          contentType: file.type,
          altText: document.getElementById('gallery-alt').value.trim() || null,
          caption: document.getElementById('gallery-caption').value.trim() || null,
          productId: document.getElementById('gallery-product').value || null,
          collectionId: document.getElementById('gallery-collection').value || null,
          isPublished: document.getElementById('gallery-published').value === 'true',
          position: Number(document.getElementById('gallery-position').value || 0),
        }),
      });
      if (!saved.res.ok || !saved.data?.success) {
        message.className = 'notice warn';
        message.textContent = `Arquivo enviado ao storage, mas não foi salvo na galeria: ${saved.data?.error?.message || 'falha na API'}. Exclua o arquivo órfão no painel do Blob.`;
        message.style.display = 'block';
        return;
      }
      message.className = 'notice ok';
      message.textContent = 'Mídia enviada e adicionada à galeria.';
      message.style.display = 'block';
      document.getElementById('gallery-form').reset();
      document.getElementById('gallery-position').value = '0';
      await loadGallery();
    } catch {
      message.className = 'notice warn';
      message.textContent = 'Upload não concluído. Verifique storage, rede e permissões do ambiente Preview.';
      message.style.display = 'block';
    } finally {
      button.disabled = !_galleryUploadsEnabled;
    }
  });
}

function renderRankingRows(targetId, items) {
  const body = document.getElementById(targetId);
  if (!items?.length) {
    body.innerHTML = '<tr><td colspan="6" class="muted">Nenhuma venda paga neste período.</td></tr>';
    return;
  }
  body.innerHTML = items.map((item) => `
    <tr>
      <td>${escapeHtml(item.name)}</td>
      <td>${Number(item.unitsSold)}</td>
      <td>${formatMoney(item.revenueCents)}</td>
      <td>${item.costCents == null ? 'Custo histórico indisponível' : formatMoney(item.costCents)}</td>
      <td>${item.grossProfitCents == null ? '—' : formatMoney(item.grossProfitCents)}</td>
      <td>${item.marginPercent == null ? '—' : `${Number(item.marginPercent).toFixed(2)}%`}</td>
    </tr>`).join('');
}

async function loadFinance() {
  const query = getPeriodQuery('finance');
  if (!query) return showNotice('Informe um período válido para consultar o financeiro.', 'warn');
  const [{ res, data }, expensesResult] = await Promise.all([
    api(`/api/v1/admin/finance/summary${query}`),
    api(`/api/v1/admin/finance/expenses${query}`),
  ]);
  if (!res.ok || !data?.success) return showNotice(data?.error?.message || 'Falha ao carregar o financeiro.', 'warn');
  const s = data.data;
  document.getElementById('finance-gross').textContent = formatMoney(s.grossBillingCents);
  document.getElementById('finance-orders').textContent = String(s.paidOrderCount);
  document.getElementById('finance-refunds').textContent = `Estornos: ${formatMoney(s.refundedCents)} (${s.refundedOrderCount})`;
  document.getElementById('finance-units').textContent = String(s.unitsSold);
  document.getElementById('finance-discounts').textContent = formatMoney(s.discountsCents);
  document.getElementById('finance-net-revenue').textContent = formatMoney(s.revenueNetOfDiscountsCents);
  document.getElementById('finance-cogs').textContent = s.costCoverageComplete ? formatMoney(s.knownCostOfGoodsCents) : 'Incompleto';
  document.getElementById('finance-cost-coverage').textContent = s.costCoverageComplete
    ? 'Custo histórico registrado para todos os itens'
    : `${s.unknownCostLines} item(ns) vendido(s) sem custo histórico`;
  document.getElementById('finance-gross-profit').textContent = s.grossProfitCents == null ? 'Indisponível' : formatMoney(s.grossProfitCents);
  document.getElementById('finance-fees').textContent = formatMoney(s.recordedProviderFeesCents);
  document.getElementById('finance-fee-coverage').textContent = s.feeCoverageComplete
    ? 'Taxas reportadas pelo provedor'
    : `${s.unknownFeePayments} pagamento(s) sem taxa informada pelo provedor`;
  document.getElementById('finance-expenses-total').textContent = formatMoney(s.recordedExpensesCents);
  document.getElementById('finance-net-profit').textContent = s.netProfitCents == null ? 'Indisponível' : formatMoney(s.netProfitCents);
  document.getElementById('finance-margin').textContent = s.marginPercent == null ? 'Margem indisponível (dados incompletos)' : `Margem: ${Number(s.marginPercent).toFixed(2)}%`;
  const expenses = expensesResult.data?.data?.items || [];
  document.getElementById('expenses-tbody').innerHTML = expenses.length ? expenses.map((expense) => `
    <tr><td>${escapeHtml(formatDate(expense.incurredAt))}</td><td>${escapeHtml(expense.description)}</td>
    <td>${escapeHtml(expense.category || '—')}</td><td>${formatMoney(expense.amountCents)}</td></tr>`).join('')
    : '<tr><td colspan="4" class="muted">Nenhuma despesa registrada neste período.</td></tr>';
}

async function loadSalesReports() {
  const query = getPeriodQuery('reports');
  if (!query) return showNotice('Informe um período válido para consultar os relatórios.', 'warn');
  const { res, data } = await api(`/api/v1/admin/reports/sales${query}`);
  if (!res.ok || !data?.success) return showNotice(data?.error?.message || 'Falha ao carregar relatórios.', 'warn');
  const report = data.data;
  renderRankingRows('reports-products-units', report.productsByUnits);
  renderRankingRows('reports-products-profit', report.productsByProfit);
  renderRankingRows('reports-collections', report.collectionsByRevenue);
  renderRankingRows('reports-collections-profit', report.collectionsByProfit);
  const chart = document.getElementById('reports-revenue-chart');
  const days = report.revenueByDay || [];
  const maximum = Math.max(1, ...days.map((day) => Number(day.revenueCents)));
  chart.innerHTML = days.length ? days.map((day) => `
    <div class="report-chart-row">
      <time datetime="${escapeHtml(day.date)}">${escapeHtml(day.date)}</time>
      <div class="report-chart-track"><span style="width:${Math.max(2, Number(day.revenueCents) / maximum * 100)}%"></span></div>
      <strong>${formatMoney(day.revenueCents)}</strong>
    </div>`).join('') : '<p class="empty-state">Nenhuma venda paga neste período.</p>';
  const coverage = document.getElementById('reports-coverage');
  coverage.style.display = report.costCoverageComplete ? 'none' : 'block';
  coverage.textContent = report.costCoverageComplete
    ? ''
    : `${report.unknownCostLines} item(ns) sem custo histórico foram excluídos do ranking de lucratividade. Nenhum custo retroativo foi estimado.`;
}

function setupPeriodFilters() {
  document.querySelectorAll('.period-preset').forEach((select) => {
    applyPeriodPreset(select.dataset.periodTarget, select.value);
    select.addEventListener('change', () => {
      applyPeriodPreset(select.dataset.periodTarget, select.value);
      if (select.value !== 'custom') {
        if (select.dataset.periodTarget === 'finance') loadFinance();
        else loadSalesReports();
      }
    });
  });
  for (const target of ['finance', 'reports']) {
    document.getElementById(`${target}-from`).addEventListener('change', () => {
      document.querySelector(`.period-preset[data-period-target="${target}"]`).value = 'custom';
    });
    document.getElementById(`${target}-to`).addEventListener('change', () => {
      document.querySelector(`.period-preset[data-period-target="${target}"]`).value = 'custom';
    });
    document.getElementById(`${target}-apply`).addEventListener('click', () => {
      if (target === 'finance') loadFinance();
      else loadSalesReports();
    });
  }
  document.getElementById('expense-date').value = localDateInputValue(new Date());
  document.getElementById('expense-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const date = document.getElementById('expense-date').value;
    const amount = Number(document.getElementById('expense-amount').value);
    const message = document.getElementById('expense-message');
    const { res, data } = await api('/api/v1/admin/finance/expenses', {
      method: 'POST',
      body: JSON.stringify({
        description: document.getElementById('expense-description').value.trim(),
        category: document.getElementById('expense-category').value.trim() || null,
        amountCents: Math.round(amount * 100),
        incurredAt: new Date(`${date}T12:00:00.000Z`).toISOString(),
      }),
    });
    message.className = `notice ${res.ok && data?.success ? 'ok' : 'warn'}`;
    message.textContent = res.ok && data?.success ? 'Despesa registrada.' : data?.error?.message || 'Falha ao registrar despesa.';
    message.style.display = 'block';
    if (res.ok && data?.success) {
      document.getElementById('expense-form').reset();
      document.getElementById('expense-date').value = localDateInputValue(new Date());
      await loadFinance();
    }
  });
}

async function loadSizes() {
  const sel = document.getElementById('variant-size');
  if (!sel) return;
  const { res, data } = await api('/api/v1/admin/sizes');
  if (!res.ok || !data?.success) return;
  _sizesCache = data.data.items || [];
  const current = sel.value;
  sel.innerHTML =
    '<option value="">Selecione...</option>' +
    _sizesCache
      .map((s) => '<option value="' + escapeHtml(s.id) + '">' + escapeHtml(s.label) + '</option>')
      .join('');
  if (current) sel.value = current;
}

function renderVariantsForSelectedProduct() {
  const wrap = document.getElementById('variants-table-wrap');
  const tbody = document.getElementById('variants-tbody');
  const meta = document.getElementById('variants-meta');
  if (!wrap || !tbody || !meta) return;
  const p = _productsCache.find((x) => x.id === _selectedProductId);
  if (!p) {
    meta.textContent = 'Selecione um produto para editar.';
    wrap.style.display = 'none';
    tbody.innerHTML = '';
    return;
  }
  meta.textContent = 'Produto: ' + p.name;
  const variants = p.variants || [];
  if (!variants.length) {
    wrap.style.display = 'none';
    tbody.innerHTML = '';
    meta.textContent = 'Produto: ' + p.name + ' (sem variantes)';
    return;
  }
  tbody.innerHTML = '';
  for (const v of variants) {
    const inv = v.inventory || {};
    const tr = document.createElement('tr');
    tr.innerHTML =
      '<td>' +
      escapeHtml(v.size?.label || '—') +
      '</td><td>' +
      (v.isActive ? 'Sim' : 'Não') +
      '</td><td>' +
      (inv.quantityOnHand ?? 0) +
      '</td><td>' +
      (inv.quantityReserved ?? 0) +
      '</td><td>' +
      (inv.minStock ?? 0) +
      '</td><td><button class="nav-item" data-toggle-variant="' +
      escapeHtml(v.id) +
      '" data-variant-active="' +
      (v.isActive ? '1' : '0') +
      '">' +
      (v.isActive ? 'Desativar' : 'Ativar') +
      '</button></td>';
    tbody.appendChild(tr);
  }
  tbody.querySelectorAll('[data-toggle-variant]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-toggle-variant');
      const isActive = btn.getAttribute('data-variant-active') === '1';
      btn.disabled = true;
      const { res, data } = await api('/api/v1/admin/variants/' + encodeURIComponent(id), {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !isActive }),
      });
      btn.disabled = false;
      const msg = document.getElementById('variant-form-msg');
      if (!res.ok || !data?.success) {
        msg.className = 'notice warn';
        msg.textContent = data?.error?.message || 'Falha ao atualizar variante.';
        msg.style.display = 'block';
        return;
      }
      msg.className = 'notice ok';
      msg.textContent = 'Variante atualizada.';
      msg.style.display = 'block';
      await loadProducts();
      renderVariantsForSelectedProduct();
    });
  });
  wrap.style.display = 'block';
}

function fillProductForm(p) {
  _selectedProductId = p?.id || '';
  document.getElementById('product-form-title').textContent = p ? 'Editar produto' : 'Novo produto';
  document.getElementById('product-id').value = p?.id || '';
  document.getElementById('product-name').value = p?.name || '';
  document.getElementById('product-slug').value = p?.slug || '';
  document.getElementById('product-external-key').value = p?.externalKey || '';
  document.getElementById('product-category').value = p?.categoryId || p?.category?.id || '';
  document.getElementById('product-section').value = p?.section || 'COLECAO';
  document.getElementById('product-price-pix').value = p?.pricePixCents == null ? '' : (p.pricePixCents / 100).toFixed(2);
  document.getElementById('product-price-normal').value = p?.priceNormalCents == null ? '' : (p.priceNormalCents / 100).toFixed(2);
  document.getElementById('product-collection').value = p?.collectionId || '';
  document.getElementById('product-weight').value = p?.weightGrams ?? '';
  document.getElementById('product-height').value = p?.packageHeightMm ?? '';
  document.getElementById('product-width').value = p?.packageWidthMm ?? '';
  document.getElementById('product-length').value = p?.packageLengthMm ?? '';
  document.getElementById('product-cost').value = '';
  document.getElementById('product-cost-history').textContent = '';
  if (_canManageCosts && p?.id) loadProductCost(p.id);
  document.getElementById('product-active').value = String(p?.isActive ?? true);
  document.getElementById('product-description').value = p?.description || '';
  const imgs = (p?.images || [])
    .map((img) => img.url + (img.altText ? ' | ' + img.altText : ''))
    .join('\n');
  document.getElementById('product-images').value = imgs;
  renderVariantsForSelectedProduct();
}

async function loadProductCost(productId) {
  const { res, data } = await api(`/api/v1/admin/products/${encodeURIComponent(productId)}/cost`);
  if (!res.ok || !data?.success || _selectedProductId !== productId) return;
  const cost = data.data.cost?.costCents;
  document.getElementById('product-cost').value = cost == null ? '' : (cost / 100).toFixed(2);
  const history = data.data.history || [];
  document.getElementById('product-cost-history').textContent = history.length
    ? `Últimas alterações: ${history.slice(0, 5).map((entry) => `${formatMoney(entry.costCents)} (${formatDate(entry.createdAt)})`).join(' · ')}`
    : 'Sem histórico de custo registrado.';
}

function readProductForm() {
  const name = document.getElementById('product-name').value.trim();
  const slug = document.getElementById('product-slug').value.trim();
  const externalKey = document.getElementById('product-external-key').value.trim();
  const categoryId = document.getElementById('product-category').value;
  const section = document.getElementById('product-section').value;
  const pricePixCents = Math.round(Number(document.getElementById('product-price-pix').value) * 100);
  const priceNormalRaw = document.getElementById('product-price-normal').value;
  const priceNormalCents = priceNormalRaw === '' ? null : Math.round(Number(priceNormalRaw) * 100);
  const isActive = document.getElementById('product-active').value === 'true';
  const description = document.getElementById('product-description').value.trim();
  const imagesRaw = document
    .getElementById('product-images')
    .value.split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const images = imagesRaw.map((line, idx) => {
    const parts = line.split('|');
    return { url: parts[0].trim(), altText: (parts[1] || '').trim() || null, isPrimary: idx === 0 };
  });
  return {
    name,
    slug,
    externalKey,
    categoryId,
    collectionId: document.getElementById('product-collection').value || null,
    section,
    pricePixCents,
    priceNormalCents,
    isActive,
    description: description || null,
    weightGrams: document.getElementById('product-weight').value ? Number(document.getElementById('product-weight').value) : null,
    packageHeightMm: document.getElementById('product-height').value ? Number(document.getElementById('product-height').value) : null,
    packageWidthMm: document.getElementById('product-width').value ? Number(document.getElementById('product-width').value) : null,
    packageLengthMm: document.getElementById('product-length').value ? Number(document.getElementById('product-length').value) : null,
    images,
  };
}

async function loadProducts() {
  const loading = document.getElementById('products-loading');
  const empty = document.getElementById('products-empty');
  const wrap = document.getElementById('products-table-wrap');
  const tbody = document.getElementById('products-tbody');
  const meta = document.getElementById('products-meta');
  if (!loading) return;
  loading.style.display = 'block';
  empty.style.display = 'none';
  wrap.style.display = 'none';
  tbody.innerHTML = '';
  const { res, data } = await api('/api/v1/admin/products');
  loading.style.display = 'none';
  if (!res.ok || !data?.success) {
    empty.style.display = 'block';
    empty.textContent = data?.error?.message || 'Erro ao carregar produtos.';
    return;
  }
  const items = data.data.items || [];
  _productsCache = items;
  meta.textContent = items.length + ' produto(s)';
  if (!items.length) {
    empty.style.display = 'block';
    return;
  }
  for (const p of items) {
    const tr = document.createElement('tr');
    const stockTxt =
      (p.variants || [])
        .map(
          (v) =>
            escapeHtml(v.size?.label || '?') +
            ': ' +
            ((v.inventory?.quantityOnHand ?? 0) - (v.inventory?.quantityReserved ?? 0)),
        )
        .join(', ') || 'â€”';
    tr.innerHTML =
      '<td>' +
      escapeHtml(p.name) +
      '<div class="muted">' +
      escapeHtml(p.externalKey || '') +
      ' Â· ' +
      escapeHtml(p.slug || '') +
      '</div></td><td>' +
      escapeHtml(p.category?.name || 'â€”') +
      '</td><td>' +
      escapeHtml(formatMoney(p.pricePixCents, 'BRL')) +
      '</td><td>' +
      (p.isActive ? 'Sim' : 'NÃ£o') +
      '</td><td>' +
      stockTxt +
      '</td><td><div style="display:flex;gap:6px;flex-wrap:wrap;"><button class="nav-item" data-edit-product="' +
      escapeHtml(p.id) +
      '">Editar</button><button class="nav-item" data-toggle-product="' +
      escapeHtml(p.id) +
      '">' +
      (p.isActive ? 'Desativar' : 'Ativar') +
      '</button></div></td>';
    tbody.appendChild(tr);
  }
  tbody.querySelectorAll('[data-edit-product]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-edit-product');
      const p = _productsCache.find((x) => x.id === id);
      if (p) {
        fillProductForm(p);
        showNotice('Editando produto: ' + p.name, '');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  });
  tbody.querySelectorAll('[data-toggle-product]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-toggle-product');
      btn.disabled = true;
      const { res, data } = await api(
        '/api/v1/admin/products/' + encodeURIComponent(id) + '/toggle-active',
        { method: 'POST' },
      );
      btn.disabled = false;
      if (!res.ok || !data?.success) {
        showNotice(data?.error?.message || 'Falha ao atualizar produto.', 'warn');
        return;
      }
      showNotice('Produto atualizado.', '');
      await loadProducts();
      await loadSummary();
    });
  });
  wrap.style.display = 'block';
  renderVariantsForSelectedProduct();
}

function setupProductForm() {
  const form = document.getElementById('product-form');
  const resetBtn = document.getElementById('product-form-reset');
  if (!form) return;
  resetBtn?.addEventListener('click', () => {
    fillProductForm(null);
    const m = document.getElementById('product-form-msg');
    m.style.display = 'none';
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('product-form-msg');
    msg.style.display = 'none';
    const id = document.getElementById('product-id').value.trim();
    const body = readProductForm();
    if (
      !body.name ||
      !body.slug ||
      !body.externalKey ||
      !body.categoryId ||
      !Number.isFinite(body.pricePixCents) ||
      body.pricePixCents < 0
    ) {
      msg.className = 'notice warn';
      msg.textContent = 'Preencha os campos obrigatÃ³rios corretamente.';
      msg.style.display = 'block';
      return;
    }
    const path = id ? '/api/v1/admin/products/' + encodeURIComponent(id) : '/api/v1/admin/products';
    const method = id ? 'PATCH' : 'POST';
    const { res, data } = await api(path, { method, body: JSON.stringify(body) });
    if (!res.ok || !data?.success) {
      msg.className = 'notice warn';
      msg.textContent = data?.error?.message || 'Falha ao salvar produto.';
      msg.style.display = 'block';
      return;
    }
    const savedProductId = id || data.data.product.id;
    const costRaw = document.getElementById('product-cost').value;
    if (_canManageCosts && costRaw !== '') {
      const costRes = await api(`/api/v1/admin/products/${encodeURIComponent(savedProductId)}/cost`, {
        method: 'PUT',
        body: JSON.stringify({ costCents: Math.round(Number(costRaw) * 100) }),
      });
      if (!costRes.res.ok || !costRes.data?.success) {
        msg.className = 'notice warn';
        msg.textContent = 'Produto salvo, mas não foi possível atualizar o custo: ' + (costRes.data?.error?.message || 'erro na API.');
        msg.style.display = 'block';
        await Promise.all([loadProducts(), loadSummary()]);
        return;
      }
    }
    msg.className = 'notice ok';
    msg.textContent = id ? 'Produto atualizado com sucesso.' : 'Produto criado com sucesso.';
    msg.style.display = 'block';
    if (!id) fillProductForm(null);
    await Promise.all([loadProducts(), loadSummary()]);
  });
}

async function loadStock() {
  const loading = document.getElementById('stock-loading');
  const wrap = document.getElementById('stock-table-wrap');
  const tbody = document.getElementById('stock-tbody');
  const meta = document.getElementById('stock-meta');
  if (!loading) return;
  loading.style.display = 'block';
  wrap.style.display = 'none';
  tbody.innerHTML = '';
  const { res, data } = await api('/api/v1/admin/stock');
  loading.style.display = 'none';
  if (!res.ok || !data?.success) {
    showNotice(data?.error?.message || 'Erro ao carregar estoque.', 'warn');
    return;
  }
  const items = data.data.items || [];
  meta.textContent = items.length + ' variante(s)';
  const sel = document.getElementById('move-variant-id');
  const prev = sel?.value || '';
  if (sel)
    sel.innerHTML =
      '<option value="">Selecione...</option>' +
      items
        .map(
          (i) =>
            '<option value="' +
            escapeHtml(i.variantId) +
            '">' +
            escapeHtml(i.productName + ' / ' + i.size + ' (disp: ' + i.available + ')') +
            '</option>',
        )
        .join('');
  if (sel && prev) sel.value = prev;
  for (const i of items) {
    const tr = document.createElement('tr');
    const low = i.lowStock ? ' style="color:#b42318;font-weight:600;"' : '';
    tr.innerHTML =
      '<td>' +
      escapeHtml(i.productName) +
      '</td><td>' +
      escapeHtml(i.size) +
      '</td><td>' +
      i.quantityOnHand +
      '</td><td>' +
      i.quantityReserved +
      '</td><td' +
      low +
      '>' +
      i.available +
      '</td><td>' +
      i.minStock +
      '</td><td style="font-size:11px">' +
      escapeHtml(i.variantId) +
      '</td>';
    tbody.appendChild(tr);
  }
  wrap.style.display = 'block';
}

async function loadMovements() {
  const loading = document.getElementById('moves-loading');
  const wrap = document.getElementById('moves-table-wrap');
  const tbody = document.getElementById('moves-tbody');
  if (!loading) return;
  loading.style.display = 'block';
  wrap.style.display = 'none';
  tbody.innerHTML = '';
  const { res, data } = await api('/api/v1/admin/stock/movements?limit=30');
  loading.style.display = 'none';
  if (!res.ok || !data?.success) {
    return;
  }
  const items = data.data.items || [];
  for (const m of items) {
    const tr = document.createElement('tr');
    const prod = (m.variant?.product?.name || 'â€”') + ' / ' + (m.variant?.size?.label || '');
    tr.innerHTML =
      '<td>' +
      escapeHtml(formatDate(m.createdAt)) +
      '</td><td>' +
      escapeHtml(prod) +
      '</td><td>' +
      escapeHtml(m.type) +
      '</td><td>' +
      m.quantity +
      '</td><td>' +
      escapeHtml(m.reason || '') +
      '</td><td>' +
      escapeHtml(m.createdByAdmin?.name || 'â€”') +
      '</td>';
    tbody.appendChild(tr);
  }
  wrap.style.display = 'block';
}

function setupVariantForm() {
  const form = document.getElementById('variant-form');
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('variant-form-msg');
    msg.style.display = 'none';
    if (!_selectedProductId) {
      msg.className = 'notice warn';
      msg.textContent = 'Selecione um produto para editar antes de adicionar variante.';
      msg.style.display = 'block';
      return;
    }
    const body = {
      sizeId: document.getElementById('variant-size').value,
      minStock: Number(document.getElementById('variant-min-stock').value || 0),
      initialQuantityOnHand: Number(document.getElementById('variant-initial-qty').value || 0),
    };
    if (!body.sizeId) {
      msg.className = 'notice warn';
      msg.textContent = 'Selecione um tamanho.';
      msg.style.display = 'block';
      return;
    }
    const { res, data } = await api(
      '/api/v1/admin/products/' + encodeURIComponent(_selectedProductId) + '/variants',
      { method: 'POST', body: JSON.stringify(body) },
    );
    if (!res.ok || !data?.success) {
      msg.className = 'notice warn';
      msg.textContent = data?.error?.message || 'Falha ao criar variante.';
      msg.style.display = 'block';
      return;
    }
    msg.className = 'notice ok';
    msg.textContent = 'Variante criada.';
    msg.style.display = 'block';
    form.reset();
    document.getElementById('variant-min-stock').value = '0';
    document.getElementById('variant-initial-qty').value = '0';
    await Promise.all([loadProducts(), loadSummary()]);
    renderVariantsForSelectedProduct();
  });
}

function setupStockForm() {
  const form = document.getElementById('stock-move-form');
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('stock-move-msg');
    msg.style.display = 'none';
    const body = {
      variantId: document.getElementById('move-variant-id').value.trim(),
      type: document.getElementById('move-type').value,
      quantity: Number(document.getElementById('move-qty').value),
      reason: document.getElementById('move-reason').value.trim(),
    };
    const { res, data } = await api('/api/v1/admin/stock/movements', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok || !data?.success) {
      msg.className = 'notice warn';
      msg.textContent = data?.error?.message || 'Falha ao registrar movimentaÃ§Ã£o.';
      msg.style.display = 'block';
      return;
    }
    msg.className = 'notice';
    msg.textContent = 'MovimentaÃ§Ã£o registrada.';
    msg.style.display = 'block';
    form.reset();
    document.getElementById('move-qty').value = '1';
    await Promise.all([loadStock(), loadMovements(), loadSummary()]);
  });
}

async function loadAdminOrders() {
  const loading = document.getElementById('orders-admin-loading');
  const wrap = document.getElementById('orders-admin-table-wrap');
  const tbody = document.getElementById('orders-admin-tbody');
  const meta = document.getElementById('orders-admin-meta');
  if (!loading) return;
  loading.style.display = 'block';
  wrap.style.display = 'none';
  tbody.innerHTML = '';
  const q = (document.getElementById('orders-q')?.value || '').trim();
  const status = (document.getElementById('orders-status-filter')?.value || '').trim();
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (status) params.set('status', status);
  const { res, data } = await api(
    '/api/v1/admin/orders' + (params.toString() ? '?' + params.toString() : ''),
  );
  loading.style.display = 'none';
  if (!res.ok || !data?.success) {
    showNotice(data?.error?.message || 'Erro ao carregar pedidos.', 'warn');
    return;
  }
  const items = data.data.items || [];
  meta.textContent = items.length + ' pedido(s)';
  for (const o of items) {
    const tr = document.createElement('tr');
    tr.innerHTML =
      '<td>' +
      escapeHtml(o.code) +
      '</td><td>' +
      escapeHtml(o.customerNameSnapshot || '-') +
      '<div class="muted">' +
      escapeHtml(o.customerEmailSnapshot || '') +
      '</div></td><td><span class="status ' +
      statusClass(o.status) +
      '">' +
      escapeHtml(o.status) +
      '</span></td><td><span class="status ' +
      statusClass(o.paymentStatus) +
      '">' +
      escapeHtml(o.paymentStatus) +
      '</span></td><td>' +
      escapeHtml(formatMoney(o.totalCents, 'BRL')) +
      '</td><td>' +
      escapeHtml(formatDate(o.createdAt)) +
      '</td><td><button class="nav-item" data-order-detail="' +
      escapeHtml(o.id) +
      '">Ver</button></td>';
    tbody.appendChild(tr);
  }
  tbody
    .querySelectorAll('[data-order-detail]')
    .forEach((btn) =>
      btn.addEventListener('click', () => loadOrderDetail(btn.getAttribute('data-order-detail'))),
    );
  wrap.style.display = 'block';
}

async function loadOrderDetail(id) {
  if (!id) return;
  const box = document.getElementById('order-detail');
  box.style.display = 'block';
  box.innerHTML = '<div class="loading-state">Carregando pedido...</div>';
  const { res, data } = await api('/api/v1/admin/orders/' + encodeURIComponent(id));
  if (!res.ok || !data?.success) {
    box.innerHTML = '<div class="notice warn">Erro ao carregar pedido.</div>';
    return;
  }
  const o = data.data.order;
  const items = (o.items || [])
    .map(
      (i) =>
        '<li>' +
        escapeHtml(i.productNameSnapshot) +
        ' / ' +
        escapeHtml(i.sizeSnapshot) +
        ' x' +
        i.quantity +
        ' - ' +
        escapeHtml(formatMoney(i.lineTotalCents, 'BRL')) +
        '</li>',
    )
    .join('');
  box.innerHTML =
    '<div class="panel-head"><h2>Pedido ' +
    escapeHtml(o.code) +
    '</h2><span class="muted">' +
    escapeHtml(o.status) +
    ' / ' +
    escapeHtml(o.paymentStatus) +
    '</span></div>' +
    '<p class="muted">Cliente: ' +
    escapeHtml(o.customerNameSnapshot || '-') +
    ' (' +
    escapeHtml(o.customerEmailSnapshot || '-') +
    ') ' +
    escapeHtml(o.customerPhoneSnapshot || '') +
    '</p>' +
    '<p class="muted">Endereço: ' +
    escapeHtml(
      [
        o.shippingStreet,
        o.shippingNumber,
        o.shippingDistrict,
        o.shippingCity,
        o.shippingState,
        o.shippingCep,
      ]
        .filter(Boolean)
        .join(', '),
    ) +
    '</p>' +
    '<ul style="margin:10px 0 10px 18px;">' +
    items +
    '</ul>' +
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;align-items:end;">' +
    '<label>Status<select id="od-status">' +
    [
      'DRAFT',
      'AWAITING_SHIPPING',
      'PENDING',
      'CONFIRMED',
      'PAID',
      'PICKING',
      'SHIPPED',
      'DELIVERED',
      'CANCELED',
      'PAYMENT_REVIEW',
    ]
      .map(
        (s) =>
          '<option value="' + s + '"' + (s === o.status ? ' selected' : '') + '>' + s + '</option>',
      )
      .join('') +
    '</select></label>' +
    '<label>Rastreio<input id="od-track" value="' +
    escapeHtml(o.trackingCode || '') +
    '" /></label>' +
    '<label>Transportadora/serviço<input id="od-shipservice" value="' +
    escapeHtml(o.shippingServiceName || '') +
    '" /></label>' +
    '<label>Nota admin<input id="od-note" value="' +
    escapeHtml(o.adminNote || '') +
    '" /></label>' +
    '<button class="nav-item active" id="od-save" type="button">Salvar</button>' +
    '</div><div id="od-msg" class="notice" style="display:none;margin-top:10px;"></div>';
  document.getElementById('od-save').addEventListener('click', async () => {
    const body = {
      status: document.getElementById('od-status').value,
      trackingCode: document.getElementById('od-track').value,
      shippingServiceName: document.getElementById('od-shipservice').value,
      adminNote: document.getElementById('od-note').value,
    };
    const r = await api('/api/v1/admin/orders/' + encodeURIComponent(o.id) + '/status', {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    const msg = document.getElementById('od-msg');
    msg.style.display = 'block';
    if (!r.res.ok || !r.data?.success) {
      msg.className = 'notice warn';
      msg.textContent = r.data?.error?.message || 'Falha ao salvar.';
      return;
    }
    msg.className = 'notice ok';
    msg.textContent = 'Pedido atualizado.';
    await loadAdminOrders();
    await loadSummary();
  });
}

async function loadCustomers() {
  const loading = document.getElementById('customers-loading');
  const wrap = document.getElementById('customers-table-wrap');
  const tbody = document.getElementById('customers-tbody');
  const meta = document.getElementById('customers-meta');
  if (!loading) return;
  loading.style.display = 'block';
  wrap.style.display = 'none';
  tbody.innerHTML = '';
  const q = (document.getElementById('customers-q')?.value || '').trim();
  const { res, data } = await api(
    '/api/v1/admin/customers' + (q ? '?q=' + encodeURIComponent(q) : ''),
  );
  loading.style.display = 'none';
  if (!res.ok || !data?.success) {
    showNotice(data?.error?.message || 'Erro ao carregar clientes.', 'warn');
    return;
  }
  const items = data.data.items || [];
  meta.textContent = items.length + ' cliente(s)';
  for (const c of items) {
    const tr = document.createElement('tr');
    tr.innerHTML =
      '<td>' +
      escapeHtml(c.fullName || '-') +
      '</td><td>' +
      escapeHtml(c.email) +
      '</td><td>' +
      escapeHtml(c.phone || '-') +
      '</td><td>' +
      (c.hasPassword ? 'Sim' : 'Pendente') +
      '</td><td>' +
      (c.ordersCount ?? 0) +
      '</td><td>' +
      escapeHtml(formatDate(c.createdAt)) +
      '</td>';
    tbody.appendChild(tr);
  }
  wrap.style.display = 'block';
}

async function loadPaymentSettings() {
  const box = document.getElementById('settings-current');
  const msg = document.getElementById('settings-msg');
  if (!box) return;
  box.textContent = 'Carregando...';
  if (msg) msg.style.display = 'none';
  const { res, data } = await api('/api/v1/admin/settings/payments/mercadopago');
  if (!res.ok || !data?.success) {
    box.textContent = data?.error?.message || 'Não foi possível carregar configurações.';
    return;
  }
  const c = data.data.config || {};
  box.innerHTML =
    '<strong>Status:</strong> ' +
    (c.configured ? 'Configurado' : 'Não configurado') +
    ' | <strong>Ambiente:</strong> ' +
    escapeHtml(c.environment || '-') +
    ' | <strong>Public Key:</strong> ' +
    escapeHtml(c.publicKey || '-') +
    ' | <strong>Access Token:</strong> ' +
    escapeHtml(c.accessTokenMasked || 'não informado') +
    ' | <strong>Webhook Secret:</strong> ' +
    escapeHtml(c.webhookSecretMasked || 'não informado') +
    ' | <strong>Ativa:</strong> ' +
    (c.isActive ? 'Sim' : 'Não');
  if (c.environment) document.getElementById('mp-env').value = c.environment;
  if (c.publicKey) document.getElementById('mp-public-key').value = c.publicKey;
  document.getElementById('mp-active').value = String(!!c.isActive);
}
function setupPaymentSettingsForm() {
  const form = document.getElementById('mp-settings-form');
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('settings-msg');
    msg.style.display = 'none';
    const body = {
      environment: document.getElementById('mp-env').value,
      publicKey: document.getElementById('mp-public-key').value.trim(),
      accessToken: document.getElementById('mp-access-token').value.trim(),
      webhookSecret: document.getElementById('mp-webhook-secret').value.trim(),
      isActive: document.getElementById('mp-active').value === 'true',
    };
    const { res, data } = await api('/api/v1/admin/settings/payments/mercadopago', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
    msg.style.display = 'block';
    if (!res.ok || !data?.success) {
      msg.className = 'notice warn';
      msg.textContent = data?.error?.message || 'Falha ao salvar.';
      return;
    }
    msg.className = 'notice ok';
    msg.textContent = 'Configuração salva. Segredos mascarados.';
    document.getElementById('mp-access-token').value = '';
    document.getElementById('mp-webhook-secret').value = '';
    await loadPaymentSettings();
  });
  document.getElementById('mp-validate-btn')?.addEventListener('click', async () => {
    const msg = document.getElementById('settings-msg');
    msg.style.display = 'block';
    msg.className = 'notice';
    msg.textContent = 'Validando conexão...';
    const { res, data } = await api('/api/v1/admin/settings/payments/mercadopago/validate', {
      method: 'POST',
    });
    if (!res.ok || !data?.success) {
      msg.className = 'notice warn';
      msg.textContent = data?.error?.message || 'Falha na validação.';
      return;
    }
    msg.className = 'notice ok';
    msg.textContent =
      'Conexão validada (sandbox). Conta: ' +
      (data.data?.account?.id ?? '-') +
      ' / ' +
      (data.data?.account?.site_id ?? '-');
  });
  document.getElementById('mp-delete-btn')?.addEventListener('click', async () => {
    if (!confirm('Remover credenciais salvas do Mercado Pago?')) return;
    const msg = document.getElementById('settings-msg');
    const { res, data } = await api('/api/v1/admin/settings/payments/mercadopago', {
      method: 'DELETE',
    });
    msg.style.display = 'block';
    if (!res.ok || !data?.success) {
      msg.className = 'notice warn';
      msg.textContent = data?.error?.message || 'Falha ao remover.';
      return;
    }
    msg.className = 'notice ok';
    msg.textContent = 'Credenciais removidas.';
    await loadPaymentSettings();
  });
}
function setupNav() {
  const buttons = Array.from(document.querySelectorAll('.nav-item[data-view]'));
  const overview = document.getElementById('view-overview');
  const future = document.getElementById('view-future');
  const shipping = document.getElementById('view-shipping');
  const products = document.getElementById('view-products');
  const collections = document.getElementById('view-collections');
  const gallery = document.getElementById('view-gallery');
  const finance = document.getElementById('view-finance');
  const reports = document.getElementById('view-reports');
  const inventory = document.getElementById('view-inventory');
  const futureTitle = document.getElementById('future-title');
  const pageTitle = document.getElementById('page-title');
  const labels = {
    overview: 'VisÃ£o geral',
    shipping: 'Frete',
    products: 'Produtos',
    collections: 'Coleções',
    gallery: 'Galeria',
    finance: 'Financeiro',
    reports: 'Relatórios',
    orders: 'Pedidos',
    inventory: 'Estoque',
  };

  buttons.forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      buttons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const view = btn.getAttribute('data-view');
      if (overview) overview.style.display = view === 'overview' ? 'block' : 'none';
      if (shipping) shipping.style.display = view === 'shipping' ? 'block' : 'none';
      if (products) products.style.display = view === 'products' ? 'block' : 'none';
      if (collections) collections.style.display = view === 'collections' ? 'block' : 'none';
      if (gallery) gallery.style.display = view === 'gallery' ? 'block' : 'none';
      if (finance) finance.style.display = view === 'finance' ? 'block' : 'none';
      if (reports) reports.style.display = view === 'reports' ? 'block' : 'none';
      if (inventory) inventory.style.display = view === 'inventory' ? 'block' : 'none';
      if (future) future.style.display = view === 'orders' ? 'block' : 'none';
      pageTitle.textContent = labels[view] || 'MÃ³dulo';
      if (view === 'shipping') await loadShippingOrders();
      if (view === 'products') {
        await Promise.all([loadCategories(), loadSizes(), loadCollections()]);
        await loadProducts();
      }
      if (view === 'collections') {
        await Promise.all([loadCategories(), loadCollections()]);
      }
      if (view === 'gallery') {
        await Promise.all([loadCategories(), loadProducts(), loadCollections()]);
        await loadGallery();
      }
      if (view === 'finance') await loadFinance();
      if (view === 'reports') await loadSalesReports();
      if (view === 'inventory') {
        await Promise.all([loadStock(), loadMovements(), loadSummary()]);
      }
      if (view === 'orders') {
        futureTitle.textContent = 'Pedidos';
      }
      sidebar.classList.remove('open');
      mobileMenuBtn.setAttribute('aria-expanded', 'false');
    });
  });
}

async function logout() {
  try {
    await api('/api/v1/admin/auth/logout', { method: 'POST' });
  } finally {
    window.location.replace('/admin/login/');
  }
}

mobileMenuBtn.addEventListener('click', () => {
  const open = sidebar.classList.toggle('open');
  mobileMenuBtn.setAttribute('aria-expanded', String(open));
});

logoutBtn.addEventListener('click', logout);
setupNav();
setupStockForm();
setupProductForm();
setupCollectionForm();
setupPeriodFilters();
setupGalleryForm();
setupVariantForm();
setupPaymentSettingsForm();

(async function init() {
  const admin = await requireSession();
  if (!admin) return;
  renderAdmin(admin);
  await Promise.all([loadSummary(), loadRecentOrders()]);
})();
