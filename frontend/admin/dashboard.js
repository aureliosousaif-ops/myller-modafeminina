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
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(Number(cents) / 100);
}

function formatDate(iso) {
  if (!iso) return 'â€”';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'â€”';
  return d.toLocaleString('pt-BR');
}

function statusClass(value) {
  return String(value || '').toLowerCase();
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'X-Requested-With': 'fetch', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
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
  document.getElementById('metric-paid-revenue').textContent = formatMoney(s.paidRevenueCents ?? 0, 'BRL');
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
  loading.style.display = 'block'; empty.style.display = 'none'; wrap.style.display = 'none'; tbody.innerHTML = '';
  const { res, data } = await api('/api/v1/admin/orders/awaiting-shipping');
  loading.style.display = 'none';
  if (!res.ok || !data?.success) {
    showNotice(data?.error?.message || 'NÃ£o foi possÃ­vel carregar pedidos aguardando frete.', 'warn');
    empty.style.display = 'block'; empty.textContent = 'Erro ao carregar.'; return;
  }
  const items = data.data.items || [];
  meta.textContent = items.length + ' pedido(s)';
  if (!items.length) { empty.style.display = 'block'; return; }
  for (const o of items) {
    const tr = document.createElement('tr');
    const dest = [o.shippingCity, o.shippingState, o.shippingCep].filter(Boolean).join(' / ');
    tr.innerHTML = `
      <td>${escapeHtml(o.code)}</td>
      <td>${escapeHtml(formatDate(o.createdAt))}</td>
      <td>${escapeHtml(dest || '-') }</td>
      <td>${escapeHtml(formatMoney(o.subtotalCents, 'BRL'))}</td>
      <td><input type="number" min="0" step="0.01" value="0" data-ship-input="${escapeHtml(o.id)}" style="width:110px" /></td>
      <td><button type="button" class="nav-item" data-ship-save="${escapeHtml(o.id)}">Salvar frete</button></td>
    `;
    tbody.appendChild(tr);
  }
  tbody.querySelectorAll('[data-ship-save]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-ship-save');
      const input = tbody.querySelector('[data-ship-input="' + CSS.escape(id) + '"]');
      const reais = Number(input.value);
      if (!Number.isFinite(reais) || reais < 0) { showNotice('Valor de frete invÃ¡lido.', 'warn'); return; }
      const shippingCents = Math.round(reais * 100);
      btn.disabled = true;
      const { res, data } = await api('/api/v1/admin/orders/' + encodeURIComponent(id) + '/shipping', { method: 'PATCH', body: JSON.stringify({ shippingCents }) });
      btn.disabled = false;
      if (!res.ok || !data?.success) { showNotice(data?.error?.message || 'Falha ao salvar frete.', 'warn'); return; }
      showNotice('Frete cotado para ' + (data.data?.order?.code || 'pedido') + '. Pagamento liberado.', '');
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

async function loadCategories() {
  const sel = document.getElementById('product-category');
  if (!sel) return;
  const {res,data} = await api('/api/v1/admin/categories');
  if(!res.ok||!data?.success) return;
  _categoriesCache = data.data.items || [];
  const current = sel.value;
  sel.innerHTML = '<option value="">Selecione...</option>' + _categoriesCache.map(c=>'<option value="'+escapeHtml(c.id)+'">'+escapeHtml(c.name)+'</option>').join('');
  if (current) sel.value = current;
}

async function loadSizes() {
  const sel = document.getElementById('variant-size');
  if (!sel) return;
  const {res,data} = await api('/api/v1/admin/sizes');
  if(!res.ok||!data?.success) return;
  _sizesCache = data.data.items || [];
  const current = sel.value;
  sel.innerHTML = '<option value="">Selecione...</option>' + _sizesCache.map(s=>'<option value="'+escapeHtml(s.id)+'">'+escapeHtml(s.label)+'</option>').join('');
  if (current) sel.value = current;
}

function renderVariantsForSelectedProduct() {
  const wrap = document.getElementById('variants-table-wrap');
  const tbody = document.getElementById('variants-tbody');
  const meta = document.getElementById('variants-meta');
  if (!wrap || !tbody || !meta) return;
  const p = _productsCache.find(x=>x.id===_selectedProductId);
  if (!p) { meta.textContent = 'Selecione um produto para editar.'; wrap.style.display='none'; tbody.innerHTML=''; return; }
  meta.textContent = 'Produto: ' + p.name;
  const variants = p.variants || [];
  if (!variants.length) { wrap.style.display='none'; tbody.innerHTML=''; meta.textContent = 'Produto: ' + p.name + ' (sem variantes)'; return; }
  tbody.innerHTML = '';
  for (const v of variants) {
    const inv = v.inventory || {};
    const tr = document.createElement('tr');
    tr.innerHTML = '<td>'+escapeHtml(v.size?.label||'—')+'</td><td>'+(v.isActive?'Sim':'Não')+'</td><td>'+(inv.quantityOnHand??0)+'</td><td>'+(inv.quantityReserved??0)+'</td><td>'+(inv.minStock??0)+'</td><td><button class="nav-item" data-toggle-variant="'+escapeHtml(v.id)+'" data-variant-active="'+(v.isActive?'1':'0')+'">'+(v.isActive?'Desativar':'Ativar')+'</button></td>';
    tbody.appendChild(tr);
  }
  tbody.querySelectorAll('[data-toggle-variant]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-toggle-variant');
      const isActive = btn.getAttribute('data-variant-active') === '1';
      btn.disabled = true;
      const {res,data} = await api('/api/v1/admin/variants/'+encodeURIComponent(id), { method:'PATCH', body: JSON.stringify({ isActive: !isActive }) });
      btn.disabled = false;
      const msg = document.getElementById('variant-form-msg');
      if(!res.ok||!data?.success){ msg.className='notice warn'; msg.textContent=data?.error?.message||'Falha ao atualizar variante.'; msg.style.display='block'; return; }
      msg.className='notice ok'; msg.textContent='Variante atualizada.'; msg.style.display='block';
      await loadProducts();
      renderVariantsForSelectedProduct();
    });
  });
  wrap.style.display='block';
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
  document.getElementById('product-price-pix').value = p?.pricePixCents ?? '';
  document.getElementById('product-price-normal').value = p?.priceNormalCents ?? '';
  document.getElementById('product-active').value = String(p?.isActive ?? true);
  document.getElementById('product-description').value = p?.description || '';
  const imgs = (p?.images || []).map(img => img.url + (img.altText ? ' | ' + img.altText : '')).join('\n');
  document.getElementById('product-images').value = imgs;
  renderVariantsForSelectedProduct();
}

function readProductForm() {
  const name = document.getElementById('product-name').value.trim();
  const slug = document.getElementById('product-slug').value.trim();
  const externalKey = document.getElementById('product-external-key').value.trim();
  const categoryId = document.getElementById('product-category').value;
  const section = document.getElementById('product-section').value;
  const pricePixCents = Number(document.getElementById('product-price-pix').value);
  const priceNormalRaw = document.getElementById('product-price-normal').value;
  const priceNormalCents = priceNormalRaw === '' ? null : Number(priceNormalRaw);
  const isActive = document.getElementById('product-active').value === 'true';
  const description = document.getElementById('product-description').value.trim();
  const imagesRaw = document.getElementById('product-images').value.split('\n').map(s=>s.trim()).filter(Boolean);
  const images = imagesRaw.map((line, idx) => {
    const parts = line.split('|');
    return { url: parts[0].trim(), altText: (parts[1]||'').trim() || null, isPrimary: idx === 0 };
  });
  return { name, slug, externalKey, categoryId, section, pricePixCents, priceNormalCents, isActive, description: description || null, images };
}

async function loadProducts() {
  const loading = document.getElementById('products-loading');
  const empty = document.getElementById('products-empty');
  const wrap = document.getElementById('products-table-wrap');
  const tbody = document.getElementById('products-tbody');
  const meta = document.getElementById('products-meta');
  if(!loading) return;
  loading.style.display='block'; empty.style.display='none'; wrap.style.display='none'; tbody.innerHTML='';
  const {res,data} = await api('/api/v1/admin/products');
  loading.style.display='none';
  if(!res.ok||!data?.success){ empty.style.display='block'; empty.textContent=data?.error?.message||'Erro ao carregar produtos.'; return; }
  const items=data.data.items||[]; _productsCache = items;
  meta.textContent=items.length+' produto(s)';
  if(!items.length){ empty.style.display='block'; return; }
  for(const p of items){
    const tr=document.createElement('tr');
    const stockTxt=(p.variants||[]).map(v=>escapeHtml(v.size?.label||'?')+': '+(((v.inventory?.quantityOnHand??0)-(v.inventory?.quantityReserved??0)))).join(', ') || 'â€”';
    tr.innerHTML = '<td>'+escapeHtml(p.name)+'<div class="muted">'+escapeHtml(p.externalKey||'')+' Â· '+escapeHtml(p.slug||'')+'</div></td><td>'+escapeHtml(p.category?.name||'â€”')+'</td><td>'+escapeHtml(formatMoney(p.pricePixCents,'BRL'))+'</td><td>'+(p.isActive?'Sim':'NÃ£o')+'</td><td>'+stockTxt+'</td><td><div style="display:flex;gap:6px;flex-wrap:wrap;"><button class="nav-item" data-edit-product="'+escapeHtml(p.id)+'">Editar</button><button class="nav-item" data-toggle-product="'+escapeHtml(p.id)+'">'+(p.isActive?'Desativar':'Ativar')+'</button></div></td>';
    tbody.appendChild(tr);
  }
  tbody.querySelectorAll('[data-edit-product]').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      const id=btn.getAttribute('data-edit-product');
      const p=_productsCache.find(x=>x.id===id);
      if(p){ fillProductForm(p); showNotice('Editando produto: '+p.name, ''); window.scrollTo({top:0,behavior:'smooth'}); }
    });
  });
  tbody.querySelectorAll('[data-toggle-product]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const id=btn.getAttribute('data-toggle-product'); btn.disabled=true;
      const {res,data}=await api('/api/v1/admin/products/'+encodeURIComponent(id)+'/toggle-active',{method:'POST'});
      btn.disabled=false;
      if(!res.ok||!data?.success){ showNotice(data?.error?.message||'Falha ao atualizar produto.','warn'); return; }
      showNotice('Produto atualizado.',''); await loadProducts(); await loadSummary();
    });
  });
  wrap.style.display='block';
  renderVariantsForSelectedProduct();
}

function setupProductForm() {
  const form = document.getElementById('product-form');
  const resetBtn = document.getElementById('product-form-reset');
  if (!form) return;
  resetBtn?.addEventListener('click', ()=>{ fillProductForm(null); const m=document.getElementById('product-form-msg'); m.style.display='none'; });
  form.addEventListener('submit', async (e)=>{
    e.preventDefault();
    const msg = document.getElementById('product-form-msg');
    msg.style.display='none';
    const id = document.getElementById('product-id').value.trim();
    const body = readProductForm();
    if (!body.name || !body.slug || !body.externalKey || !body.categoryId || !Number.isFinite(body.pricePixCents) || body.pricePixCents < 0) {
      msg.className='notice warn'; msg.textContent='Preencha os campos obrigatÃ³rios corretamente.'; msg.style.display='block'; return;
    }
    const path = id ? '/api/v1/admin/products/' + encodeURIComponent(id) : '/api/v1/admin/products';
    const method = id ? 'PATCH' : 'POST';
    const {res,data} = await api(path, { method, body: JSON.stringify(body) });
    if(!res.ok||!data?.success){ msg.className='notice warn'; msg.textContent=data?.error?.message||'Falha ao salvar produto.'; msg.style.display='block'; return; }
    msg.className='notice ok'; msg.textContent = id ? 'Produto atualizado com sucesso.' : 'Produto criado com sucesso.'; msg.style.display='block';
    if (!id) fillProductForm(null);
    await Promise.all([loadProducts(), loadSummary()]);
  });
}

async function loadStock() {
  const loading=document.getElementById('stock-loading'); const wrap=document.getElementById('stock-table-wrap'); const tbody=document.getElementById('stock-tbody'); const meta=document.getElementById('stock-meta');
  if(!loading) return;
  loading.style.display='block'; wrap.style.display='none'; tbody.innerHTML='';
  const {res,data}=await api('/api/v1/admin/stock');
  loading.style.display='none';
  if(!res.ok||!data?.success){ showNotice(data?.error?.message||'Erro ao carregar estoque.','warn'); return; }
  const items=data.data.items||[]; meta.textContent=items.length+' variante(s)';
  const sel = document.getElementById('move-variant-id');
  const prev = sel?.value || '';
  if (sel) sel.innerHTML = '<option value="">Selecione...</option>' + items.map(i=>'<option value="'+escapeHtml(i.variantId)+'">'+escapeHtml(i.productName+' / '+i.size+' (disp: '+i.available+')')+'</option>').join('');
  if (sel && prev) sel.value = prev;
  for(const i of items){
    const tr=document.createElement('tr');
    const low = i.lowStock ? ' style="color:#b42318;font-weight:600;"' : '';
    tr.innerHTML='<td>'+escapeHtml(i.productName)+'</td><td>'+escapeHtml(i.size)+'</td><td>'+i.quantityOnHand+'</td><td>'+i.quantityReserved+'</td><td'+low+'>'+i.available+'</td><td>'+i.minStock+'</td><td style="font-size:11px">'+escapeHtml(i.variantId)+'</td>';
    tbody.appendChild(tr);
  }
  wrap.style.display='block';
}

async function loadMovements() {
  const loading=document.getElementById('moves-loading'); const wrap=document.getElementById('moves-table-wrap'); const tbody=document.getElementById('moves-tbody');
  if(!loading) return;
  loading.style.display='block'; wrap.style.display='none'; tbody.innerHTML='';
  const {res,data}=await api('/api/v1/admin/stock/movements?limit=30');
  loading.style.display='none';
  if(!res.ok||!data?.success){ return; }
  const items=data.data.items||[];
  for(const m of items){
    const tr=document.createElement('tr');
    const prod=(m.variant?.product?.name||'â€”')+' / '+(m.variant?.size?.label||'');
    tr.innerHTML='<td>'+escapeHtml(formatDate(m.createdAt))+'</td><td>'+escapeHtml(prod)+'</td><td>'+escapeHtml(m.type)+'</td><td>'+m.quantity+'</td><td>'+escapeHtml(m.reason||'')+'</td><td>'+escapeHtml(m.createdByAdmin?.name||'â€”')+'</td>';
    tbody.appendChild(tr);
  }
  wrap.style.display='block';
}

function setupVariantForm() {
  const form = document.getElementById('variant-form');
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('variant-form-msg');
    msg.style.display='none';
    if (!_selectedProductId) { msg.className='notice warn'; msg.textContent='Selecione um produto para editar antes de adicionar variante.'; msg.style.display='block'; return; }
    const body = {
      sizeId: document.getElementById('variant-size').value,
      minStock: Number(document.getElementById('variant-min-stock').value || 0),
      initialQuantityOnHand: Number(document.getElementById('variant-initial-qty').value || 0),
    };
    if (!body.sizeId) { msg.className='notice warn'; msg.textContent='Selecione um tamanho.'; msg.style.display='block'; return; }
    const {res,data} = await api('/api/v1/admin/products/' + encodeURIComponent(_selectedProductId) + '/variants', { method:'POST', body: JSON.stringify(body) });
    if(!res.ok||!data?.success){ msg.className='notice warn'; msg.textContent=data?.error?.message||'Falha ao criar variante.'; msg.style.display='block'; return; }
    msg.className='notice ok'; msg.textContent='Variante criada.'; msg.style.display='block';
    form.reset(); document.getElementById('variant-min-stock').value='0'; document.getElementById('variant-initial-qty').value='0';
    await Promise.all([loadProducts(), loadSummary()]);
    renderVariantsForSelectedProduct();
  });
}

function setupStockForm(){
  const form=document.getElementById('stock-move-form'); if(!form) return;
  form.addEventListener('submit', async (e)=>{
    e.preventDefault();
    const msg=document.getElementById('stock-move-msg'); msg.style.display='none';
    const body={ variantId:document.getElementById('move-variant-id').value.trim(), type:document.getElementById('move-type').value, quantity:Number(document.getElementById('move-qty').value), reason:document.getElementById('move-reason').value.trim() };
    const {res,data}=await api('/api/v1/admin/stock/movements',{method:'POST', body:JSON.stringify(body)});
    if(!res.ok||!data?.success){ msg.className='notice warn'; msg.textContent=data?.error?.message||'Falha ao registrar movimentaÃ§Ã£o.'; msg.style.display='block'; return; }
    msg.className='notice'; msg.textContent='MovimentaÃ§Ã£o registrada.'; msg.style.display='block';
    form.reset(); document.getElementById('move-qty').value='1';
    await Promise.all([loadStock(), loadMovements(), loadSummary()]);
  });
}
function setupNav() {
  const buttons = Array.from(document.querySelectorAll('.nav-item[data-view]'));
  const overview = document.getElementById('view-overview');
  const future = document.getElementById('view-future');
  const shipping = document.getElementById('view-shipping');
  const products = document.getElementById('view-products');
  const inventory = document.getElementById('view-inventory');
  const futureTitle = document.getElementById('future-title');
  const pageTitle = document.getElementById('page-title');
  const labels = { overview: 'VisÃ£o geral', shipping: 'Frete', products: 'Produtos', orders: 'Pedidos', inventory: 'Estoque' };

  buttons.forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      buttons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const view = btn.getAttribute('data-view');
      if (overview) overview.style.display = view === 'overview' ? 'block' : 'none';
      if (shipping) shipping.style.display = view === 'shipping' ? 'block' : 'none';
      if (products) products.style.display = view === 'products' ? 'block' : 'none';
      if (inventory) inventory.style.display = view === 'inventory' ? 'block' : 'none';
      if (future) future.style.display = (view === 'orders') ? 'block' : 'none';
      pageTitle.textContent = labels[view] || 'MÃ³dulo';
      if (view === 'shipping') await loadShippingOrders();
      if (view === 'products') { await Promise.all([loadCategories(), loadSizes()]); await loadProducts(); }
      if (view === 'inventory') { await Promise.all([loadStock(), loadMovements(), loadSummary()]); }
      if (view === 'orders') { futureTitle.textContent = 'Pedidos'; }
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
setupVariantForm();

(async function init() {
  const admin = await requireSession();
  if (!admin) return;
  renderAdmin(admin);
  await Promise.all([loadSummary(), loadRecentOrders()]);
})();
