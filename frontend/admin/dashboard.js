const nameEl = document.getElementById('admin-name');
const roleEl = document.getElementById('admin-role');
const emailEl = document.getElementById('admin-email');
const noticeEl = document.getElementById('global-notice');
const logoutBtn = document.getElementById('logout-btn');
const mobileMenuBtn = document.getElementById('mobile-menu-btn');
const sidebar = document.getElementById('sidebar');

// Matriz de permissões por role baseada na implementação backend.
// Define o que cada role pode ver/acessar no painel administrativo.
// Padrão: ocultado quando a permissão não estiver autorizada.
const PERMISSIONS = {
  ADMIN: {
    dashboard: true,
    recentOrders: true,
    pendingShipping: true,
    quoteShipping: true,
  },
  MANAGER: {
    dashboard: true,
    recentOrders: true,
    pendingShipping: true,
    quoteShipping: false,
  },
  OPERATOR: {
    dashboard: true,
    recentOrders: true,
    pendingShipping: false,
    quoteShipping: false,
  },
  // Role desconhecida ou indefinida: acesso negado por padrão
  DEFAULT: {
    dashboard: false,
    recentOrders: false,
    pendingShipping: false,
    quoteShipping: false,
  },
};

// Elementos de navegação do sidebar
const navButtons = Array.from(document.querySelectorAll('.nav-item[data-view]'));
const overviewView = document.getElementById('view-overview');
const shippingView = document.getElementById('view-shipping');
const futureView = document.getElementById('view-future');
const pageTitle = document.getElementById('page-title');

// Função para determinar permissões baseadas na role
function getPermissions(role) {
  if (!role) return PERMISSIONS.DEFAULT;

  if (role === 'ADMIN') return PERMISSIONS.ADMIN;
  if (role === 'MANAGER') return PERMISSIONS.MANAGER;
  if (role === 'OPERATOR') return PERMISSIONS.OPERATOR;

  // Role desconhecida: acesso negado por padrão
  return PERMISSIONS.DEFAULT;
}

// Função para aplicar o estado visual dos botões de navegação
function applyNavState(permissions) {
  // Botão Visão geral (sempre disponível quando há sessão ativa)
  const overviewBtn = navButtons.find((b) => b.getAttribute('data-view') === 'overview');
  if (overviewBtn) {
    overviewBtn.style.display = permissions.dashboard ? 'inline-block' : 'none';
    overviewBtn.disabled = !permissions.dashboard;
  }

  // Botão Frete (visível apenas para ADMIN e MANAGER)
  const shippingBtn = navButtons.find((b) => b.getAttribute('data-view') === 'shipping');
  if (shippingBtn) {
    // Frete é mostrado se pendingShipping for true (ADMIN e MANAGER)
    shippingBtn.style.display = permissions.pendingShipping ? 'inline-block' : 'none';
    shippingBtn.disabled = !permissions.pendingShipping;
  }

  // Título da página
  if (pageTitle) {
    const labels = { overview: 'Visão geral', shipping: 'Frete', products: 'Produtos', orders: 'Pedidos', inventory: 'Estoque' };
    pageTitle.textContent = permissions.dashboard ? 'Visão geral' : 'Módulo';
  }
}

// Função para obter a role do usuário da sessão
// Função para obter a role do usuário da sessão
async function getUserRole() {
  try {
    const res = await fetch('/api/v1/admin/auth/me', { credentials: 'include' });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) return null;
    return data.data?.admin?.role || null;
  } catch {
    return null;
  }
}

// Função para verificar se o usuário tem permissão para uma operação
function hasPermission(permissions, key) {
  return permissions[key] !== false;
}

// Verifica sessão e retorna admin (compatível com resposta {success,data.admin})
async function requireSession() {
  try {
    const res = await fetch('/api/v1/admin/auth/me', { credentials: 'include' });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      window.location.replace('/admin/login/');
      return null;
    }
    return data.data.admin;
  } catch {
    window.location.replace('/admin/login/');
    return null;
  }
}

// Função principal de inicialização
async function initAdmin() {
  const admin = await requireSession();
  if (!admin) return;

  // Exibir dados do admin
  renderAdmin(admin);

  // Obter permissões baseadas na role
  const permissions = getPermissions(admin.role);

  // Aplicar estado visual da navegação (ocultar/mostrar botões)
  applyNavState(permissions);

  // Carregar dados do dashboard (o backend já verifica permissão nas rotas)
  await Promise.all([loadSummary(), loadRecentOrders()]);
}

// Inicializar ao carregar
initAdmin();

// Função renderAdmin mantida da original
function renderAdmin(admin) {
  nameEl.textContent = admin.name || 'Administrador';
  roleEl.textContent = admin.role || '';
  emailEl.textContent = admin.email || '';
}

// Função formatMoney mantida da original
function formatMoney(cents, currency = 'BRL') {
  if (cents === null || cents === undefined || Number.isNaN(Number(cents))) return 'â€”';
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(Number(cents) / 100);
}

function fmtBRL(cents) {
  return formatMoney(cents, 'BRL');
}


// Função formatDate mantida da original
function formatDate(iso) {
  if (!iso) return 'â€”';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'â€”';
  return d.toLocaleString('pt-BR');
}

// Função statusClass mantida da original
function statusClass(value) {
  return String(value || '').toLowerCase();
}

// Função api mantida da original
// Conversão monetária centralizada (UI em reais <-> API em centavos)
function parseBRLToCents(value) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9,.-]/g, '').replace(/\.(?=\d{3}(?:\D|$))/g, '');
  const normalized = cleaned.replace(',', '.');
  const n = Number(normalized);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}
function centsToBRLInput(cents) {
  if (cents === null || cents === undefined || cents === '') return '';
  return (Number(cents) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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

function renderOrdersChart(items) {
  const svg = document.getElementById('chart-orders');
  if (!svg) return;
  const now = new Date();
  const period = Number(document.getElementById('dashboard-period')?.value || 30);
  const windowDays = Math.min(period, 30);
  const days = [];
  for (let i = windowDays - 1; i >= 0; i--) {
    const d = new Date(now); d.setDate(now.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    days.push({ key, label: d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }), count: 0 });
  }
  const map = new Map(days.map((d) => [d.key, d]));
  for (const o of (items || [])) {
    const k = String(o.createdAt || '').slice(0, 10);
    if (map.has(k)) map.get(k).count += 1;
  }
  const max = Math.max(1, ...days.map((d) => d.count));
  const W = 600, H = 260, pad = { l: 34, r: 10, t: 10, b: 34 }, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const bw = iw / days.length;
  let bars = '';
  days.forEach((d, i) => {
    const h = (d.count / max) * ih;
    const x = pad.l + i * bw + 2;
    const y = pad.t + ih - h;
    bars += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(2, bw - 4).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="3" fill="#285C80"><title>${d.label}: ${d.count} pedido(s)</title></rect>`;
    if (i % Math.ceil(days.length / 6) === 0 || i === days.length - 1) {
      bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" font-size="10" fill="#9AB0BE" text-anchor="middle">${d.label}</text>`;
    }
  });
  const grid = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const y = pad.t + ih - (t * ih); const v = Math.round(max * t);
    return `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="#24313b" />` +
      `<text x="${pad.l - 6}" y="${y + 3}" font-size="10" fill="#9AB0BE" text-anchor="end">${v}</text>`;
  }).join('');
  svg.innerHTML = `<rect x="0" y="0" width="${W}" height="${H}" fill="transparent"/>${grid}${bars}`;
}

function renderStatusChart(summary) {
  const svg = document.getElementById('chart-status');
  if (!svg) return;
  const data = [
    { label: 'Pagos', value: Number(summary?.paidOrders || 0), color: '#6fcf97' },
    { label: 'Pendentes', value: Number(summary?.pendingPaymentOrders || 0), color: '#D5B85A' },
    { label: 'Enviados', value: Number(summary?.shippedOrders || 0), color: '#A8D5EA' },
    { label: 'Cancelados', value: Number(summary?.canceledOrders || 0), color: '#d96c6c' },
  ];
  const total = data.reduce((a, b) => a + b.value, 0);
  const cx = 110, cy = 120, r = 78, ir = 46;
  if (!total) {
    svg.innerHTML = '<text x="160" y="130" text-anchor="middle" fill="#9AB0BE" font-size="13">Sem dados suficientes</text>';
    return;
  }
  let angle = -Math.PI / 2;
  const segs = data.filter((d) => d.value > 0).map((d) => {
    const a = (d.value / total) * Math.PI * 2;
    const x1 = cx + r * Math.cos(angle), y1 = cy + r * Math.sin(angle);
    const x2 = cx + r * Math.cos(angle + a), y2 = cy + r * Math.sin(angle + a);
    const x3 = cx + ir * Math.cos(angle + a), y3 = cy + ir * Math.sin(angle + a);
    const x4 = cx + ir * Math.cos(angle), y4 = cy + ir * Math.sin(angle);
    const large = a > Math.PI ? 1 : 0;
    const path = `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} L ${x3} ${y3} A ${ir} ${ir} 0 ${large} 0 ${x4} ${y4} Z`;
    angle += a;
    return `<path d="${path}" fill="${d.color}"><title>${d.label}: ${d.value}</title></path>`;
  }).join('');
  const legend = data.map((d, i) => `<rect x="210" y="${40 + i * 28}" width="10" height="10" rx="2" fill="${d.color}"/><text x="226" y="${49 + i * 28}" font-size="12" fill="#DCE8EF">${d.label} (${d.value})</text>`).join('');
  svg.innerHTML = `${segs}<text x="${cx}" y="${cy + 4}" text-anchor="middle" fill="#DCE8EF" font-size="14" font-weight="700">${total}</text><text x="${cx}" y="${cy + 20}" text-anchor="middle" fill="#9AB0BE" font-size="10">pedidos</text>${legend}`;
}

async function loadLowStock() {
  const el = document.getElementById('metric-low-stock');
  if (!el) return;
  try {
    const { res, data } = await api('/api/v1/admin/inventory?page=1&pageSize=100');
    if (!res.ok || !data?.success) { el.textContent = '—'; return; }
    const items = data.data.items || [];
    const low = items.filter((it) => {
      const q = Number(it.quantity ?? it.stock ?? 0);
      const min = Number(it.minQuantity ?? it.minimumQuantity ?? 2);
      return Number.isFinite(q) && q <= min;
    }).length;
    el.textContent = String(low);
  } catch { el.textContent = '—'; }
}

// Função loadSummary (dashboard)
async function loadSummary() {
  const { res, data } = await api('/api/v1/admin/dashboard/summary');
  if (!res.ok || !data?.success) {
    const msg = data?.error?.message || 'Não foi possível carregar os indicadores.';
    showNotice(msg, 'warn');
    return null;
  }
  const s = data.data;
  const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  setText('metric-total-products', s.totalProducts ?? '-');
  setText('metric-active-products', s.activeProducts ?? '-');
  setText('metric-total-orders', s.totalOrders ?? '-');
  setText('metric-pending-payment', s.pendingPaymentOrders ?? '-');
  setText('metric-paid-orders', s.paidOrders ?? '-');
  setText('metric-paid-revenue', fmtBRL(s.paidRevenueCents ?? 0));
  setText('metric-shipped-orders', s.shippedOrders ?? '-');
  setText('metric-canceled-orders', s.canceledOrders ?? '-');
  setText('metric-total-customers', s.totalCustomers ?? '-');
  setText('metric-recent-count', s.recentOrdersCount ?? '-');
  renderStatusChart(s);
  return s;
}

async function loadRecentOrders() {
  const loading = document.getElementById('orders-loading');
  const empty = document.getElementById('orders-empty');
  const wrap = document.getElementById('orders-table-wrap');
  const tbody = document.getElementById('orders-tbody');
  const meta = document.getElementById('orders-meta');
  if (!loading || !empty || !wrap || !tbody) return;
  loading.style.display = 'block';
  empty.style.display = 'none';
  wrap.style.display = 'none';
  tbody.innerHTML = '';

  const { res, data } = await api('/api/v1/admin/dashboard/recent-orders?page=1&pageSize=30');
  loading.style.display = 'none';
  if (!res.ok || !data?.success) {
    const msg = data?.error?.message || 'Não foi possível carregar os pedidos.';
    showNotice(msg, 'warn');
    empty.style.display = 'block';
    empty.textContent = 'Não foi possível carregar os pedidos no momento.';
    renderOrdersChart([]);
    return;
  }

  const allItems = data.data.items || [];
  const period = Number(document.getElementById('dashboard-period')?.value || 30);
  const cutoff = Date.now() - (period * 24 * 60 * 60 * 1000);
  const items = allItems.filter((o) => {
    const t = new Date(o.createdAt).getTime();
    return Number.isFinite(t) ? t >= cutoff : true;
  });
  const p = data.data.pagination;
  if (meta) meta.textContent = `${items.length} pedido(s) no período selecionado` + (p ? ` • ${p.total} no total` : '');
  renderOrdersChart(items);

  if (items.length === 0) {
    empty.style.display = 'block';
    empty.textContent = 'Nenhum pedido encontrado no período selecionado.';
    return;
  }

  for (const o of items.slice(0, 10)) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${escapeHtml(o.code)}</td>
      <td>${escapeHtml(formatDate(o.createdAt))}</td>
      <td>${escapeHtml(o.channel || '-')}</td>
      <td><span class="status ${statusClass(o.status)}">${escapeHtml(o.status || '-')}</span></td>
      <td><span class="status ${statusClass(o.paymentStatus)}">${escapeHtml(o.paymentStatus || '-')}</span></td>
      <td>${o.itemsCount ?? 0}</td>
      <td>${escapeHtml(fmtBRL(o.totalCents))}</td>
    `;
    tbody.appendChild(tr);
  }
  wrap.style.display = 'block';
}

// Função escapeHtml mantida da original
function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Função loadShippingOrders mantida da original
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
    showNotice(data?.error?.message || 'Não foi possível carregar pedidos aguardando frete.', 'warn');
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
      <td><input type="text" inputmode="decimal" placeholder="0,00" value="0,00" data-ship-input="${escapeHtml(o.id)}" class="input" style="width:120px" /></td>
      <td><button type="button" class="btn-primary" data-ship-save="${escapeHtml(o.id)}">Salvar frete</button></td>
    `;
    tbody.appendChild(tr);
  }
  tbody.querySelectorAll('[data-ship-save]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-ship-save');
      const input = tbody.querySelector('[data-ship-input="' + CSS.escape(id) + '"]');
      const shippingCents = parseBRLToCents(input.value);
      if (shippingCents === null || shippingCents < 0) {
        showNotice('Valor de frete inválido. Use formato 29,90.', 'warn');
        return;
      }
      btn.disabled = true;
      const { res, data } = await api('/api/v1/admin/orders/' + encodeURIComponent(id) + '/shipping', {
        method: 'PATCH',
        body: JSON.stringify({ shippingCents }),
      });
      btn.disabled = false;
      if (!res.ok || !data?.success) {
        showNotice(data?.error?.message || 'Falha ao salvar frete.', 'warn');
        return;
      }
      showNotice('Frete cotado para ' + (data.data?.order?.code || 'pedido') + '. Pagamento liberado.', '');
      await loadShippingOrders();
      await loadSummary();
    });
  });
  wrap.style.display = 'block';
}

// Função showNotice mantida da original
function showNotice(message, kind = '') {
  noticeEl.textContent = message;
  noticeEl.className = `notice ${kind}`.trim();
  noticeEl.style.display = message ? 'block' : 'none';
}

// Função logout mantida da original
async function logout() {
  try {
    await api('/api/v1/admin/auth/logout', { method: 'POST' });
  } finally {
    window.location.replace('/admin/login/');
  }
}

// Função setupNav (ajustada para suportar módulos admin)
function setupNav() {
  const buttons = Array.from(document.querySelectorAll('.nav-item[data-view]'));
  const overview = document.getElementById('view-overview');
  const future = document.getElementById('view-future');
  const shipping = document.getElementById('view-shipping');
  const products = document.getElementById('view-products');
  const orders = document.getElementById('view-orders');
  const inventory = document.getElementById('view-inventory');
  const customers = document.getElementById('view-customers');
  const categories = document.getElementById('view-categories');
  const futureTitle = document.getElementById('future-title');
  const pageTitle = document.getElementById('page-title');
  const labels = { overview: 'Visão geral', shipping: 'Frete', products: 'Produtos', orders: 'Pedidos', inventory: 'Estoque', customers: 'Clientes', categories: 'Categorias', cms: 'CMS' };

  buttons.forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      buttons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const view = btn.getAttribute('data-view');
      if (overview) overview.style.display = view === 'overview' ? 'block' : 'none';
      if (shipping) shipping.style.display = view === 'shipping' ? 'block' : 'none';
      if (products) products.style.display = view === 'products' ? 'block' : 'none';
      if (orders) orders.style.display = view === 'orders' ? 'block' : 'none';
      if (inventory) inventory.style.display = view === 'inventory' ? 'block' : 'none';
      if (customers) customers.style.display = view === 'customers' ? 'block' : 'none';
      if (categories) categories.style.display = view === 'categories' ? 'block' : 'none';
      const cms = document.getElementById('view-cms');
      if (cms) cms.style.display = view === 'cms' ? 'block' : 'none';
      const payments = document.getElementById('view-payments');
      if (payments) payments.style.display = view === 'payments' ? 'block' : 'none';
      const profile = document.getElementById('view-profile');
      if (profile) profile.style.display = view === 'profile' ? 'block' : 'none';
      const known = ['overview','shipping','products','orders','payments','inventory','customers','categories','cms','profile'];
      const isFuture = !known.includes(view);
      if (future) future.style.display = isFuture ? 'block' : 'none';
      if (pageTitle) pageTitle.textContent = labels[view] || 'Módulo';
      if (view === 'shipping') await loadShippingOrders();
      if (view === 'products') await renderProductsList();
      if (view === 'orders') await loadAdminOrders();
      if (view === 'inventory') await loadInventory();
      if (view === 'customers') await loadCustomers();
      if (view === 'categories') await loadCategories();
      if (view === 'cms') await loadCms();
      if (isFuture && futureTitle) { futureTitle.textContent = labels[view] || 'Módulo'; }
      sidebar.classList.remove('open');
      mobileMenuBtn.setAttribute('aria-expanded', 'false');
    });
  });
}

// Event listeners mantidos da original
logoutBtn.addEventListener('click', logout);
if (mobileMenuBtn && sidebar) {
  mobileMenuBtn.addEventListener('click', () => {
    const open = sidebar.classList.toggle('open');
    mobileMenuBtn.setAttribute('aria-expanded', String(open));
  });
}
setupNav();

// === MÓDULO DE GESTÃƒO DE PRODUTOS ===

// Estado do módulo de produtos
const productState = {
  currentPage: 1,
  pageSize: 10,
  searchTerm: '',
  statusFilter: 'todos',
  isLoading: false,
  editingId: null,
};

// Renderizar lista de produtos
async function renderProductsList() {
  const view = document.getElementById('view-products');
  if (!view || view.style.display === 'none') return;

  const loading = document.getElementById('products-loading') || createElement('div', { class: 'loading-state' }, 'Carregando produtos...', view);
  const tbody = document.getElementById('products-tbody');
  const empty = document.getElementById('products-empty');
  const pagination = document.getElementById('products-pagination');

  if (!tbody || !empty || !pagination) return;

  productState.isLoading = true;
  const btnNovo = document.getElementById('btn-novo-produto');
  if (btnNovo) btnNovo.disabled = true;

  try {
    const prismaUrl = '/api/v1/admin/products';
    const params = new URLSearchParams({
      page: productState.currentPage.toString(),
      pageSize: productState.pageSize.toString(),
    });
    if (productState.searchTerm) params.append('name', productState.searchTerm);
    if (productState.statusFilter !== 'todos') params.append('isActive', productState.statusFilter === 'ativo');

    const { res, data } = await api(`${prismaUrl}?${params}`, {});

    if (!res.ok || !data?.success) {
      showNotice('Não foi possível carregar os produtos.', 'warn');
      empty.textContent = 'Não foi possível carregar os produtos no momento.';
      empty.style.display = 'block';
      tbody.innerHTML = '';
      pagination.innerHTML = '';
      productState.isLoading = false;
      if (btnNovo) btnNovo.disabled = false;
      return;
    }

    const items = data.data.items || [];
    const paginationInfo = data.data.pagination || {};

    // Limpar tabela
    tbody.innerHTML = '';

    if (items.length === 0) {
      empty.style.display = 'block';
      empty.textContent = 'Nenhum produto encontrado.';
      pagination.innerHTML = '';
      productState.isLoading = false;
      if (btnNovo) btnNovo.disabled = false;
      return;
    }

    // Popular tabela
    for (const p of items) {
      const tr = document.createElement('tr');

      // Imagem
      const imgUrl = p.primaryImageUrl || (p.images && p.images.length > 0 ? p.images[0].url : '/assets/img/placeholder-product.svg');
      const tdImg = document.createElement('td');
      const img = document.createElement('img');
      img.src = imgUrl;
      img.alt = p.name;
      img.style.width = '60px';
      img.style.height = '80px';
      img.style.objectFit = 'cover';
      img.style.borderRadius = '4px';
      tdImg.appendChild(img);
      tr.appendChild(tdImg);

      // Nome
      const tdName = document.createElement('td');
      tdName.textContent = p.name;
      tr.appendChild(tdName);

      // Categoria
      const tdCategory = document.createElement('td');
      tdCategory.textContent = p.category ? p.category.name : 'â€”';
      tr.appendChild(tdCategory);

            // Preço Pix
      const tdPricePix = document.createElement('td');
      tdPricePix.textContent = (p.pricePixCents !== null && p.pricePixCents !== undefined) ? fmtBRL(p.pricePixCents) : '—';
      tr.appendChild(tdPricePix);

      // Preço Normal
      const tdPriceNormal = document.createElement('td');
      tdPriceNormal.textContent = (p.priceNormalCents !== null && p.priceNormalCents !== undefined) ? fmtBRL(p.priceNormalCents) : '—';
      tr.appendChild(tdPriceNormal);

      // Estoque
      const tdStock = document.createElement('td');
      // Estoque baseado na quantidade de variants ativos com inventory
      let totalStock = 0;
      if (p.variants && Array.isArray(p.variants)) {
        for (const v of p.variants) {
          if (v.inventory && v.inventory.quantityOnHand !== undefined) {
            totalStock += v.inventory.quantityOnHand;
          }
        }
      }
      tdStock.textContent = totalStock > 0 ? totalStock : 'â€”';
      tr.appendChild(tdStock);

      // Status
      const tdStatus = document.createElement('td');
      const statusClassMap = { true: 'status-pago', false: 'status-pendente' };
      const statusText = p.isActive ? 'Ativo' : 'Inativo';
      tdStatus.textContent = statusText;
      tdStatus.className = `status ${statusClassMap[p.isActive ? 'paid' : 'pending']}`;
      tr.appendChild(tdStatus);

      // Ações
      const tdActions = document.createElement('td');

      const btnToggle = document.createElement('button');
      btnToggle.textContent = p.isActive ? 'Desativar' : 'Ativar';
      btnToggle.className = 'btn btn-ghost small';
      btnToggle.style.padding = '6px 12px';
      btnToggle.style.fontSize = '0.85rem';
      btnToggle.onclick = async () => {
        if (confirm(`Tem certeza que deseja ${p.isActive ? 'desativar' : 'ativar'} o produto "${p.name}"?`)) {
          productState.isLoading = true;
          if (btnToggle) btnToggle.disabled = true;
          const { res: toggleRes } = await api(`/api/v1/admin/products/${p.id}/toggle`, {
            method: 'PATCH',
          });
          productState.isLoading = false;
          if (btnToggle) btnToggle.disabled = false;
          if (!toggleRes?.ok || !toggleRes.data?.success) {
            showNotice('Falha ao alterar status do produto.', 'error');
            return;
          }
          showNotice(`Produto ${toggleRes.data.isActive ? 'ativado' : 'desativado'} com sucesso.`, '');
          renderProductsList();
        }
      };
      tdActions.appendChild(btnToggle);

      const btnEdit = document.createElement('button');
      btnEdit.textContent = 'Editar';
      btnEdit.className = 'btn btn-ghost small';
      btnEdit.style.padding = '6px 12px';
      btnEdit.style.fontSize = '0.85rem';
      btnEdit.onclick = () => openProductModal(p.id);
      tdActions.appendChild(btnEdit);

      const btnView = document.createElement('button');
      btnView.textContent = 'Ver';
      btnView.className = 'btn btn-ghost small';
      btnView.style.padding = '6px 12px';
      btnView.style.fontSize = '0.85rem';
      btnView.onclick = () => openProductView(p.id);
      tdActions.appendChild(btnView);

      tr.appendChild(tdActions);
      tbody.appendChild(tr);
    }

    // Renderizar paginação
    pagination.innerHTML = '';
    empty.style.display = 'none';

    const totalPages = Math.max(1, Math.ceil(paginationInfo.total / productState.pageSize));
    productState.currentPage = productState.currentPage > totalPages ? totalPages : productState.currentPage;

    // Botão anterior
    const btnAnterior = document.createElement('button');
    btnAnterior.textContent = 'Anterior';
    btnAnterior.style.padding = '6px 12px';
    btnAnterior.style.fontSize = '0.85rem';
    btnAnterior.disabled = productState.currentPage <= 1;
    btnAnterior.onclick = async () => {
      if (productState.currentPage > 1) {
        productState.currentPage--;
        renderProductsList();
      }
    };
    pagination.appendChild(btnAnterior);

    // Páginas
    const totalDisplayed = Math.min(5, totalPages);
    for (let i = 1; i <= totalDisplayed; i++) {
      const btn = document.createElement('button');
      btn.textContent = i;
      btn.style.padding = '6px 12px';
      btn.style.fontSize = '0.85rem';
      btn.className = i === productState.currentPage ? 'active' : '';
      btn.onclick = async () => {
        productState.currentPage = i;
        renderProductsList();
      };
      pagination.appendChild(btn);
    }

    // Botão próximo
    const btnProximo = document.createElement('button');
    btnProximo.textContent = 'Próximo';
    btnProximo.style.padding = '6px 12px';
    btnProximo.style.fontSize = '0.85rem';
    btnProximo.disabled = productState.currentPage >= totalPages;
    btnProximo.onclick = async () => {
      if (productState.currentPage < totalPages) {
        productState.currentPage++;
        renderProductsList();
      }
    };
    pagination.appendChild(btnProximo);

  } catch (e) {
    showNotice('Erro ao carregar produtos. Tente novamente.', 'error');
    empty.style.display = 'block';
    empty.textContent = 'Erro ao carregar produtos.';
    pagination.innerHTML = '';
  } finally {
    productState.isLoading = false;
    if (btnNovo) btnNovo.disabled = false;
  }
}

// Função auxiliar para criar elementos
function createElement(tag, _attrs, text, parent) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (parent) parent.appendChild(el);
  return el;
}

// Abrir modal de produto (criar ou editar)
async function openProductModal(productId = null) {
  const modal = document.getElementById('product-modal');
  if (!modal) {
    // Criar modal se não existir
    const modalHtml = `
      <div id="product-modal" style="position: fixed; inset: 0; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center; z-index: 1000;">
        <div style="background: var(--admin-surface); padding: 24px; border-radius: 16px; width: 90%; max-width: 600px; max-height: 90vh; overflow-y: auto; border: 1px solid var(--admin-line);">
          <h2 id="product-modal-title">Produto</h2>
          <button class="btn-ghost" style="position: absolute; top: 8px; right: 8px; width: 30px; height: 30px; padding: 0; font-size: 1.5rem;" onclick="closeProductModal()">Ã—</button>
          <form id="product-form">
            <input type="hidden" id="product-id" />
            <div style="margin-bottom: 1rem;">
              <label style="display: block; margin-bottom: 0.5rem; font-weight: 600;">Nome</label>
              <input type="text" id="product-name" required style="width: 100%; padding: 0.85rem; border-radius: 10px; border: 1px solid #2d3a45; background: #0F161D; font: inherit; color: #DCE8EF;" />
            </div>
            <div style="margin-bottom: 1rem;">
              <label style="display: block; margin-bottom: 0.5rem; font-weight: 600;">Slug (gerado automaticamente)</label>
              <input type="text" id="product-slug" disabled placeholder="Gerado automaticamente pelo nome" style="width: 100%; padding: 0.85rem; border-radius: 10px; border: 1px solid #2d3a45; background: #141b22; font: inherit; color: #9AB0BE;" />
            </div>
            <div style="margin-bottom: 1rem;">
              <label style="display: block; margin-bottom: 0.5rem; font-weight: 600;">Categoria ID</label>
              <input type="text" id="product-categoryId" style="width: 100%; padding: 0.85rem; border-radius: 10px; border: 1px solid #2d3a45; background: #0F161D; font: inherit; color: #DCE8EF;" />
            </div>
            <div style="margin-bottom: 1rem;">
              <label style="display: block; margin-bottom: 0.5rem; font-weight: 600;">Seção</label>
              <select id="product-section" style="width: 100%; padding: 0.85rem; border-radius: 10px; border: 1px solid #2d3a45; background: #0F161D; font: inherit; color: #DCE8EF;">
                <option value="COLECAO">Coleção</option>
                <option value="DROP">Drop</option>
              </select>
            </div>
            <div style="margin-bottom: 1rem;">
              <label style="display: block; margin-bottom: 0.5rem; font-weight: 600;">Descrição</label>
              <textarea id="product-description" rows="3" style="width: 100%; padding: 0.85rem; border-radius: 10px; border: 1px solid #2d3a45; background: #0F161D; font: inherit; color: #DCE8EF;"></textarea>
            </div>
            <div style="margin-bottom: 1rem;">
              <label style="display: block; margin-bottom: 0.5rem; font-weight: 600;">Preço Pix (R$)</label>
              <input type="text" id="product-price-pix" inputmode="decimal" placeholder="149,90" style="width: 100%; padding: 0.85rem; border-radius: 10px; border: 1px solid #2d3a45; background: #0F161D; font: inherit; color: #DCE8EF;" />
            </div>
            <div style="margin-bottom: 1rem;">
              <label style="display: block; margin-bottom: 0.5rem; font-weight: 600;">Preço normal / cartão (R$)</label>
              <input type="text" id="product-price-normal" inputmode="decimal" placeholder="159,90" style="width: 100%; padding: 0.85rem; border-radius: 10px; border: 1px solid #2d3a45; background: #0F161D; font: inherit; color: #DCE8EF;" />
            </div>
            <div style="margin-bottom: 1rem;">
              <label style="display: block; margin-bottom: 0.5rem; font-weight: 600;">Imagens (URLs separadas por vírgula)</label>
              <input type="text" id="product-images" style="width: 100%; padding: 0.85rem; border-radius: 10px; border: 1px solid #2d3a45; background: #0F161D; font: inherit; color: #DCE8EF;" placeholder="https://exemplo.com/img1.jpg, https://exemplo.com/img2.jpg" />
            </div>
            <div style="margin-bottom: 1rem;">
              <label style="display: block; margin-bottom: 0.5rem; font-weight: 600;">Upload de imagem (JPEG/PNG/WEBP, máx 5MB)</label>
              <input type="file" id="product-image-file" accept="image/jpeg,image/png,image/webp" style="width: 100%; padding: 0.5rem;" />
              <small class="muted">Ao salvar um produto existente, o arquivo selecionado será enviado para o servidor.</small>
            </div>
            <div style="margin-bottom: 1rem;">
              <label style="display: block; margin-bottom: 0.5rem; font-weight: 600;">Variantes (tamanho:isActive separadas por vírgula)</label>
              <input type="text" id="product-variants" style="width: 100%; padding: 0.85rem; border-radius: 10px; border: 1px solid #2d3a45; background: #0F161D; font: inherit; color: #DCE8EF;" example="P:true,M:false,G:true" />
            </div>
            <div style="margin-top: 2rem; display: flex; gap: 8px;">
              <button type="submit" class="btn-primary" style="flex: 1; padding: 0.8rem 1rem; font-weight: 600;">Salvar</button>
              <button type="button" class="btn-ghost" style="flex: 1; padding: 0.8rem 1rem;" onclick="closeProductModal()">Cancelar</button>
            </div>
          </form>
        </div>
      </div>
    `;
    const overlay = document.createElement('div');
    overlay.style.position = 'fixed';
    overlay.style.inset = '0';
    overlay.style.background = 'rgba(0,0,0,0.5)';
    overlay.style.display = 'flex';
    overlay.style.alignItems = 'center';
    overlay.style.justifyContent = 'center';
    overlay.style.zIndex = '1000';
    overlay.innerHTML = modalHtml;
    document.body.appendChild(overlay);
  }

  const modalEl = document.getElementById('product-modal');
  const title = document.getElementById('product-modal-title');
  const form = document.getElementById('product-form');

  if (!modalEl || !form) return;
  const overlay = modalEl.parentElement;
  if (overlay && overlay !== document.body) overlay.style.display = 'flex';
  form.querySelectorAll('input, textarea, select, button').forEach((el) => { el.disabled = false; });
  const slugElKeep = document.getElementById('product-slug'); if (slugElKeep) slugElKeep.disabled = true;

  // Preencher formulário com dados existentes ou limpar para novo
  if (productId) {
    title.textContent = 'Editar Produto';
    // Carregar dados do produto
    try {
      const { res, data } = await api(`/api/v1/admin/products/${productId}`, {});
      if (res.ok && data?.success && data.data) {
        const p = data.data.product || data.data;
        document.getElementById('product-id').value = p.id || '';
        document.getElementById('product-name').value = p.name || '';
        const slugEl = document.getElementById('product-slug'); if (slugEl) slugEl.value = p.slug || '(gerado automaticamente)';
        document.getElementById('product-categoryId').value = p.categoryId || (p.category?.id || '') || '';
        document.getElementById('product-section').value = p.section || 'COLECAO';
        document.getElementById('product-description').value = p.description || '';
        document.getElementById('product-price-pix').value = centsToBRLInput(p.pricePixCents);
        document.getElementById('product-price-normal').value = centsToBRLInput(p.priceNormalCents);
        // Imagens: pegar URLs das imagens
        const imgUrls = p.images && p.images.length > 0 ? p.images.map((img) => img.url).join(', ') : '';
        document.getElementById('product-images').value = imgUrls;
        // Variantes: tamanho:isActive format
        const variantStr = p.variants && p.variants.length > 0 ? p.variants.map((v) => `${v.sizeLabel || v.size?.label || ''}:${v.isActive}`).join(', ') : '';
        document.getElementById('product-variants').value = variantStr;
      }
    } catch (e) {
      showNotice('Erro ao carregar produto.', 'error');
    }
  } else {
    title.textContent = 'Novo Produto';
    document.getElementById('product-id').value = '';
    document.getElementById('product-form').reset();
  }

  if (overlay && overlay !== document.body) overlay.style.display = 'flex';
  modalEl.style.display = 'block';
}

// Fechar modal de produto
function closeProductModal() {
  const modal = document.getElementById('product-modal');
  if (modal) {
    // modal is the inner container; hide its overlay parent if present
    const overlay = modal.parentElement;
    if (overlay && overlay !== document.body) {
      overlay.style.display = 'none';
    } else {
      modal.style.display = 'none';
    }
  }
}

// Manter compatibilidade com onclick global
window.closeProductModal = closeProductModal;
window.openProductModal = openProductModal;

async function openProductView(productId) {
  await openProductModal(productId);
  const title = document.getElementById('product-modal-title');
  if (title) title.textContent = 'Detalhes do Produto';
  const form = document.getElementById('product-form');
  if (form) {
    const controls = form.querySelectorAll('input, textarea, select, button[type="submit"]');
    controls.forEach((el) => { el.disabled = true; });
  }
}

document.addEventListener('submit', (e) => {
  const target = e.target;
  if (target && target.id === 'product-form') {
    void saveProduct(e);
  }
});

// Salvar produto (CREATE ou UPDATE)
async function saveProduct(event) {
  event.preventDefault();

  const productId = document.getElementById('product-id').value;
  const name = document.getElementById('product-name').value.trim();
  const categoryId = document.getElementById('product-categoryId').value.trim() || undefined;
  const section = document.getElementById('product-section').value;
  const description = document.getElementById('product-description').value.trim() || undefined;
  const pricePixCents = parseBRLToCents(document.getElementById('product-price-pix').value);
  const priceNormalCents = parseBRLToCents(document.getElementById('product-price-normal').value);
  const imagesInput = document.getElementById('product-images').value;
  const images = imagesInput ? imagesInput.split(',').map((u) => ({ url: u.trim(), altText: '', isPrimary: true })) : [];
  const variantsInput = document.getElementById('product-variants').value;
  const variants = variantsInput ? variantsInput.split(',').map((v) => {
    const [sizeLabel, isActive] = v.split(':').map((s) => s.trim());
    return { sizeLabel: sizeLabel || '', isActive: isActive === 'true' };
  }) : [];

  if (!name) {
    showNotice('Nome do produto é obrigatório.', 'warn');
    return;
  }
  if (pricePixCents === null || pricePixCents < 0) {
    showNotice('Informe um preço Pix válido (ex.: 149,90).', 'warn');
    return;
  }

  const body = { name, categoryId, section, description, pricePixCents, priceNormalCents, images, variants };

  try {
    const method = productId ? 'PATCH' : 'POST';
    const endpoint = productId ? `/api/v1/admin/products/${productId}` : '/api/v1/admin/products';
    const { res, data } = await api(endpoint, {
      method,
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    });

    if (!res.ok || !data?.success) {
      showNotice((data && data.error && data.error.message) || 'Falha ao salvar produto.', 'error');
      return;
    }

    const savedId = (data.data && data.data.id) || productId;
    const fileInput = document.getElementById('product-image-file');
    const file = fileInput && fileInput.files && fileInput.files[0] ? fileInput.files[0] : null;
    if (file && savedId) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        showNotice('Formato de imagem inválido. Use JPEG, PNG ou WEBP.', 'warn');
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        showNotice('Imagem acima de 5MB.', 'warn');
        return;
      }
      const uploadRes = await fetch(`/api/v1/admin/products/${encodeURIComponent(savedId)}/images/upload`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'fetch', 'Content-Type': file.type },
        body: file,
      });
      const uploadData = await uploadRes.json().catch(() => null);
      if (!uploadRes.ok || !uploadData?.success) {
        showNotice((uploadData && uploadData.error && uploadData.error.message) || 'Produto salvo, mas o upload da imagem falhou.', 'warn');
        closeProductModal();
        renderProductsList();
        return;
      }
    }

    showNotice(productId ? 'Produto atualizado com sucesso.' : 'Produto criado com sucesso.', 'success');
    closeProductModal();
    renderProductsList();
  } catch (e) {
    showNotice('Erro ao salvar produto. Tente novamente.', 'error');
  }
}

// Filtrar produtos
function filterProducts() {
  const searchTerm = (document.getElementById('filter-name') || {}).value || '';
  const statusFilter = (document.getElementById('filter-status') || {}).value || 'todos';
  productState.searchTerm = searchTerm;
  productState.statusFilter = statusFilter;
  productState.currentPage = 1;
  renderProductsList();
}

// Event listeners para filtros e ações
document.addEventListener('DOMContentLoaded', () => {
  const btnNovo = document.getElementById('btn-novo-produto');
  if (btnNovo) btnNovo.addEventListener('click', () => { void openProductModal(null); });
  const filterName = document.getElementById('filter-name');
  const filterStatus = document.getElementById('filter-status');

  if (filterName) {
    filterName.addEventListener('input', debounce(filterProducts, 300));
  }
  if (filterStatus) {
    filterStatus.addEventListener('change', filterProducts);
  }
});

// Debounce function
function debounce(func, wait) {
  let timeout;
  return function executedFunction(...args) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

// === MÓDULOS ADMIN: PEDIDOS / ESTOQUE / CLIENTES / CATEGORIAS ===
async function apiGetJson(url) {
  const res = await fetch(url, { credentials: 'include', headers: { 'X-Requested-With': 'fetch' } });
  const data = await res.json().catch(() => null);
  return { res, data };
}

async function loadAdminOrders() {
  const el = document.getElementById('orders-list');
  if (!el) return;
  el.textContent = 'Carregando...';
  const q = document.getElementById('orders-q')?.value?.trim() || '';
  const status = document.getElementById('orders-status')?.value || '';
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (status) params.set('status', status);
  const { res, data } = await apiGetJson('/api/v1/admin/orders?' + params.toString());
  if (!res.ok || !data?.success) { el.textContent = 'Falha ao carregar pedidos.'; return; }
  const items = data.data.items || [];
  if (!items.length) { el.innerHTML = '<div class="muted">Nenhum pedido encontrado.</div>'; return; }
  el.innerHTML = '<div style="overflow:auto;"><table style="width:100%;border-collapse:collapse;"><thead><tr><th>Código</th><th>Cliente</th><th>Status</th><th>Pgto</th><th>Total</th><th>Criado</th><th></th></tr></thead><tbody>' +
    items.map((o) => `<tr style="border-top:1px solid #e5edf2;"><td>${escapeHtml(o.code)}</td><td>${escapeHtml(o.customer?.fullName || 'â€”')}</td><td>${escapeHtml(o.status)}</td><td>${escapeHtml(o.paymentStatus || 'â€”')}</td><td>${formatMoney(o.totalCents ?? o.subtotalCents, 'BRL')}</td><td>${o.createdAt ? new Date(o.createdAt).toLocaleString('pt-BR') : 'â€”'}</td><td><button class="btn-ghost" data-order-id="${escapeHtml(o.id)}" data-action="view-order">Ver</button></td></tr>`).join('') +
    '</tbody></table></div>';
  el.querySelectorAll('[data-action="view-order"]').forEach((btn) => btn.addEventListener('click', () => loadOrderDetail(btn.getAttribute('data-order-id'))));
}

async function loadOrderDetail(id) {
  const el = document.getElementById('order-detail');
  if (!el || !id) return;
  el.textContent = 'Carregando detalhe...';
  const { res, data } = await apiGetJson('/api/v1/admin/orders/' + encodeURIComponent(id));
  if (!res.ok || !data?.success) { el.textContent = 'Falha ao carregar pedido.'; return; }
  const o = data.data;
  const items = (o.items || []).map((it) => `<li>${escapeHtml(it.productNameSnapshot)} ${it.sizeSnapshot ? '('+escapeHtml(it.sizeSnapshot)+')' : ''} x${it.quantity} â€” ${formatMoney(it.lineTotalCents, o.currency || 'BRL')}</li>`).join('');
  const payments = (o.payments || []).map((p) => `<li>${escapeHtml(p.provider)} ${escapeHtml(p.method)} ${escapeHtml(p.status)} ${formatMoney(p.amountCents, o.currency || 'BRL')}</li>`).join('') || '<li>Nenhum pagamento.</li>';
  el.innerHTML = `<div class="card" style="padding:16px;"><h3>Pedido ${escapeHtml(o.code)}</h3>
    <p class="muted">Status: <strong>${escapeHtml(o.status)}</strong> | Pagamento: <strong>${escapeHtml(o.paymentStatus)}</strong></p>
    <p class="muted">Cliente: ${escapeHtml(o.customer?.fullName || 'â€”')} (${escapeHtml(o.customer?.email || 'sem email')})</p>
    <p class="muted">Entrega: ${escapeHtml([o.shippingStreet,o.shippingNumber,o.shippingDistrict,o.shippingCity,o.shippingState,o.shippingCep].filter(Boolean).join(', ') || 'â€”')}</p>
    <h4>Itens</h4><ul>${items || '<li>Sem itens.</li>'}</ul>
    <h4>Pagamentos</h4><ul>${payments}</ul>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin-top:12px;">
      <label>Novo status<select id="order-next-status" style="padding:10px;border:1px solid #cfdbe3;border-radius:10px;">
        <option value="">Selecione</option>
        ${['PENDING','CONFIRMED','PAID','PICKING','SHIPPED','DELIVERED','CANCELED','PAYMENT_REVIEW'].map(s=>`<option value="${s}">${s}</option>`).join('')}
      </select></label>
      <button class="btn-primary" id="order-apply-status" type="button">Atualizar status</button>
    </div>
    <div id="order-status-msg" class="muted" style="margin-top:8px;"></div></div>`;
  document.getElementById('order-apply-status')?.addEventListener('click', async () => {
    const nextStatus = document.getElementById('order-next-status')?.value;
    const msg = document.getElementById('order-status-msg');
    if (!nextStatus) { if (msg) msg.textContent = 'Selecione um status.'; return; }
    const r = await fetch('/api/v1/admin/orders/' + encodeURIComponent(id) + '/status', { method:'PATCH', credentials:'include', headers:{'Content-Type':'application/json','X-Requested-With':'fetch'}, body: JSON.stringify({ status: nextStatus }) });
    const body = await r.json().catch(()=>null);
    if (msg) msg.textContent = (r.ok && body?.success) ? 'Status atualizado.' : (body?.error?.message || 'Falha ao atualizar status.');
    if (r.ok) { await loadAdminOrders(); await loadOrderDetail(id); }
  });
}

async function loadInventory() {
  const el = document.getElementById('inventory-list');
  if (!el) return;
  el.textContent = 'Carregando...';
  const q = document.getElementById('inventory-q')?.value?.trim() || '';
  const low = document.getElementById('inventory-low')?.checked ? 'true' : '';
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (low) params.set('lowStock', 'true');
  const { res, data } = await apiGetJson('/api/v1/admin/inventory?' + params.toString());
  if (!res.ok || !data?.success) { el.textContent = 'Falha ao carregar estoque.'; return; }
  const items = data.data.items || [];
  if (!items.length) { el.innerHTML = '<div class="muted">Nenhum item de estoque encontrado.</div>'; return; }
  el.innerHTML = '<div style="overflow:auto;"><table style="width:100%;border-collapse:collapse;"><thead><tr><th>Produto</th><th>Tamanho</th><th>On hand</th><th>Reservado</th><th>Disponível</th><th>Mín</th><th>Variant ID</th></tr></thead><tbody>' +
    items.map((i) => `<tr style="border-top:1px solid #e5edf2;${i.lowStock ? 'background:#fff8e6;' : ''}"><td>${escapeHtml(i.productName)}</td><td>${escapeHtml(i.sizeLabel)}</td><td>${i.quantityOnHand}</td><td>${i.quantityReserved}</td><td>${i.quantityAvailable}</td><td>${i.minStock}</td><td style="font-size:11px;">${escapeHtml(i.variantId)}</td></tr>`).join('') +
    '</tbody></table></div>';
}

async function loadCustomers() {
  const el = document.getElementById('customers-list');
  if (!el) return;
  el.textContent = 'Carregando...';
  const q = document.getElementById('customers-q')?.value?.trim() || '';
  const params = new URLSearchParams(); if (q) params.set('q', q);
  const { res, data } = await apiGetJson('/api/v1/admin/customers?' + params.toString());
  if (!res.ok || !data?.success) { el.textContent = 'Falha ao carregar clientes.'; return; }
  const items = data.data.items || [];
  if (!items.length) { el.innerHTML = '<div class="muted">Nenhum cliente encontrado.</div>'; return; }
  el.innerHTML = '<div style="overflow:auto;"><table style="width:100%;border-collapse:collapse;"><thead><tr><th>Nome</th><th>Email</th><th>Telefone</th><th>Pedidos</th><th></th></tr></thead><tbody>' +
    items.map((c) => `<tr style="border-top:1px solid #e5edf2;"><td>${escapeHtml(c.fullName)}</td><td>${escapeHtml(c.email || 'â€”')}</td><td>${escapeHtml(c.phone || 'â€”')}</td><td>${c.ordersCount}</td><td><button class="btn-ghost" data-customer-id="${escapeHtml(c.id)}" data-action="view-customer">Ver</button></td></tr>`).join('') +
    '</tbody></table></div>';
  el.querySelectorAll('[data-action="view-customer"]').forEach((btn) => btn.addEventListener('click', () => loadCustomerDetail(btn.getAttribute('data-customer-id'))));
}

async function loadCustomerDetail(id) {
  const el = document.getElementById('customer-detail');
  if (!el || !id) return;
  const { res, data } = await apiGetJson('/api/v1/admin/customers/' + encodeURIComponent(id));
  if (!res.ok || !data?.success) { el.textContent = 'Falha ao carregar cliente.'; return; }
  const c = data.data;
  const orders = (c.orders || []).map((o) => `<li>${escapeHtml(o.code)} - ${escapeHtml(o.status)} - ${formatMoney(o.totalCents, 'BRL')}</li>`).join('') || '<li>Sem pedidos.</li>';
  el.innerHTML = `<div class="card" style="padding:16px;"><h3>${escapeHtml(c.fullName)}</h3><p class="muted">${escapeHtml(c.email || 'â€”')} | ${escapeHtml(c.phone || 'â€”')}</p><h4>Pedidos recentes</h4><ul>${orders}</ul></div>`;
}

async function loadCategories() {
  const catEl = document.getElementById('categories-list');
  const sizeEl = document.getElementById('sizes-list');
  if (catEl) {
    const { res, data } = await apiGetJson('/api/v1/admin/categories');
    if (res.ok && data?.success) {
      const items = data.data.items || [];
      catEl.innerHTML = items.length ? '<ul>' + items.map((c) => `<li>${escapeHtml(c.name)} <span class="muted">(${escapeHtml(c.slug)})</span> - ${c._count?.products ?? 0} produtos ${c.isActive ? '' : '(inativa)'}</li>`).join('') + '</ul>' : '<div class="muted">Nenhuma categoria.</div>';
    } else { catEl.textContent = 'Falha ao carregar categorias.'; }
  }
  if (sizeEl) {
    const { res, data } = await apiGetJson('/api/v1/admin/sizes');
    if (res.ok && data?.success) {
      const items = data.data.items || [];
      sizeEl.innerHTML = items.length ? '<ul>' + items.map((s) => `<li>${escapeHtml(s.label)} <span class="muted">(${s._count?.variants ?? 0} variantes)</span></li>`).join('') + '</ul>' : '<div class="muted">Nenhum tamanho.</div>';
    } else { sizeEl.textContent = 'Falha ao carregar tamanhos.'; }
  }
}

async function loadCms() {
  const { res, data } = await apiGetJson('/api/v1/admin/cms/settings');
  if (res.ok && data?.success && data.data) {
    const s = data.data;
    const map = ['brandName','logoUrl','faviconUrl','instagramUrl','whatsappUrl','contactEmail','footerText','announcementText'];
    map.forEach((k) => { const el = document.getElementById('cms-'+k); if (el) el.value = s[k] || ''; });
  }
  const bRes = await apiGetJson('/api/v1/admin/cms/banners');
  const bEl = document.getElementById('cms-banners-list');
  if (bEl) {
    if (bRes.res.ok && bRes.data?.success) {
      const items = bRes.data.data.items || [];
      bEl.innerHTML = items.length ? '<ul>' + items.map((b) => `<li>${escapeHtml(b.title || '(sem título)')} — ${escapeHtml(b.imageUrl)} ${b.isActive ? '[ativo]' : '[inativo]'}</li>`).join('') + '</ul>' : '<div class="muted">Nenhum banner.</div>';
    } else bEl.textContent = 'Falha ao carregar banners.';
  }
  const pRes = await apiGetJson('/api/v1/admin/cms/pages');
  const pEl = document.getElementById('cms-pages-list');
  if (pEl) {
    if (pRes.res.ok && pRes.data?.success) {
      const items = pRes.data.data.items || [];
      pEl.innerHTML = items.length ? '<ul>' + items.map((p) => `<li>${escapeHtml(p.slug)} — ${escapeHtml(p.title)} ${p.isPublished ? '[publicado]' : '[rascunho]'}</li>`).join('') + '</ul>' : '<div class="muted">Nenhuma página.</div>';
    } else pEl.textContent = 'Falha ao carregar páginas.';
  }
}

function bindAdminModuleHandlers() {
  document.getElementById('refresh-orders')?.addEventListener('click', () => { void loadAdminOrders(); });
  document.getElementById('orders-search')?.addEventListener('click', () => { void loadAdminOrders(); });
  document.getElementById('refresh-inventory')?.addEventListener('click', () => { void loadInventory(); });
  document.getElementById('inventory-search')?.addEventListener('click', () => { void loadInventory(); });
  document.getElementById('refresh-customers')?.addEventListener('click', () => { void loadCustomers(); });
  document.getElementById('customers-search')?.addEventListener('click', () => { void loadCustomers(); });
  document.getElementById('refresh-categories')?.addEventListener('click', () => { void loadCategories(); });
  document.getElementById('refresh-cms')?.addEventListener('click', () => { void loadCms(); });

  document.getElementById('inventory-move-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('inventory-move-msg');
    const payload = {
      variantId: document.getElementById('inv-variant-id')?.value?.trim(),
      type: document.getElementById('inv-type')?.value,
      quantity: Number(document.getElementById('inv-qty')?.value),
      reason: document.getElementById('inv-reason')?.value?.trim() || undefined,
    };
    const r = await fetch('/api/v1/admin/inventory/movements', { method:'POST', credentials:'include', headers:{'Content-Type':'application/json','X-Requested-With':'fetch'}, body: JSON.stringify(payload) });
    const body = await r.json().catch(()=>null);
    if (msg) msg.textContent = (r.ok && body?.success) ? 'Movimentação registrada.' : (body?.error?.message || 'Falha ao registrar movimentação.');
    if (r.ok) { void loadInventory(); e.target.reset(); }
  });

  document.getElementById('category-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('category-msg');
    const payload = { name: document.getElementById('cat-name')?.value?.trim() };
    const r = await fetch('/api/v1/admin/categories', { method:'POST', credentials:'include', headers:{'Content-Type':'application/json','X-Requested-With':'fetch'}, body: JSON.stringify(payload) });
    const body = await r.json().catch(()=>null);
    if (msg) msg.textContent = (r.ok && body?.success) ? 'Categoria criada.' : (body?.error?.message || 'Falha ao criar categoria.');
    if (r.ok) { void loadCategories(); e.target.reset(); }
  });

  document.getElementById('size-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('size-msg');
    const payload = { label: document.getElementById('size-label')?.value?.trim() };
    const r = await fetch('/api/v1/admin/sizes', { method:'POST', credentials:'include', headers:{'Content-Type':'application/json','X-Requested-With':'fetch'}, body: JSON.stringify(payload) });
    const body = await r.json().catch(()=>null);
    if (msg) msg.textContent = (r.ok && body?.success) ? 'Tamanho criado.' : (body?.error?.message || 'Falha ao criar tamanho.');
    if (r.ok) { void loadCategories(); e.target.reset(); }
  });

  document.getElementById('cms-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('cms-settings-msg');
    const keys = ['brandName','logoUrl','faviconUrl','instagramUrl','whatsappUrl','contactEmail','footerText','announcementText'];
    const payload = {};
    keys.forEach((k) => { payload[k] = document.getElementById('cms-'+k)?.value?.trim() || null; });
    const r = await fetch('/api/v1/admin/cms/settings', { method:'PUT', credentials:'include', headers:{'Content-Type':'application/json','X-Requested-With':'fetch'}, body: JSON.stringify(payload) });
    const body = await r.json().catch(()=>null);
    if (msg) msg.textContent = (r.ok && body?.success) ? 'Configurações salvas.' : (body?.error?.message || 'Falha ao salvar.');
  });

  document.getElementById('cms-banner-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('cms-banner-msg');
    const payload = {
      imageUrl: document.getElementById('cms-banner-imageUrl')?.value?.trim(),
      title: document.getElementById('cms-banner-title')?.value?.trim() || null,
      linkUrl: document.getElementById('cms-banner-linkUrl')?.value?.trim() || null,
      position: Number(document.getElementById('cms-banner-position')?.value || 0),
      publish: !!document.getElementById('cms-banner-publish')?.checked,
    };
    const r = await fetch('/api/v1/admin/cms/banners', { method:'POST', credentials:'include', headers:{'Content-Type':'application/json','X-Requested-With':'fetch'}, body: JSON.stringify(payload) });
    const body = await r.json().catch(()=>null);
    if (msg) msg.textContent = (r.ok && body?.success) ? 'Banner salvo.' : (body?.error?.message || 'Falha ao salvar banner.');
    if (r.ok) { void loadCms(); e.target.reset(); }
  });

  document.getElementById('cms-page-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('cms-page-msg');
    const payload = {
      slug: document.getElementById('cms-page-slug')?.value?.trim(),
      title: document.getElementById('cms-page-title')?.value?.trim(),
      content: document.getElementById('cms-page-content')?.value || '',
      publish: !!document.getElementById('cms-page-publish')?.checked,
    };
    const r = await fetch('/api/v1/admin/cms/pages', { method:'POST', credentials:'include', headers:{'Content-Type':'application/json','X-Requested-With':'fetch'}, body: JSON.stringify(payload) });
    const body = await r.json().catch(()=>null);
    if (msg) msg.textContent = (r.ok && body?.success) ? 'Página salva.' : (body?.error?.message || 'Falha ao salvar página.');
    if (r.ok) { void loadCms(); e.target.reset(); }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  bindAdminModuleHandlers();
  void loadLowStock();
  document.getElementById('refresh-dashboard')?.addEventListener('click', () => { void loadSummary(); void loadRecentOrders(); void loadLowStock(); });
  document.getElementById('dashboard-period')?.addEventListener('change', () => { void loadRecentOrders(); });
  document.querySelectorAll('[data-view-jump]').forEach((btn) => btn.addEventListener('click', () => {
    const t = document.querySelector('[data-view="' + btn.getAttribute('data-view-jump') + '"]');
    if (t) t.click();
  }));
});

// === FIM DO MÓDULO DE GESTÃƒO DE PRODUTOS ===

// Auto-inicialização com RBAC
initAdmin();

