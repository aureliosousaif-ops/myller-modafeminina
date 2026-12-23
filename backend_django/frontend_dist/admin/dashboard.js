/* MYLLER Admin — painel administrativo.
   Consome somente a API Django (/api/v1/admin/*). A autorização real é feita no
   backend; aqui as permissões apenas escondem ações que o perfil não pode executar. */

// ---------------------------------------------------------------------------
// Utilitários
// ---------------------------------------------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  bag: '<path d="M6 7h12l1 14H5zM9 7a3 3 0 0 1 6 0"/>',
  truck: '<path d="M3 6h11v10H3zM14 10h4l3 3v3h-7M7 19a2 2 0 1 0 0-.01M17 19a2 2 0 1 0 0-.01"/>',
  pix: '<path d="m12 3 4 4-4 4-4-4zM12 13l4 4-4 4-4-4zM3 12l4-4 4 4-4 4zM13 12l4-4 4 4-4 4z"/>',
  tag: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9zM7.5 7.5h.01"/>',
  box: '<path d="m21 8-9-5-9 5 9 5zM3 8v8l9 5 9-5V8M12 13v8"/>',
  grid: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/>',
  users:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  layout: '<path d="M3 4h18v16H3zM3 9h18M9 9v11"/>',
  user: '<path d="M20 21a8 8 0 0 0-16 0M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  refresh:
    '<path d="M21 12a9 9 0 0 1-15.3 6.4L3 16M3 12a9 9 0 0 1 15.3-6.4L21 8M21 3v5h-5M3 21v-5h5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  alert:
    '<path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-5M12 8h.01"/>',
  bell: '<path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 8H4c0-1 2-2 2-8M10 21h4"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13L22 12v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-7z"/>',
  image: '<path d="M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M15.5 9.5h.01"/>',
  video: '<path d="M3 6h12v12H3zM15 10.5l6-3.5v10l-6-3.5"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  arrowUp: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  arrowDown: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
  ticket:
    '<path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4zM10 9l4 6M10 9h.01M14 15h.01"/>',
  money: '<path d="M3 6h18v12H3zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 9h.01M18 15h.01"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
};

function icon(name, cls = '') {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const INT = new Intl.NumberFormat('pt-BR');

function money(cents) {
  if (cents === null || cents === undefined || cents === '' || Number.isNaN(Number(cents)))
    return '—';
  return BRL.format(Number(cents) / 100);
}

function num(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return INT.format(Number(value));
}

/** "1.234,56" | "1234.56" | "149,9" -> centavos (inteiro) ou null. */
function parseMoney(value) {
  const raw = String(value ?? '')
    .trim()
    .replace(/[R$\s]/g, '');
  if (!raw) return null;
  let normalized = raw;
  if (raw.includes(',')) normalized = raw.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Math.round(Number(normalized) * 100);
}

function centsToInput(cents) {
  if (cents === null || cents === undefined) return '';
  return (Number(cents) / 100).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtDate(iso, withTime = true) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(
    'pt-BR',
    withTime
      ? { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }
      : { day: '2-digit', month: '2-digit', year: 'numeric' },
  );
}

function relTime(iso) {
  if (!iso) return '';
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(diff)) return '';
  const rtf = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' });
  if (Math.abs(diff) < 60) return 'agora';
  if (Math.abs(diff) < 3600) return rtf.format(-Math.round(diff / 60), 'minute');
  if (Math.abs(diff) < 86400) return rtf.format(-Math.round(diff / 3600), 'hour');
  return rtf.format(-Math.round(diff / 86400), 'day');
}

function debounce(fn, wait = 300) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

function initials(name) {
  return (
    String(name || '?')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('') || '?'
  );
}

// ---------------------------------------------------------------------------
// Rótulos de status (pt-BR) e tons visuais
// ---------------------------------------------------------------------------
const ORDER_STATUS = {
  DRAFT: ['Rascunho', ''],
  AWAITING_SHIPPING: ['Aguardando frete', 'gold'],
  PENDING: ['Aguardando pagamento', 'warn'],
  CONFIRMED: ['Confirmado', 'info'],
  PAID: ['Pago', 'ok'],
  PICKING: ['Em separação', 'info'],
  SHIPPED: ['Enviado', 'info'],
  DELIVERED: ['Entregue', 'ok'],
  CANCELED: ['Cancelado', 'danger'],
  PAYMENT_REVIEW: ['Pagamento em revisão', 'warn'],
};
const PAY_STATUS = {
  PENDING: ['Pendente', 'warn'],
  PAID: ['Pago', 'ok'],
  FAILED: ['Recusado', 'danger'],
  REFUNDED: ['Reembolsado', 'info'],
  CANCELED: ['Cancelado', 'danger'],
  EXPIRED: ['Expirado', ''],
};
const PAY_METHOD = {
  PIX: 'PIX',
  STORE: 'Recebido na loja',
  CARD: 'Cartão (histórico)',
  OTHER: 'Outro',
};
const MOVE_TYPE = {
  IN: ['Entrada', 'in'],
  OUT: ['Saída', 'out'],
  RESERVE: ['Reserva', 'out'],
  RELEASE: ['Liberação de reserva', 'in'],
  ADJUSTMENT_IN: ['Ajuste (+)', 'in'],
  ADJUSTMENT_OUT: ['Ajuste (−)', 'out'],
};
const ROLE_LABEL = { ADMIN: 'Administrador', MANAGER: 'Gerente', OPERATOR: 'Operador' };
const CHANNEL = { WEB: 'Site', WHATSAPP: 'WhatsApp', STORE: 'Baixa no painel' };
// Onde a peça aparece na loja. Todas entram em "Todas as peças"; as duas primeiras ganham destaque.
const SECTION = { DROP: 'Novidades', COLECAO: 'Nova coleção', ESTOQUE: 'Só em Todas as peças' };
const sectionOptions = (current) =>
  Object.entries(SECTION)
    .map(([k, l]) => `<option value="${k}" ${current === k ? 'selected' : ''}>${l}</option>`)
    .join('');

function badge(map, value) {
  const [label, tone] = map[value] || [value || '—', ''];
  return `<span class="badge ${tone}">${esc(label)}</span>`;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
let redirecting = false;

function friendlyError(status, payload) {
  const msg = payload?.error?.message;
  if (status === 0) return 'Falha de conexão. Verifique a internet e tente novamente.';
  if (status === 403)
    return msg && !msg.startsWith('Permission denied')
      ? msg
      : 'Seu perfil não tem permissão para esta ação.';
  if (status === 404) return msg || 'Registro não encontrado.';
  if (status === 413) return msg || 'Arquivo muito grande.';
  if (status >= 500)
    return msg && !/^[A-Z_]+$/.test(msg) ? msg : 'Erro no servidor. Tente novamente em instantes.';
  return msg || 'Não foi possível concluir a operação.';
}

async function api(path, { method = 'GET', body, raw, headers = {} } = {}) {
  const opts = {
    method,
    credentials: 'include',
    headers: { 'X-Requested-With': 'fetch', ...headers },
  };
  if (raw !== undefined) opts.body = raw;
  else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    return { ok: false, status: 0, data: null, error: friendlyError(0) };
  }
  const payload = await res.json().catch(() => null);
  if (res.status === 401 && !redirecting) {
    redirecting = true;
    window.location.replace('/admin/login/');
  }
  const ok = res.ok && payload?.success === true;
  return {
    ok,
    status: res.status,
    data: payload?.data ?? null,
    error: ok ? null : friendlyError(res.status, payload),
  };
}

// ---------------------------------------------------------------------------
// Primitivas de interface
// ---------------------------------------------------------------------------
function toast(message, kind = 'ok', ms) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  const ic = kind === 'ok' ? 'check' : kind === 'err' ? 'alert' : 'info';
  el.innerHTML = `${icon(ic)}<p>${esc(message)}</p><button type="button" aria-label="Fechar aviso">×</button>`;
  el.querySelector('button').addEventListener('click', () => el.remove());
  box.appendChild(el);
  // Popover entra na camada superior: o aviso fica visível acima de drawer/modal abertos.
  if (typeof box.showPopover === 'function') {
    if (box.matches(':popover-open')) box.hidePopover();
    box.showPopover();
  }
  setTimeout(() => el.remove(), ms ?? (kind === 'err' ? 8000 : 4500));
}

function setBusy(btn, busy) {
  if (!btn) return;
  btn.disabled = busy;
  btn.classList.toggle('is-busy', busy);
}

/** "Tamanho M"; "Tamanho único" já traz a palavra. */
const sizeText = (label) =>
  /^tamanho /i.test(label || '') ? label : `Tamanho ${label || '—'}`;

function confirmDialog({ title, text, okLabel = 'Confirmar', danger = false }) {
  const dlg = $('#confirm-modal');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  const ok = $('#confirm-ok');
  ok.textContent = okLabel;
  ok.className = `btn ${danger ? 'btn-danger-solid' : 'btn-primary'}`;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
  });
}

const drawer = {
  el: null,
  onClose: null,
  open({ title, subtitle = '', body = '', foot = '' }) {
    this.el = this.el || $('#drawer');
    this.el.classList.remove('is-wide'); // só a importação usa a versão larga
    $('#drawer-title').textContent = title;
    $('#drawer-subtitle').textContent = subtitle;
    $('#drawer-body').innerHTML = body;
    const footEl = $('#drawer-foot');
    footEl.innerHTML = foot;
    footEl.hidden = !foot;
    if (!this.el.open) this.el.showModal();
    $('#drawer-body').scrollTop = 0;
    return $('#drawer-body');
  },
  loading(title) {
    return this.open({ title, body: skeleton(6) });
  },
  close() {
    if (this.el?.open) this.el.close();
  },
};

function skeleton(lines = 5) {
  return `<div class="skeleton" aria-label="Carregando">${'<span></span>'.repeat(lines)}</div>`;
}

function stateBox(kind, title, text = '') {
  const ic = kind === 'error' ? 'alert' : kind === 'empty' ? 'inbox' : 'info';
  return `<div class="state ${kind}">${icon(ic)}<strong>${esc(title)}</strong>${text ? `<span>${esc(text)}</span>` : ''}</div>`;
}

function errorState(message, retryId) {
  return `<div class="state error">${icon('alert')}<strong>Não foi possível carregar</strong><span>${esc(message)}</span>${
    retryId
      ? `<button class="btn btn-ghost btn-sm" type="button" id="${retryId}">${icon('refresh')}Tentar novamente</button>`
      : ''
  }</div>`;
}

function pagerHtml(p) {
  if (!p || p.total === 0) return '';
  const start = (p.page - 1) * p.pageSize + 1;
  const end = Math.min(p.total, p.page * p.pageSize);
  return `<span class="pager-info">${num(start)}–${num(end)} de ${num(p.total)}</span>
    <div class="pager">
      <button class="btn btn-ghost btn-sm" type="button" data-page="${p.page - 1}" ${p.page <= 1 ? 'disabled' : ''}>Anterior</button>
      <span class="pager-info">Página ${p.page} de ${p.totalPages}</span>
      <button class="btn btn-ghost btn-sm" type="button" data-page="${p.page + 1}" ${p.page >= p.totalPages ? 'disabled' : ''}>Próxima</button>
    </div>`;
}

function bindPager(root, onPage) {
  $$('[data-page]', root).forEach((b) =>
    b.addEventListener('click', () => onPage(Number(b.dataset.page))),
  );
}

function setNotice(html) {
  const el = $('#global-notice');
  el.innerHTML = html || '';
  el.hidden = !html;
}

/** Monta uma tabela responsiva (vira cartões no celular via data-label). */
function table(columns, rows, { rowAttrs } = {}) {
  const head = columns
    .map((c) => `<th class="${c.cls || ''}" scope="col">${esc(c.label)}</th>`)
    .join('');
  const body = rows
    .map((row, i) => {
      const attrs = rowAttrs ? rowAttrs(row, i) : '';
      const cells = columns
        .map(
          (c) =>
            `<td class="${c.cls || ''}${c.primary ? ' primary-cell' : ''}" data-label="${esc(c.label)}">${c.render(row)}</td>`,
        )
        .join('');
      return `<tr ${attrs}>${cells}</tr>`;
    })
    .join('');
  return `<div class="table-wrap"><table class="data stack"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Linha de pedido ou pagamento abre o detalhe; linha de baixa paga leva para “Baixas no financeiro”. */
const orderRowAttrs = (o) => {
  if (o.kind !== 'WRITE_OFF') return `class="is-clickable" tabindex="0" data-id="${esc(o.id)}"`;
  return can('finance:regularize')
    ? 'class="is-clickable" tabindex="0" data-writeoff="1"'
    : '';
};

function openWriteOffs() {
  invFilters.tab = 'finance';
  location.hash = '#/inventory';
}

function onRowOpen(root, selector, handler) {
  $$(selector, root).forEach((tr) => {
    tr.addEventListener('click', (e) => {
      if (e.target.closest('button, a, input, select, label')) return;
      handler(tr.dataset.id);
    });
    tr.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === tr) {
        e.preventDefault();
        handler(tr.dataset.id);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Sessão e permissões
// ---------------------------------------------------------------------------
// Espelho de apps/accounts/permissions.py, usado só se a API não enviar a lista.
const FALLBACK_PERMISSIONS = {
  ADMIN: [
    'dashboard:view',
    'orders:read:recent',
    'orders:read:awaiting-shipping',
    'shipping:quote',
    'auth:manage',
    'products:read',
    'products:create',
    'products:update',
    'products:delete',
    'products:toggle',
    'inventory:read',
    'inventory:write',
    'orders:read',
    'orders:update',
    'customers:read',
    'categories:read',
    'categories:write',
    'payments:read',
  ],
  MANAGER: [
    'dashboard:view',
    'orders:read:recent',
    'orders:read:awaiting-shipping',
    'products:read',
    'products:create',
    'products:update',
    'products:toggle',
    'inventory:read',
    'inventory:write',
    'orders:read',
    'orders:update',
    'customers:read',
    'categories:read',
    'categories:write',
    'payments:read',
  ],
  OPERATOR: [
    'dashboard:view',
    'orders:read:recent',
    'products:read',
    'inventory:read',
    'orders:read',
    'customers:read',
    'categories:read',
    'payments:read',
  ],
};
let ME = null;
let PERMS = new Set();
const can = (key) => !key || PERMS.has(key);

async function loadSession() {
  const r = await api('/api/v1/admin/auth/me');
  if (!r.ok) {
    if (r.status !== 401)
      setNotice(
        `<div class="notice danger">${icon('alert')}<div><strong>Sessão indisponível</strong>${esc(r.error)}</div></div>`,
      );
    return null;
  }
  ME = r.data.admin;
  PERMS = new Set(
    Array.isArray(ME.permissions) ? ME.permissions : FALLBACK_PERMISSIONS[ME.role] || [],
  );
  $('#user-name').textContent = ME.name || ME.email;
  $('#user-role').textContent = ROLE_LABEL[ME.role] || ME.role || '';
  $('#user-avatar').textContent = initials(ME.name || ME.email);
  return ME;
}

// ---------------------------------------------------------------------------
// Navegação (rotas por hash: #/orders)
// ---------------------------------------------------------------------------
const VIEWS = [
  {
    id: 'overview',
    label: 'Visão geral',
    icon: 'home',
    perm: 'dashboard:view',
    group: 'Operação',
    subtitle: 'Indicadores calculados com os dados reais da loja.',
    render: renderOverview,
  },
  {
    id: 'reports',
    label: 'Relatórios',
    icon: 'chart',
    perm: 'reports:read',
    group: 'Operação',
    subtitle: 'Vendas, peças mais vendidas e cupons por período.',
    render: renderReports,
  },
  {
    id: 'orders',
    label: 'Pedidos',
    icon: 'bag',
    perm: 'orders:read',
    group: 'Operação',
    subtitle: 'Acompanhe, pesquise e atualize pedidos.',
    render: renderOrders,
  },
  {
    id: 'shipping',
    label: 'Cotação de frete',
    icon: 'truck',
    perm: 'orders:read:awaiting-shipping',
    group: 'Operação',
    subtitle: 'Pedidos que aguardam o valor do frete para liberar o PIX.',
    render: renderShipping,
  },
  {
    id: 'deliveries',
    label: 'Entregas',
    icon: 'box',
    perm: 'deliveries:read',
    group: 'Operação',
    subtitle: 'Transportadora, rastreio e movimentações dos pedidos pagos.',
    render: renderDeliveries,
  },
  {
    id: 'shipping-settings',
    label: 'Configurações de frete',
    icon: 'truck',
    perm: 'shipping:integrations',
    group: 'Operação',
    subtitle:
      'SuperFrete, origem, embalagem padrão, etiquetas e envios. O token fica só no servidor.',
    render: renderShippingSettings,
  },
  {
    id: 'payments',
    label: 'Pagamentos',
    icon: 'pix',
    perm: 'payments:read',
    group: 'Operação',
    subtitle: 'Consulta de pagamentos (somente leitura).',
    render: renderPayments,
  },
  {
    id: 'products',
    label: 'Produtos',
    icon: 'tag',
    perm: 'products:read',
    group: 'Catálogo',
    subtitle: 'Cadastro, preços, imagens e variações.',
    render: renderProducts,
  },
  {
    id: 'inventory',
    label: 'Estoque',
    icon: 'box',
    perm: 'inventory:read',
    group: 'Catálogo',
    subtitle: 'Saldo por tamanho e movimentações.',
    render: renderInventory,
  },
  {
    id: 'categories',
    label: 'Categorias e tamanhos',
    icon: 'grid',
    perm: 'categories:read',
    group: 'Catálogo',
    subtitle: 'Organização do catálogo.',
    render: renderCategories,
  },
  {
    id: 'customers',
    label: 'Clientes',
    icon: 'users',
    perm: 'customers:read',
    group: 'Relacionamento',
    subtitle: 'Cadastro e histórico de compras.',
    render: renderCustomers,
  },
  {
    id: 'coupons',
    label: 'Cupons',
    icon: 'ticket',
    perm: 'coupons:read',
    group: 'Relacionamento',
    subtitle: 'Cupons de desconto com validade e limite de usos.',
    render: renderCoupons,
  },
  {
    id: 'texts',
    label: 'Conteúdo do site',
    icon: 'layout',
    perm: 'content:read',
    group: 'Configurações',
    subtitle: 'Textos da loja: edite, confira na prévia e publique.',
    render: renderTexts,
  },
  {
    id: 'gallery',
    label: 'Galeria de vídeos',
    icon: 'video',
    perm: 'content:read',
    group: 'Configurações',
    subtitle: 'Vídeos do TikTok mostrados na página /galeria/.',
    render: renderGallery,
  },
  {
    id: 'cms',
    label: 'Banners e páginas',
    icon: 'image',
    perm: 'categories:read',
    group: 'Configurações',
    subtitle: 'Informações públicas, banners e páginas institucionais.',
    render: renderCms,
  },
  {
    id: 'mercadopago',
    label: 'Integrações PIX',
    icon: 'pix',
    perm: 'integrations:manage',
    group: 'Configurações',
    subtitle:
      'Mercado Pago: ativar, credenciais, teste de conexão e registro de alterações.',
    render: renderMercadoPago,
  },
  {
    id: 'profile',
    label: 'Meu perfil',
    icon: 'user',
    perm: null,
    group: 'Configurações',
    subtitle: 'Seus dados de acesso.',
    render: renderProfile,
  },
];
let renderSeq = 0;
const navCounts = {};
// Pedidos pagos que chegaram enquanto o painel estava aberto e ainda não foram vistos.
let unseenPaid = 0;

function allowedViews() {
  return VIEWS.filter((v) => can(v.perm));
}

function buildNav() {
  let group = '';
  const html = allowedViews()
    .map((v) => {
      const head =
        v.group !== group ? `<div class="nav-group">${esc((group = v.group))}</div>` : '';
      const count = navCounts[v.id]
        ? `<span class="nav-count" aria-label="${navCounts[v.id]} pendentes">${navCounts[v.id]}</span>`
        : '';
      return `${head}<a class="nav-item" href="#/${v.id}" data-view="${v.id}">${icon(v.icon)}<span>${esc(v.label)}</span>${count}</a>`;
    })
    .join('');
  $('#nav').innerHTML = html;
  markNav(currentViewId());
}

function markNav(id) {
  $$('#nav .nav-item').forEach((a) => {
    if (a.dataset.view === id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

function currentViewId() {
  return (location.hash.match(/^#\/([\w-]+)/) || [])[1] || '';
}

function setActions(html) {
  $('#page-actions').innerHTML = html || '';
}

async function navigate() {
  const views = allowedViews();
  let view = views.find((v) => v.id === currentViewId());
  if (!view) {
    view = views[0];
    history.replaceState(null, '', `#/${view.id}`);
  }
  const seq = ++renderSeq;
  markNav(view.id);
  closeMenu();
  drawer.close();
  setNotice('');
  if (view.id === 'orders') unseenPaid = 0;
  document.title = `${unseenPaid ? `(${unseenPaid}) ` : ''}${view.label} | MYLLER Admin`;
  $('#page-title').textContent = view.label;
  $('#page-subtitle').textContent = view.subtitle;
  setActions('');
  const container = $('#view');
  container.setAttribute('aria-busy', 'true');
  container.innerHTML = `<div class="panel">${skeleton(6)}</div>`;
  try {
    await view.render(container, () => seq === renderSeq);
  } catch (err) {
    console.error(err);
    if (seq === renderSeq)
      container.innerHTML = `<div class="panel">${errorState('Erro inesperado na interface.')}</div>`;
  } finally {
    if (seq === renderSeq) container.setAttribute('aria-busy', 'false');
  }
}

function openMenu() {
  $('#sidebar').classList.add('is-open');
  $('#scrim').hidden = false;
  $('#menu-btn').setAttribute('aria-expanded', 'true');
}

function closeMenu() {
  $('#sidebar').classList.remove('is-open');
  $('#scrim').hidden = true;
  $('#menu-btn').setAttribute('aria-expanded', 'false');
}

// ---------------------------------------------------------------------------
// Visão geral
// ---------------------------------------------------------------------------
let overviewDays = 30;

async function renderOverview(root, alive) {
  setActions(
    `<button class="btn btn-ghost" type="button" id="ov-refresh">${icon('refresh')}<span class="btn-label">Atualizar</span></button>`,
  );
  $('#ov-refresh').addEventListener('click', () => renderOverview(root, alive));
  const [sum, recent, moves] = await Promise.all([
    api(`/api/v1/admin/dashboard/summary?days=${overviewDays}`),
    can('orders:read:recent')
      ? api('/api/v1/admin/dashboard/recent-orders?page=1&pageSize=8')
      : Promise.resolve(null),
    can('inventory:read')
      ? api('/api/v1/admin/inventory/movements?page=1&pageSize=8')
      : Promise.resolve(null),
  ]);
  if (!alive()) return;
  if (!sum.ok) {
    root.innerHTML = `<div class="panel">${errorState(sum.error, 'ov-retry')}</div>`;
    $('#ov-retry')?.addEventListener('click', () => renderOverview(root, alive));
    return;
  }
  const s = sum.data;
  if (navCounts.shipping !== s.awaitingShippingOrders) {
    navCounts.shipping = s.awaitingShippingOrders;
    buildNav();
  }
  const kpi = (label, ic, value, meta, { cls = '', link } = {}) => {
    const tag = link ? 'button' : 'article';
    const attrs = link ? `type="button" data-go="${link}"` : '';
    return `<${tag} class="kpi ${cls} ${link ? 'is-link' : ''}" ${attrs}><div class="kpi-label">${icon(ic)}${esc(label)}</div><div class="kpi-value">${value}</div><div class="kpi-meta">${meta}</div></${tag}>`;
  };
  const link = (id) => (can(VIEWS.find((v) => v.id === id)?.perm) ? id : undefined);
  const kpis = [
    kpi(
      'Receita confirmada',
      'money',
      esc(money(s.paidRevenueCents)),
      `${esc(money(s.periodPaidRevenueCents))} nos últimos ${s.periodDays} dias${s.manualSalesCents ? ` · ${esc(money(s.manualSalesCents))} do total em baixas da loja` : ''}`,
      { cls: 'accent' },
    ),
    kpi(
      'Pedidos',
      'bag',
      num(s.totalOrders),
      `${num(s.periodOrders)} nos últimos ${s.periodDays} dias${s.manualSales ? ` · ${num(s.manualSales)} do total por baixa` : ''}`,
      { link: link('orders') },
    ),
    kpi('Aguardando pagamento', 'pix', num(s.pendingPaymentOrders), 'PIX ainda não confirmado', {
      link: link('orders'),
    }),
    kpi('Aguardando frete', 'truck', num(s.awaitingShippingOrders), 'Precisam de cotação', {
      cls: s.awaitingShippingOrders ? 'alert' : '',
      link: link('shipping'),
    }),
    kpi(
      'Pedidos pagos',
      'check',
      num(s.paidOrders),
      `${num(s.shippedOrders)} enviados · ${num(s.canceledOrders)} cancelados`,
    ),
    kpi('Produtos', 'tag', num(s.totalProducts), `${num(s.activeProducts)} ativos na loja`, {
      link: link('products'),
    }),
    kpi('Estoque baixo', 'box', num(s.lowStockCount), 'Tamanhos no limite mínimo ou sem saldo', {
      cls: s.lowStockCount ? 'alert' : '',
      link: link('inventory'),
    }),
    kpi('Clientes', 'users', num(s.totalCustomers), 'Cadastros na loja', {
      link: link('customers'),
    }),
  ].join('');

  const statusRows = [
    ['Aguardando frete', s.awaitingShippingOrders, 'var(--gold)'],
    ['Aguardando pagamento', s.pendingPaymentOrders, 'var(--warn)'],
    ['Pagos', s.paidOrders, 'var(--ok)'],
    ['Enviados', s.shippedOrders, 'var(--sky)'],
    ['Cancelados', s.canceledOrders, 'var(--danger)'],
  ];
  const maxStatus = Math.max(1, ...statusRows.map((r) => r[1] || 0));
  const statusHtml = s.totalOrders
    ? `<div class="bars">${statusRows
        .map(
          ([label, v, color]) =>
            `<div class="bar-row"><span>${esc(label)}</span><div class="bar-track"><div class="bar-fill" style="width:${((v || 0) / maxStatus) * 100}%;background:${color}"></div></div><b>${num(v)}</b></div>`,
        )
        .join('')}</div>`
    : stateBox(
        'empty',
        'Nenhum pedido ainda',
        'Os números aparecem assim que a loja receber pedidos.',
      );

  let recentHtml = '';
  if (recent) {
    if (!recent.ok) recentHtml = errorState(recent.error);
    else if (!recent.data.items.length) recentHtml = stateBox('empty', 'Nenhum pedido recebido');
    else
      recentHtml = table(
        [
          {
            label: 'Pedido',
            primary: true,
            render: (o) =>
              `<div class="cell-main ${o.kind ? '' : 'mono'}">${esc(o.code)}</div><div class="cell-sub">${esc(relTime(o.createdAt))}${o.kind ? ' · Baixa no painel' : ''}</div>`,
          },
          { label: 'Status', render: (o) => badge(ORDER_STATUS, o.status) },
          { label: 'Pagamento', render: (o) => badge(PAY_STATUS, o.paymentStatus) },
          { label: 'Itens', cls: 'num', render: (o) => num(o.itemsCount) },
          { label: 'Total', cls: 'num', render: (o) => esc(money(o.totalCents)) },
        ],
        recent.data.items,
        {
          rowAttrs: (o) => (can('orders:read') ? orderRowAttrs(o) : ''),
        },
      );
  }

  let movesHtml = '';
  if (moves) {
    if (!moves.ok) movesHtml = errorState(moves.error);
    else if (!moves.data.items.length)
      movesHtml = stateBox('empty', 'Sem movimentações de estoque');
    else
      movesHtml = `<ul class="list">${moves.data.items
        .map((m) => {
          const [label, dir] = MOVE_TYPE[m.type] || [m.type, ''];
          const product = m.variant?.product?.name || 'Produto';
          return `<li><span class="activity-icon ${dir}">${icon(dir === 'in' ? 'arrowUp' : 'arrowDown')}</span><div class="grow"><div class="title">${esc(product)} · ${esc(m.variant?.sizeLabel || '—')}</div><div class="cell-sub">${esc(label)} de ${num(m.quantity)}${m.createdByAdmin ? ` por ${esc(m.createdByAdmin.name)}` : ''}${m.reason ? ` — ${esc(m.reason)}` : ''}</div></div><span class="muted small nowrap">${esc(relTime(m.createdAt))}</span></li>`;
        })
        .join('')}</ul>`;
  }

  root.innerHTML = `
    <div class="kpis">${kpis}</div>
    <div class="grid-2">
      <section class="panel">
        <div class="panel-head">
          <div><h2>Pedidos por dia</h2><p>Barras: pedidos do site e baixas da loja · pontos dourados: receita confirmada no dia</p></div>
          <div class="period-tabs" role="group" aria-label="Período">${[7, 30, 90]
            .map(
              (d) =>
                `<button type="button" data-days="${d}" aria-pressed="${d === overviewDays}">${d} dias</button>`,
            )
            .join('')}</div>
        </div>
        <div class="panel-body">${s.periodOrders || s.periodPaidRevenueCents ? `<div id="ov-chart"></div>` : stateBox('empty', `Nenhum pedido nos últimos ${s.periodDays} dias`)}</div>
      </section>
      <section class="panel">
        <div class="panel-head"><div><h2>Situação dos pedidos</h2><p>Total atual por etapa</p></div></div>
        <div class="panel-body">${statusHtml}</div>
      </section>
    </div>
    <div class="grid-2">
      ${recent ? `<section class="panel"><div class="panel-head"><div><h2>Últimos pedidos</h2></div>${can('orders:read') ? '<a class="btn btn-ghost btn-sm" href="#/orders">Ver todos</a>' : ''}</div>${recentHtml}</section>` : ''}
      ${moves ? `<section class="panel"><div class="panel-head"><div><h2>Atividade recente</h2><p>Movimentações de estoque</p></div>${can('inventory:read') ? '<a class="btn btn-ghost btn-sm" href="#/inventory">Estoque</a>' : ''}</div>${movesHtml}</section>` : ''}
    </div>`;

  if (s.periodOrders || s.periodPaidRevenueCents) $('#ov-chart').innerHTML = ordersChart(s.ordersByDay);
  $$('[data-days]', root).forEach((b) =>
    b.addEventListener('click', () => {
      overviewDays = Number(b.dataset.days);
      renderOverview(root, alive);
    }),
  );
  $$('[data-go]', root).forEach((b) =>
    b.addEventListener('click', () => (location.hash = `#/${b.dataset.go}`)),
  );
  onRowOpen(root, 'tr[data-id]', (id) => openOrder(id));
  onRowOpen(root, 'tr[data-writeoff]', openWriteOffs);
}

function ordersChart(series) {
  const W = 640;
  const H = 240;
  const pad = { l: 34, r: 44, t: 12, b: 28 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const maxOrders = Math.max(1, ...series.map((d) => d.orders));
  const maxRev = Math.max(1, ...series.map((d) => d.paidRevenueCents));
  const step = iw / series.length;
  const bw = Math.max(2, Math.min(28, step * 0.62));
  const ticks = [0, 0.5, 1].map((t) => {
    const y = pad.t + ih - t * ih;
    return `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" stroke="#232c35"/><text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" fill="#8b9eab" font-size="11">${Math.round(maxOrders * t)}</text>`;
  });
  const labelEvery = Math.ceil(series.length / 7);
  let bars = '';
  let dots = '';
  series.forEach((d, i) => {
    const x = pad.l + i * step + (step - bw) / 2;
    const h = (d.orders / maxOrders) * ih;
    const date = new Date(`${d.date}T12:00:00`);
    const label = date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    bars += `<rect x="${x.toFixed(1)}" y="${(pad.t + ih - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(d.orders ? 2 : 0, h).toFixed(1)}" rx="3" fill="#285C80"><title>${label}: ${d.orders} pedido(s) · ${money(d.paidRevenueCents)} confirmados</title></rect>`;
    if (i % labelEvery === 0 || i === series.length - 1)
      bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#8b9eab" font-size="11">${label}</text>`;
    if (d.paidRevenueCents > 0) {
      const ly = pad.t + ih - (d.paidRevenueCents / maxRev) * ih;
      dots += `<circle cx="${(x + bw / 2).toFixed(1)}" cy="${ly.toFixed(1)}" r="4.5" fill="#D5B85A" stroke="#141b23" stroke-width="2"><title>${label}: ${money(d.paidRevenueCents)} confirmados</title></circle>`;
    }
  });
  const revLabel = dots
    ? `<text x="${W - pad.r + 6}" y="${pad.t + 4}" fill="#d5b85a" font-size="11">${esc(money(maxRev))}</text>`
    : '';
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Pedidos por dia no período">${ticks.join('')}${bars}${dots}${revLabel}</svg>
    <div class="chart-legend"><span><i style="background:#285C80"></i>Pedidos</span><span><i style="background:#D5B85A"></i>Receita confirmada (escala à direita)</span></div>`;
}

// ---------------------------------------------------------------------------
// Relatórios
// ---------------------------------------------------------------------------
const reportFilters = { preset: '30', from: '', to: '' };

function isoDay(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function reportRange() {
  if (reportFilters.preset === 'custom') return { from: reportFilters.from, to: reportFilters.to };
  const end = new Date();
  if (reportFilters.preset === 'month') {
    return { from: isoDay(new Date(end.getFullYear(), end.getMonth(), 1)), to: isoDay(end) };
  }
  const start = new Date(end);
  start.setDate(end.getDate() - (Number(reportFilters.preset) - 1));
  return { from: isoDay(start), to: isoDay(end) };
}

function fmtDay(iso) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('pt-BR');
}

function deltaText(pct) {
  if (pct === null || pct === undefined) return 'sem base no período anterior';
  if (pct === 0) return 'igual ao período anterior';
  const arrow = pct > 0 ? '▲' : '▼';
  return `${arrow} ${Math.abs(pct).toLocaleString('pt-BR')}% vs. período anterior`;
}

function rankBars(rows, valueOf, labelOf, fmt, color = 'var(--sky)') {
  if (!rows.length) return stateBox('empty', 'Sem vendas no período');
  const max = Math.max(1, ...rows.map(valueOf));
  return `<div class="bars">${rows
    .map(
      (r) =>
        `<div class="bar-row"><span title="${esc(labelOf(r))}">${esc(labelOf(r))}</span><div class="bar-track"><div class="bar-fill" style="width:${(valueOf(r) / max) * 100}%;background:${color}"></div></div><b>${esc(fmt(r))}</b></div>`,
    )
    .join('')}</div>`;
}

async function downloadSalesCsv(range, btn) {
  setBusy(btn, true);
  try {
    const qs = new URLSearchParams(range).toString();
    const res = await fetch(`/api/v1/admin/dashboard/reports/sales.csv?${qs}`, {
      credentials: 'include',
      headers: { 'X-Requested-With': 'fetch' },
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => null);
      toast(friendlyError(res.status, payload), 'err');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vendas-myller-${range.from}-a-${range.to}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Planilha de vendas baixada.');
  } catch {
    toast(friendlyError(0), 'err');
  } finally {
    setBusy(btn, false);
  }
}

async function renderReports(root, alive) {
  setActions('');
  const range = reportRange();
  const presets = [
    ['7', '7 dias'],
    ['30', '30 dias'],
    ['90', '90 dias'],
    ['month', 'Este mês'],
    ['custom', 'Personalizado'],
  ];
  const custom = reportFilters.preset === 'custom';
  const toolbar = `<div class="toolbar report-toolbar">
      <div class="period-tabs" role="group" aria-label="Período do relatório">${presets
        .map(
          ([k, l]) =>
            `<button type="button" data-preset="${k}" aria-pressed="${reportFilters.preset === k}">${esc(l)}</button>`,
        )
        .join('')}</div>
      <form id="rp-custom" class="report-dates" ${custom ? '' : 'hidden'}>
        <label><span class="sr-only">De</span><input class="input" type="date" id="rp-from" value="${esc(range.from || '')}" max="${isoDay(new Date())}" required></label>
        <span class="muted small">até</span>
        <label><span class="sr-only">Até</span><input class="input" type="date" id="rp-to" value="${esc(range.to || '')}" max="${isoDay(new Date())}" required></label>
        <button class="btn btn-ghost btn-sm" type="submit">Ver</button>
      </form>
      <span class="spacer"></span>
      ${can('reports:export') ? `<button class="btn btn-ghost" type="button" id="rp-csv">${icon('download')}<span class="btn-label">Baixar planilha</span></button>` : ''}
    </div>`;

  if (custom && (!range.from || !range.to)) {
    root.innerHTML = `<section class="panel">${toolbar}<div class="panel-body">${stateBox('empty', 'Escolha as datas', 'Selecione o início e o fim do período e toque em Ver.')}</div></section>`;
    bindReportControls(root, alive, range);
    return;
  }

  root.innerHTML = `<section class="panel">${toolbar}<div class="panel-body">${stateBox('info', 'Calculando relatório…')}</div></section>`;
  bindReportControls(root, alive, range);
  const res = await api(`/api/v1/admin/dashboard/reports?${new URLSearchParams(range).toString()}`);
  if (!alive()) return;
  if (!res.ok) {
    root.innerHTML = `<section class="panel">${toolbar}<div class="panel-body">${errorState(res.error, 'rp-retry')}</div></section>`;
    bindReportControls(root, alive, range);
    $('#rp-retry')?.addEventListener('click', () => renderReports(root, alive));
    return;
  }
  const r = res.data;
  const t = r.totals;
  const c = r.comparison;
  const kpi = (label, ic, value, meta, cls = '') =>
    `<article class="kpi ${cls}"><div class="kpi-label">${icon(ic)}${esc(label)}</div><div class="kpi-value">${value}</div><div class="kpi-meta">${esc(meta)}</div></article>`;
  const kpis = [
    kpi('Faturamento', 'money', esc(money(t.revenueCents)), deltaText(c.revenueCents), 'accent'),
    kpi(
      'Lucro',
      'chart',
      esc(money(t.profitCents)),
      t.itemsWithoutCost
        ? `Falta o custo de ${num(t.itemsWithoutCost)} ${t.itemsWithoutCost === 1 ? 'peça' : 'peças'}`
        : `Custo das peças: ${money(t.costCents)}`,
      t.itemsWithoutCost ? 'alert' : '',
    ),
    kpi('Pedidos pagos', 'check', num(t.paidOrders), deltaText(c.paidOrders)),
    kpi('Ticket médio', 'tag', esc(money(t.avgTicketCents)), deltaText(c.avgTicketCents)),
    kpi(
      'Peças vendidas',
      'bag',
      num(t.itemsSold),
      `${num(t.manualSoldItems)} por baixa no painel · ${money(t.manualSalesCents)}`,
    ),
    kpi(
      'Pedidos feitos',
      'inbox',
      num(t.ordersCreated),
      `${t.conversionPct.toLocaleString('pt-BR')}% viraram venda paga`,
    ),
    kpi(
      'Cancelados',
      'alert',
      num(t.canceledOrders),
      'Pedidos cancelados no período',
      t.canceledOrders ? 'alert' : '',
    ),
    kpi(
      'Descontos',
      'ticket',
      esc(money(t.discountCents)),
      `Frete cobrado: ${money(t.shippingCents)}`,
    ),
    kpi('Novas clientes', 'users', num(r.newCustomers), 'Cadastros no período'),
  ].join('');

  const chartSeries = r.byDay.map((d) => ({
    date: d.date,
    orders: d.orders,
    paidRevenueCents: d.revenueCents,
  }));
  const hasOrders = t.ordersCreated > 0 || t.revenueCents > 0;
  const top = r.topProducts.length
    ? table(
        [
          {
            label: 'Peça',
            primary: true,
            render: (p) => `<div class="cell-main">${esc(p.name)}</div>`,
          },
          { label: 'Qtd.', cls: 'num', render: (p) => num(p.quantity) },
          { label: 'Receita', cls: 'num', render: (p) => esc(money(p.revenueCents)) },
        ],
        r.topProducts,
      )
    : `<div class="panel-body">${stateBox('empty', 'Sem vendas no período')}</div>`;
  const coupons = r.coupons.length
    ? table(
        [
          {
            label: 'Cupom',
            primary: true,
            render: (x) => `<div class="cell-main mono">${esc(x.code)}</div>`,
          },
          { label: 'Usos', cls: 'num', render: (x) => num(x.uses) },
          { label: 'Desconto', cls: 'num', render: (x) => esc(money(x.discountCents)) },
        ],
        r.coupons,
      )
    : `<div class="panel-body">${stateBox('empty', 'Nenhum cupom usado em vendas pagas')}</div>`;

  root.innerHTML = `
    <section class="panel">${toolbar}
      <div class="panel-body report-period muted small">De ${esc(fmtDay(r.period.from))} a ${esc(fmtDay(r.period.to))} (${num(r.period.days)} dia${r.period.days === 1 ? '' : 's'}) · comparado com ${esc(fmtDay(r.period.previousFrom))} a ${esc(fmtDay(r.period.previousTo))} · pedidos contam pela data do pedido e baixas pela data da baixa</div>
    </section>
    <div class="kpis">${kpis}</div>
    <section class="panel">
      <div class="panel-head"><div><h2>Vendas por dia</h2><p>Barras: pedidos do site e baixas da loja · pontos dourados: faturamento pago no dia</p></div></div>
      <div class="panel-body">${hasOrders ? `<div id="rp-chart"></div>` : stateBox('empty', 'Nenhuma venda no período')}</div>
    </section>
    <div class="grid-2">
      <section class="panel"><div class="panel-head"><div><h2>Peças mais vendidas</h2><p>Top 10 por quantidade</p></div></div>${top}</section>
      <section class="panel"><div class="panel-head"><div><h2>Por categoria</h2><p>Receita das peças vendidas</p></div></div><div class="panel-body">${rankBars(
        r.byCategory,
        (x) => x.revenueCents,
        (x) => x.name,
        (x) => money(x.revenueCents),
      )}</div></section>
    </div>
    <div class="grid-2">
      <section class="panel"><div class="panel-head"><div><h2>Por tamanho</h2><p>Peças vendidas</p></div></div><div class="panel-body">${rankBars(
        r.bySize,
        (x) => x.quantity,
        (x) => x.size,
        (x) => num(x.quantity),
        'var(--gold)',
      )}</div></section>
      <section class="panel"><div class="panel-head"><div><h2>Por canal</h2><p>Faturamento pago</p></div></div><div class="panel-body">${rankBars(
        r.byChannel,
        (x) => x.revenueCents,
        (x) => x.label,
        (x) => `${money(x.revenueCents)} · ${num(x.paidOrders)}`,
        'var(--ok)',
      )}</div></section>
    </div>
    <div class="grid-2">
      <section class="panel"><div class="panel-head"><div><h2>Cupons</h2><p>Usos em vendas pagas</p></div></div>${coupons}</section>
      <section class="panel"><div class="panel-head"><div><h2>Situação dos pedidos</h2><p>Pedidos feitos no período, por etapa atual</p></div></div><div class="panel-body">${rankBars(
        r.byStatus,
        (x) => x.count,
        (x) => x.label,
        (x) => num(x.count),
        'var(--sky)',
      )}</div></section>
    </div>`;
  if (hasOrders) $('#rp-chart').innerHTML = ordersChart(chartSeries);
  bindReportControls(root, alive, range);
}

function bindReportControls(root, alive, range) {
  $$('[data-preset]', root).forEach((b) =>
    b.addEventListener('click', () => {
      const before = reportRange();
      reportFilters.preset = b.dataset.preset;
      if (b.dataset.preset === 'custom' && !reportFilters.from) {
        Object.assign(reportFilters, { from: before.from, to: before.to });
      }
      renderReports(root, alive);
    }),
  );
  $('#rp-custom', root)?.addEventListener('submit', (e) => {
    e.preventDefault();
    const from = $('#rp-from', root).value;
    const to = $('#rp-to', root).value;
    if (!from || !to) return;
    if (from > to) {
      toast('A data inicial precisa ser antes da final.', 'warn');
      return;
    }
    Object.assign(reportFilters, { from, to });
    renderReports(root, alive);
  });
  $('#rp-csv', root)?.addEventListener('click', (e) => downloadSalesCsv(range, e.currentTarget));
}

// ---------------------------------------------------------------------------
// Entregas
// ---------------------------------------------------------------------------
const DELIVERY_STATUS = {
  PREPARING: ['Preparando pedido', 'info'],
  SHIPPED: ['Enviado', 'info'],
  IN_TRANSIT: ['Em trânsito', 'info'],
  OUT_FOR_DELIVERY: ['Saiu para entrega', 'gold'],
  DELIVERY_FAILED: ['Tentativa sem sucesso', 'warn'],
  DELIVERED: ['Entregue', 'ok'],
  RETURNED: ['Devolvido', 'danger'],
  READY_FOR_PICKUP: ['Pronto para retirada', 'gold'],
  PICKED_UP: ['Retirado na loja', 'ok'],
};
const deliveryFilters = { tab: 'pending', q: '' };

function nowLocalInput() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

async function renderDeliveries(root, alive) {
  setActions(
    `<button class="btn btn-ghost" type="button" id="dl-integrations" aria-label="Integrações de frete">${icon('truck')}<span class="btn-label">Integrações de frete</span></button>
     <button class="btn btn-ghost" type="button" id="dl-refresh">${icon('refresh')}<span class="btn-label">Atualizar</span></button>`,
  );
  $('#dl-refresh').addEventListener('click', () => renderDeliveries(root, alive));
  $('#dl-integrations').addEventListener('click', () =>
    can('shipping:integrations')
      ? (globalThis.location.hash = '#/shipping-settings')
      : openShippingIntegrations(),
  );
  const oauth = /melhorenvio=(conectado|erro)/.exec(globalThis.location.hash);
  if (oauth) {
    toast(
      oauth[1] === 'conectado'
        ? 'Melhor Envio conectado.'
        : 'Não foi possível conectar o Melhor Envio. Tente de novo.',
      oauth[1] === 'conectado' ? 'ok' : 'err',
    );
    globalThis.history.replaceState(null, '', globalThis.location.pathname + '#/deliveries');
  }
  const qs = new URLSearchParams({ tab: deliveryFilters.tab, q: deliveryFilters.q }).toString();
  const res = await api(`/api/v1/admin/deliveries?${qs}`);
  if (!alive()) return;
  if (!res.ok) {
    root.innerHTML = `<div class="panel">${errorState(res.error, 'dl-retry')}</div>`;
    $('#dl-retry')?.addEventListener('click', () => renderDeliveries(root, alive));
    return;
  }
  const { items, counts } = res.data;
  const tabs = [
    ['pending', 'Para enviar'],
    ['shipped', 'A caminho'],
    ['delivered', 'Entregues'],
  ];
  const empty = {
    pending: 'Nenhum pedido pago esperando envio.',
    shipped: 'Nenhuma entrega a caminho.',
    delivered: 'Nenhuma entrega concluída ainda.',
  }[deliveryFilters.tab];
  const list = items.length
    ? table(
        [
          {
            label: 'Pedido',
            primary: true,
            render: (o) =>
              `<div class="cell-main mono">${esc(o.code)}</div><div class="cell-sub">${esc(o.customerName || '—')}</div>`,
          },
          { label: 'Destino', render: (o) => `${esc(o.city || '—')}/${esc(o.state || '')}` },
          {
            label: 'Entrega',
            render: (o) =>
              o.deliveryStatus
                ? badge(DELIVERY_STATUS, o.deliveryStatus)
                : '<span class="badge">Sem movimentação</span>',
          },
          {
            label: 'Transportadora',
            render: (o) =>
              o.carrierLabel
                ? `<div>${esc(o.carrierLabel)}${o.service ? ` · ${esc(o.service)}` : ''}</div>${o.trackingCode ? `<div class="cell-sub mono">${esc(o.trackingCode)}</div>` : ''}`
                : '<span class="muted">A definir</span>',
          },
          {
            label: 'Previsão',
            render: (o) =>
              o.estimatedDeliveryDate
                ? `${esc(fmtDate(`${o.estimatedDeliveryDate}T12:00:00`, false))}${o.late ? ' <span class="badge warn">Atrasada</span>' : ''}`
                : '—',
          },
        ],
        items,
        { rowAttrs: (o) => `class="is-clickable" tabindex="0" data-id="${esc(o.id)}"` },
      )
    : `<div class="panel-body">${stateBox('empty', empty)}</div>`;
  root.innerHTML = `<section class="panel">
    <div class="toolbar">
      <div class="period-tabs" role="group" aria-label="Situação das entregas">${tabs
        .map(
          ([k, l]) =>
            `<button type="button" data-dtab="${k}" aria-pressed="${deliveryFilters.tab === k}">${esc(l)} (${num(counts[k] || 0)})</button>`,
        )
        .join('')}</div>
      <label class="search"><span class="sr-only">Buscar entregas</span>${icon('search')}<input class="input" id="dl-q" type="search" placeholder="Pedido, cliente ou rastreio" value="${esc(deliveryFilters.q)}" /></label>
    </div>${list}</section>`;
  $$('[data-dtab]', root).forEach((b) =>
    b.addEventListener('click', () => {
      deliveryFilters.tab = b.dataset.dtab;
      renderDeliveries(root, alive);
    }),
  );
  let timer;
  $('#dl-q', root).addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      deliveryFilters.q = e.target.value.trim();
      renderDeliveries(root, alive).then(() => {
        const q = $('#dl-q', root);
        q?.focus();
        q?.setSelectionRange(q.value.length, q.value.length);
      });
    }, 350);
  });
  onRowOpen(root, 'tr[data-id]', (id) => openDelivery(id, () => renderDeliveries(root, alive)));
}

async function openDelivery(id, onChange) {
  drawer.loading('Entrega');
  const res = await api(`/api/v1/admin/orders/${encodeURIComponent(id)}/delivery`);
  if (!res.ok) {
    drawer.open({ title: 'Entrega', body: errorState(res.error) });
    return;
  }
  const { order: o, delivery: d, carriers } = res.data;
  const canWrite = can('deliveries:write');
  const ro = canWrite ? '' : 'disabled';
  const carrierOpts = Object.entries(carriers)
    .map(([k, l]) => `<option value="${k}" ${d.carrier === k ? 'selected' : ''}>${esc(l)}</option>`)
    .join('');
  const postedLocal = d.postedAt
    ? (() => {
        const p = new Date(d.postedAt);
        p.setMinutes(p.getMinutes() - p.getTimezoneOffset());
        return p.toISOString().slice(0, 16);
      })()
    : '';
  const events = d.events.length
    ? `<ol class="timeline">${d.events
        .map(
          (e) =>
            `<li class="${e.status === 'DELIVERED' || e.status === 'PICKED_UP' ? 'ok' : e.status === 'DELIVERY_FAILED' || e.status === 'RETURNED' ? 'danger' : ''}"><time>${esc(fmtDate(e.at))}${e.location ? ` · ${esc(e.location)}` : ''}</time>${esc(e.label)}${e.description ? ` — ${esc(e.description)}` : ''}${e.by ? `<span class="cell-sub"> por ${esc(e.by)}</span>` : ''}</li>`,
        )
        .join('')}</ol>`
    : '<p class="muted small" style="margin:0">Nenhuma movimentação registrada.</p>';
  const allowed = d.allowedEvents || [];
  const isPickup = d.carrier === 'PICKUP';
  const pk = d.pickup || {};
  const pickupSection = isPickup
    ? `<section><h3 class="section-title">Retirada na loja</h3>
        <div class="box" style="display:grid;gap:12px;padding:16px">
          <p class="small" style="margin:0">${esc(pk.address || 'Endereço da loja não configurado')}${pk.hours ? ` · ${esc(pk.hours)}` : ''}</p>
          ${o.phone ? `<p class="small muted" style="margin:0">WhatsApp da cliente: ${esc(o.phone)}</p>` : ''}
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            ${canWrite && allowed.includes('READY_FOR_PICKUP') ? `<button class="btn btn-primary" type="button" id="pk-ready">${pk.whatsappUrl ? 'Pronto para retirada · avisar no WhatsApp' : 'Marcar como pronto para retirada'}</button>` : ''}
            ${d.status === 'READY_FOR_PICKUP' && pk.whatsappUrl ? `<a class="btn btn-ghost" href="${esc(pk.whatsappUrl)}" target="_blank" rel="noopener noreferrer">Avisar a cliente no WhatsApp</a>` : ''}
            ${canWrite && allowed.includes('PICKED_UP') ? `<button class="btn btn-primary" type="button" id="pk-done">Confirmar que a cliente retirou</button>` : ''}
          </div>
          ${pk.whatsappUrl ? '' : '<p class="hint small muted" style="margin:0">O pedido não tem um telefone válido: avise a cliente por outro meio.</p>'}
        </div></section>`
    : '';
  const eventForm =
    canWrite && allowed.length && !isPickup
      ? `<section><h3 class="section-title">Registrar movimentação</h3>
        <form id="dv-event" class="form-grid">
          <label class="field"><span>Situação</span><select class="select" id="dv-status" required>${allowed
            .map((s) => `<option value="${s}">${esc((DELIVERY_STATUS[s] || [s])[0])}</option>`)
            .join('')}</select></label>
          <label class="field"><span>Quando</span><input class="input" type="datetime-local" id="dv-when" value="${nowLocalInput()}" max="${nowLocalInput()}" required></label>
          <label class="field"><span>Local <span class="hint">(opcional)</span></span><input class="input" id="dv-loc" maxlength="120" placeholder="Ex.: Curitiba/PR"></label>
          <label class="field"><span>Observação <span class="hint">(opcional, a cliente vê)</span></span><input class="input" id="dv-desc" maxlength="200"></label>
          <p class="hint span-2 muted small">Registre só o que a transportadora informou. “Enviado” exige a transportadora escolhida acima.</p>
          <div class="span-2"><button class="btn btn-primary" type="submit" id="dv-event-save">Registrar</button></div>
        </form></section>`
      : '';
  drawer.open({
    title: `Entrega · ${o.code}`,
    subtitle: isPickup
      ? `${o.customerName || ''} · Retirada na loja`
      : `${o.customerName || ''} · ${o.city || ''}/${o.state || ''} · CEP ${o.cep || '—'}`,
    body: `
      <div style="display:flex;gap:8px;flex-wrap:wrap">${badge(ORDER_STATUS, o.status)}${d.status ? badge(DELIVERY_STATUS, d.status) : '<span class="badge">Sem movimentação</span>'}${d.late ? '<span class="badge warn">Previsão vencida</span>' : ''}</div>
      ${
        isPickup
          ? pickupSection
          : `<section><h3 class="section-title">Dados do envio</h3>
        <form id="dv-details" class="form-grid">
          <label class="field"><span>Transportadora</span><select class="select" id="dv-carrier" ${ro}><option value="">Selecione</option>${carrierOpts}</select></label>
          <label class="field" id="dv-carrier-name-wrap" ${d.carrier === 'OTHER' ? '' : 'hidden'}><span>Nome da transportadora</span><input class="input" id="dv-carrier-name" maxlength="60" value="${esc(d.carrierName || '')}" ${ro}></label>
          <label class="field"><span>Modalidade <span class="hint">(opcional)</span></span><input class="input" id="dv-service" maxlength="60" placeholder="Ex.: PAC, SEDEX" value="${esc(d.service || '')}" ${ro}></label>
          <label class="field"><span>Código de rastreio</span><input class="input mono" id="dv-code" maxlength="40" autocomplete="off" placeholder="Ex.: QB123456789BR" value="${esc(d.trackingCode || '')}" ${ro}></label>
          <label class="field"><span>Postado em <span class="hint">(opcional)</span></span><input class="input" type="datetime-local" id="dv-posted" value="${esc(postedLocal)}" max="${nowLocalInput()}" ${ro}></label>
          <label class="field"><span>Previsão de entrega <span class="hint">(informada pela transportadora)</span></span><input class="input" type="date" id="dv-eta" value="${esc(d.estimatedDeliveryDate || '')}" ${ro}></label>
          ${canWrite ? '<div class="span-2"><button class="btn btn-ghost" type="submit" id="dv-save">Salvar dados do envio</button></div>' : ''}
        </form>
      </section>
      ${shipmentSection(o, d, canWrite)}`
      }
      ${eventForm}
      <section><h3 class="section-title">Movimentações</h3>${events}</section>`,
  });
  wireShipmentActions(id, o, d, onChange);
  const pickupEvent = async (status, btn, win) => {
    setBusy(btn, true);
    const r = await api(`/api/v1/admin/orders/${encodeURIComponent(id)}/delivery/events`, {
      method: 'POST',
      body: { status, occurredAt: new Date().toISOString() },
    });
    setBusy(btn, false);
    if (!r.ok) {
      win?.close();
      toast(r.error, 'err');
      return;
    }
    const url = r.data?.delivery?.pickup?.whatsappUrl;
    if (win && url) win.location.href = url;
    else win?.close();
    toast(`${o.code}: ${(DELIVERY_STATUS[status] || [status])[0]}.`);
    onChange?.();
    openDelivery(id, onChange);
  };
  $('#pk-ready')?.addEventListener('click', (e) => {
    // A janela abre já no clique (senão o navegador bloqueia) e recebe o link do WhatsApp depois.
    const win = pk.whatsappUrl ? window.open('', '_blank') : null;
    if (win) win.opener = null;
    pickupEvent('READY_FOR_PICKUP', e.currentTarget, win);
  });
  $('#pk-done')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const yes = await confirmDialog({
      title: 'Confirmar retirada?',
      text: `O pedido ${o.code} será marcado como retirado na loja e concluído.`,
      okLabel: 'Confirmar retirada',
    });
    if (yes) pickupEvent('PICKED_UP', btn, null);
  });
  $('#dv-carrier')?.addEventListener('change', (e) => {
    $('#dv-carrier-name-wrap').hidden = e.target.value !== 'OTHER';
  });
  $('#dv-details')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const posted = $('#dv-posted').value;
    const body = {
      carrier: $('#dv-carrier').value,
      carrierName: $('#dv-carrier-name').value.trim(),
      service: $('#dv-service').value.trim(),
      trackingCode: $('#dv-code').value.trim(),
      postedAt: posted ? new Date(posted).toISOString() : null,
      estimatedDeliveryDate: $('#dv-eta').value || null,
    };
    const btn = $('#dv-save');
    setBusy(btn, true);
    const r = await api(`/api/v1/admin/orders/${encodeURIComponent(id)}/delivery`, {
      method: 'PATCH',
      body,
    });
    setBusy(btn, false);
    if (!r.ok) {
      toast(r.error, 'err');
      return;
    }
    toast('Dados do envio salvos.');
    onChange?.();
    openDelivery(id, onChange);
  });
  $('#dv-event')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const status = $('#dv-status').value;
    if (status === 'DELIVERED' || status === 'RETURNED') {
      const yes = await confirmDialog({
        title: status === 'DELIVERED' ? 'Confirmar entrega?' : 'Registrar devolução?',
        text: `Depois disso não é possível registrar outras movimentações no pedido ${o.code}.`,
        okLabel: 'Registrar',
      });
      if (!yes) return;
    }
    const btn = $('#dv-event-save');
    setBusy(btn, true);
    const r = await api(`/api/v1/admin/orders/${encodeURIComponent(id)}/delivery/events`, {
      method: 'POST',
      body: {
        status,
        occurredAt: new Date($('#dv-when').value).toISOString(),
        location: $('#dv-loc').value.trim() || null,
        description: $('#dv-desc').value.trim() || null,
      },
    });
    setBusy(btn, false);
    if (!r.ok) {
      toast(r.error, 'err');
      return;
    }
    toast(`${o.code}: ${(DELIVERY_STATUS[status] || [status])[0]}.`);
    onChange?.();
    openDelivery(id, onChange);
  });
}

// ---------------------------------------------------------------------------
// Frete escolhido, etiqueta e rastreio (SuperFrete; Melhor Envio e Correios só em pedidos antigos)
// ---------------------------------------------------------------------------
function packageText(pkg) {
  if (!pkg) return '—';
  if (Array.isArray(pkg.packages) && pkg.packages.length) {
    return pkg.packages
      .map((v) => {
        const dm = v.dimensions || {};
        return `${esc(v.weightKg ?? '?')} kg · ${esc(dm.length ?? '?')} × ${esc(dm.width ?? '?')} × ${esc(dm.height ?? '?')} cm`;
      })
      .join('<br>');
  }
  if (pkg.weightGrams) {
    return `${esc(pkg.weightGrams)} g · ${esc(pkg.lengthCm)} × ${esc(pkg.widthCm)} × ${esc(pkg.heightCm)} cm`;
  }
  return '—';
}

function daysText(dd) {
  if (!dd || (!dd.min && !dd.max)) return '—';
  return dd.min && dd.max && dd.min !== dd.max
    ? `${dd.min} a ${dd.max} dias`
    : `${dd.max || dd.min} dias`;
}

function shipmentSection(o, d, canWrite) {
  const sh = d.shipment;
  const canSync =
    canWrite &&
    ((sh && sh.labelSupported && sh.labelStatus !== 'NONE') ||
      (d.carrier === 'CORREIOS' && d.trackingCode));
  const sync = canSync
    ? `<button class="btn btn-ghost btn-sm" type="button" id="sh-sync">${icon('refresh')} Atualizar rastreio</button>${sh?.trackingSyncedAt ? `<span class="hint">Última consulta: ${esc(fmtDate(sh.trackingSyncedAt))}</span>` : ''}`
    : '';
  if (!sh) {
    return sync
      ? `<section><h3 class="section-title">Rastreio</h3><div class="row-actions">${sync}</div></section>`
      : '';
  }
  const rows = [
    ['Origem da cotação', esc(sh.providerLabel)],
    ['Serviço', `${esc(sh.carrier)} · ${esc(sh.service)}`],
    ['Frete cobrado da cliente', esc(money(sh.priceCents))],
    ['Prazo cotado', esc(daysText(sh.deliveryDays))],
    ['Pacote', packageText(sh.package)],
    ['Etiqueta', esc(sh.labelStatusLabel)],
  ];
  if (sh.providerProtocol)
    rows.push(['Protocolo', `<span class="mono">${esc(sh.providerProtocol)}</span>`]);
  const box = `<div class="box">${rows.map(([k, v]) => `<div class="box-row"><span class="muted">${k}</span><span>${v}</span></div>`).join('')}</div>`;
  const error = sh.lastError
    ? `<p class="form-error" role="alert">Último erro do fornecedor: ${esc(sh.lastError)}</p>`
    : '';
  let actions = '';
  const canLabel = can('shipping:labels') && o.status !== 'CANCELED';
  const sf = sh.provider === 'SUPERFRETE';
  const pname = sf ? 'SuperFrete' : 'Melhor Envio';
  const notPaid = o.paymentStatus && o.paymentStatus !== 'PAID';
  if (sf && d.trackingCode)
    rows.push(['Rastreio', `<span class="mono">${esc(d.trackingCode)}</span>`]);
  if (sh.labelSupported && notPaid && ['NONE', 'CANCELED'].includes(sh.labelStatus)) {
    actions =
      '<p class="hint">A etiqueta fica disponível depois que o pagamento do pedido for confirmado.</p>';
  } else if (!sh.labelSupported) {
    actions =
      '<p class="hint">Etiqueta dos Correios: gere a pré-postagem no sistema dos Correios com o contrato da loja e depois informe o código de rastreio em “Dados do envio”.</p>';
  } else if (canLabel && (sh.labelStatus === 'NONE' || (sf && sh.labelStatus === 'CANCELED'))) {
    actions = `<form id="sh-prepare" class="form-grid">
        <label class="field"><span>CPF ou CNPJ da destinatária</span><input class="input" id="sh-doc" inputmode="numeric" autocomplete="off" maxlength="18" required></label>
        <label class="field"><span>Chave da NF-e <span class="hint">(opcional)</span></span><input class="input mono" id="sh-nfe" inputmode="numeric" autocomplete="off" maxlength="54"></label>
        <p class="hint span-2">Sem NF-e, a etiqueta vai com declaração de conteúdo. O documento é enviado à ${pname} e não fica guardado na loja.</p>
        <div class="span-2"><button class="btn btn-ghost" type="submit" id="sh-prepare-btn">${sf ? 'Criar etiqueta (sem pagar)' : 'Preparar etiqueta (sem pagar)'}</button></div>
      </form>`;
  } else if (canLabel && sh.labelStatus === 'IN_CART') {
    actions = `<div class="row-actions"><button class="btn btn-primary" type="button" id="sh-buy">${sf ? 'Pagar etiqueta' : 'Comprar etiqueta'} · ${esc(money(sh.labelPriceCents))}</button>
      <button class="btn btn-ghost" type="button" id="sh-remove">${sf ? 'Cancelar etiqueta' : 'Remover do carrinho'}</button></div>
      <p class="hint">O pagamento usa o saldo da carteira ${sf ? 'SuperFrete' : 'do Melhor Envio'}. O frete pago pela cliente não vai automaticamente para lá: mantenha a carteira com saldo.</p>`;
  } else if (canLabel && sf && sh.labelPrintable) {
    actions =
      '<div class="row-actions"><button class="btn btn-primary" type="button" id="sh-print">Abrir etiqueta para imprimir</button><span id="sh-print-link"></span></div>';
  } else if (canLabel && sh.labelStatus === 'PURCHASED') {
    actions =
      '<div class="row-actions"><button class="btn btn-primary" type="button" id="sh-generate">Gerar etiqueta</button></div>';
  } else if (sh.labelStatus === 'GENERATED' && canLabel) {
    actions =
      '<div class="row-actions"><button class="btn btn-primary" type="button" id="sh-print">Abrir etiqueta para imprimir</button><span id="sh-print-link"></span></div>';
  }
  return `<section><h3 class="section-title">Frete escolhido</h3>${box}${error}${actions}${sync ? `<div class="row-actions">${sync}</div>` : ''}</section>`;
}

function wireShipmentActions(id, o, d, onChange) {
  const base = `/api/v1/admin/orders/${encodeURIComponent(id)}/shipment`;
  const after = (r, msg) => {
    if (!r.ok) {
      toast(r.error, 'err');
      openDelivery(id, onChange);
      return false;
    }
    if (msg) toast(msg);
    onChange?.();
    return true;
  };
  $('#sh-prepare')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#sh-prepare-btn');
    setBusy(btn, true);
    const r = await api(`${base}/label`, {
      method: 'POST',
      body: { recipientDocument: $('#sh-doc').value, invoiceKey: $('#sh-nfe').value || null },
    });
    setBusy(btn, false);
    const sfMsg = 'Etiqueta criada na SuperFrete. Confira o valor antes de pagar.';
    const meMsg = 'Etiqueta no carrinho do Melhor Envio. Confira o valor antes de comprar.';
    if (after(r, d.shipment.provider === 'SUPERFRETE' ? sfMsg : meMsg)) openDelivery(id, onChange);
  });
  $('#sh-buy')?.addEventListener('click', async () => {
    const price = d.shipment.labelPriceCents;
    const sf = d.shipment.provider === 'SUPERFRETE';
    const yes = await confirmDialog({
      title: sf ? 'Pagar etiqueta?' : 'Comprar etiqueta?',
      text: `Pedido ${o.code}: ${d.shipment.carrier} · ${d.shipment.service} por ${money(price)}, pago com o saldo ${sf ? 'da carteira SuperFrete' : 'do Melhor Envio'}. Esta ação não gera uma segunda etiqueta.`,
      okLabel: sf ? 'Pagar etiqueta' : 'Comprar etiqueta',
    });
    if (!yes) return;
    const btn = $('#sh-buy');
    setBusy(btn, true);
    const r = await api(`${base}/label/purchase`, {
      method: 'POST',
      body: { confirm: true, confirmPriceCents: price },
    });
    setBusy(btn, false);
    if (after(r, sf ? 'Etiqueta paga. Já pode imprimir.' : 'Etiqueta comprada.'))
      openDelivery(id, onChange);
  });
  $('#sh-generate')?.addEventListener('click', async () => {
    const btn = $('#sh-generate');
    setBusy(btn, true);
    const r = await api(`${base}/label/purchase`, {
      method: 'POST',
      body: { confirm: true, confirmPriceCents: d.shipment.labelPriceCents },
    });
    setBusy(btn, false);
    if (after(r, 'Etiqueta gerada.')) openDelivery(id, onChange);
  });
  $('#sh-remove')?.addEventListener('click', async () => {
    const sf = d.shipment.provider === 'SUPERFRETE';
    const yes = await confirmDialog({
      title: sf ? 'Cancelar etiqueta?' : 'Remover do carrinho?',
      text: sf
        ? 'A etiqueta ainda não paga é cancelada na SuperFrete. Depois você pode criar outra.'
        : 'A etiqueta ainda não paga sai do carrinho do Melhor Envio.',
      okLabel: sf ? 'Cancelar etiqueta' : 'Remover',
      danger: true,
    });
    if (!yes) return;
    const r = await api(`${base}/label`, { method: 'DELETE' });
    if (after(r, sf ? 'Etiqueta cancelada.' : 'Etiqueta removida do carrinho.'))
      openDelivery(id, onChange);
  });
  $('#sh-print')?.addEventListener('click', async () => {
    const btn = $('#sh-print');
    setBusy(btn, true);
    const r = await api(`${base}/label/print`, { method: 'POST', body: {} });
    setBusy(btn, false);
    if (!r.ok) {
      toast(r.error, 'err');
      return;
    }
    const url = r.data.url;
    if (/^https:\/\//.test(url)) {
      $('#sh-print-link').innerHTML =
        `<a class="btn btn-ghost" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Abrir etiqueta</a>`;
    }
  });
  $('#sh-sync')?.addEventListener('click', async () => {
    const btn = $('#sh-sync');
    setBusy(btn, true);
    const r = await api(`${base}/tracking/sync`, { method: 'POST', body: {} });
    setBusy(btn, false);
    if (!r.ok) {
      toast(r.error, 'err');
      return;
    }
    toast(
      r.data.changed ? `${r.data.changed} movimentação(ões) nova(s).` : 'Sem movimentações novas.',
    );
    onChange?.();
    openDelivery(id, onChange);
  });
}

async function openShippingIntegrations() {
  drawer.loading('Integrações de frete');
  const res = await api('/api/v1/admin/shipping/integrations');
  if (!res.ok) {
    drawer.open({ title: 'Integrações de frete', body: errorState(res.error) });
    return;
  }
  const { melhorEnvio: me, correios: co } = res.data;
  const list = (items) =>
    items.length
      ? `<ul class="hint">${items.map((x) => `<li class="mono">${esc(x)}</li>`).join('')}</ul>`
      : '<p class="hint">Nada faltando.</p>';
  const meState =
    !me.missingForQuotes.length && me.connected
      ? '<span class="badge ok">Pronto para cotar</span>'
      : '<span class="badge warn">Incompleto</span>';
  const coState = !co.missing.length
    ? '<span class="badge ok">Pronto para cotar</span>'
    : '<span class="badge warn">Incompleto</span>';
  const mode =
    { env_token: 'Token do servidor (variável de ambiente)', oauth: 'Conta conectada pelo painel' }[
      me.connectionMode
    ] || 'Não conectado';
  drawer.open({
    title: 'Integrações de frete',
    subtitle:
      'As credenciais ficam só no servidor; aqui aparecem apenas os nomes do que falta configurar.',
    body: `
      <section><h3 class="section-title">Melhor Envio ${meState}</h3>
        <div class="box">
          <div class="box-row"><span class="muted">Ambiente</span><span>${esc(me.environment === 'production' ? 'Produção' : 'Sandbox (testes)')}</span></div>
          <div class="box-row"><span class="muted">Conexão</span><span>${esc(mode)}</span></div>
          ${me.tokenExpiresAt ? `<div class="box-row"><span class="muted">Token renova em</span><span>${esc(fmtDate(me.tokenExpiresAt))}</span></div>` : ''}
        </div>
        <p class="hint">Falta para cotar:</p>${list(me.missingForQuotes)}
        <p class="hint">Falta para comprar etiquetas:</p>${list(me.missingForLabels)}
        ${me.canConnect ? '<div class="row-actions"><button class="btn btn-primary" type="button" id="me-connect">Conectar conta do Melhor Envio</button></div>' : ''}
      </section>
      <section><h3 class="section-title">Correios (contrato da loja) ${coState}</h3>
        <div class="box">
          <div class="box-row"><span class="muted">Ambiente</span><span>${esc(co.environment === 'producao' ? 'Produção' : 'Homologação (testes)')}</span></div>
          <div class="box-row"><span class="muted">Serviços</span><span>${co.services.length ? co.services.map((x) => `${esc(x.name)} <span class="mono">${esc(x.code)}</span>`).join(', ') : '—'}</span></div>
        </div>
        <p class="hint">Falta para cotar e rastrear:</p>${list(co.missing)}
        <p class="hint">A pré-postagem (etiqueta) dos Correios continua no sistema dos Correios.</p>
      </section>`,
  });
  $('#me-connect')?.addEventListener('click', async () => {
    const r = await api('/api/v1/admin/shipping/melhorenvio/authorize', {
      method: 'POST',
      body: {},
    });
    if (!r.ok) {
      toast(r.error, 'err');
      return;
    }
    if (/^https:\/\/(sandbox\.)?melhorenvio\.com\.br\//.test(r.data.url))
      globalThis.location.assign(r.data.url);
  });
}

// ---------------------------------------------------------------------------
// Entregas › Configurações de frete (somente ADMIN)
// ---------------------------------------------------------------------------
const SHIP_STORE_FIELDS = [
  ['originCep', 'CEP de origem', 'numeric', 9, ''],
  ['senderName', 'Nome do remetente', 'text', 80, 'span-2'],
  ['senderCompanyDocument', 'CNPJ', 'numeric', 18, ''],
  ['senderDocument', 'CPF (se não houver CNPJ)', 'numeric', 14, ''],
  ['senderStateRegister', 'Inscrição estadual (opcional)', 'text', 20, ''],
  ['senderPhone', 'Telefone com DDD', 'tel', 15, ''],
  ['senderEmail', 'E-mail', 'email', 120, 'span-2'],
  ['senderAddress', 'Rua', 'text', 120, 'span-2'],
  ['senderNumber', 'Número', 'text', 20, ''],
  ['senderComplement', 'Complemento (opcional)', 'text', 60, ''],
  ['senderDistrict', 'Bairro', 'text', 80, ''],
  ['senderCity', 'Cidade', 'text', 80, ''],
  ['senderState', 'UF', 'text', 2, ''],
];
const SHIP_PACKAGE_FIELDS = [
  ['packageWeightGrams', 'Peso (g)'],
  ['packageLengthCm', 'Comprimento (cm)'],
  ['packageWidthCm', 'Largura (cm)'],
  ['packageHeightCm', 'Altura (cm)'],
];
const SHIP_SECRET_LABELS = {
  sandboxToken: [
    'Token da SuperFrete · sandbox (testes)',
    'sandbox.superfrete.com › Integrações › Token. Usado quando o ambiente é Testes.',
  ],
  token: [
    'Token da SuperFrete · produção',
    'web.superfrete.com › Integrações › Token. Usado quando o ambiente é Produção.',
  ],
  sandboxWebhookSecret: [
    'Segredo do webhook · sandbox',
    'secret_token devolvido ao criar o webhook no sandbox.',
  ],
  webhookSecret: [
    'Segredo do webhook · produção',
    'secret_token devolvido ao criar o webhook em produção.',
  ],
  clientSecret: ['Client secret do aplicativo', 'Área Dev do Melhor Envio › seu aplicativo.'],
  accessToken: [
    'Token de acesso fixo (opcional)',
    'Alternativa ao botão Conectar. Se preenchido, tem prioridade.',
  ],
  accessCode: [
    'Código de acesso às APIs',
    'Gerado no CWS dos Correios para o usuário do Meu Correios.',
  ],
};

async function loadSuperFreteAccount(alive) {
  const r = await api('/api/v1/admin/shipping/superfrete/account');
  const box = $('#sf-account .panel-body');
  if (!alive() || !box) return;
  if (!r.ok) {
    box.innerHTML = `<p class="form-error">${esc(r.error)}</p>`;
    return;
  }
  const a = r.data;
  const conn = {
    ok: ['ok', 'Conectada'],
    unauthorized: ['danger', 'Token recusado'],
    unavailable: ['warn', 'Indisponível agora'],
    not_configured: ['warn', 'Não configurada'],
  }[a.connection] || ['', a.connection];
  const acc = a.account || {};
  box.innerHTML = `<dl class="dl">
      <div><dt>Conexão</dt><dd><span class="badge ${conn[0]}">${conn[1]}</span></dd></div>
      <div><dt>Ambiente</dt><dd>${a.environment === 'production' ? 'Produção' : 'Testes (sandbox)'}</dd></div>
      ${acc.name ? `<div><dt>Conta</dt><dd>${esc(acc.name)}</dd></div>` : ''}
      <div><dt>Saldo</dt><dd>${acc.balanceCents === null || acc.balanceCents === undefined ? '—' : esc(money(acc.balanceCents))}</dd></div>
      ${acc.shipmentsAvailable !== null && acc.shipmentsAvailable !== undefined ? `<div><dt>Etiquetas disponíveis no limite</dt><dd>${esc(acc.shipmentsAvailable)}</dd></div>` : ''}
      ${a.missing?.length ? `<div><dt>Falta configurar</dt><dd>${a.missing.map(esc).join(', ')}</dd></div>` : ''}
    </dl>
    ${a.message ? `<p class="${acc.balanceCents === 0 || a.connection !== 'ok' ? 'form-error' : 'hint'}" role="status">${esc(a.message)}</p>` : ''}
    <p class="hint muted small">O frete pago pela cliente fica com a loja; a SuperFrete cobra a etiqueta da carteira. Mantenha saldo antes de pagar etiquetas.</p>`;
}

function wireShipmentsList(alive) {
  const tabs = $('#sf-ship-tabs');
  const list = $('#sf-ship-list');
  if (!tabs || !list) return;
  const load = async (filter) => {
    $$('[data-filter]', tabs).forEach((b) => {
      const on = b.dataset.filter === filter;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    list.innerHTML = '<p class="muted">Carregando…</p>';
    const r = await api(`/api/v1/admin/shipping/shipments?filter=${encodeURIComponent(filter)}`);
    if (!alive()) return;
    if (!r.ok) {
      list.innerHTML = `<p class="form-error">${esc(r.error)}</p>`;
      return;
    }
    const items = r.data.items;
    if (!items.length) {
      list.innerHTML = '<p class="muted">Nada por aqui.</p>';
      return;
    }
    list.innerHTML = `<div class="table-wrap"><table class="data"><thead><tr><th>Pedido</th><th>Serviço</th><th>Etiqueta</th><th>Rastreio</th><th>Entrega</th></tr></thead><tbody>
      ${items
        .map(
          (i) => `<tr class="is-clickable" data-order="${esc(i.orderId)}" tabindex="0">
          <td><strong>${esc(i.code)}</strong><br><span class="muted small">${esc(i.city || '')}${i.state ? `/${esc(i.state)}` : ''}</span></td>
          <td>${esc(i.carrier)} · ${esc(i.service)}<br><span class="muted small">${esc(i.providerLabel)} · cobrado ${esc(money(i.priceCents))}</span></td>
          <td>${esc(i.labelStatusLabel)}${i.labelPriceCents ? `<br><span class="muted small">${esc(money(i.labelPriceCents))}</span>` : ''}${i.lastError ? `<br><span class="form-error small">${esc(i.lastError)}</span>` : ''}</td>
          <td>${i.trackingCode ? `<span class="mono">${esc(i.trackingCode)}</span>` : '—'}</td>
          <td>${esc(i.deliveryStatusLabel || '—')}${i.lastWebhook ? `<br><span class="muted small">${esc(i.lastWebhook.event)} · ${esc(fmtDate(i.lastWebhook.at))}</span>` : ''}</td>
        </tr>`,
        )
        .join('')}</tbody></table></div>`;
    $$('[data-order]', list).forEach((row) => {
      const open = () => openDelivery(row.dataset.order, () => load(filter));
      row.addEventListener('click', open);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') open();
      });
    });
  };
  $$('[data-filter]', tabs).forEach((b) =>
    b.addEventListener('click', () => load(b.dataset.filter)),
  );
  load('awaiting');
}

async function renderShippingSettings(root, alive) {
  setActions('');
  const res = await api('/api/v1/admin/shipping/settings');
  if (!alive()) return;
  if (!res.ok) {
    root.innerHTML = errorState(res.error, 'ss-retry');
    $('#ss-retry')?.addEventListener('click', () => renderShippingSettings(root, alive));
    return;
  }
  const oauth = /melhorenvio=(conectado|erro)/.exec(globalThis.location.hash);
  if (oauth) {
    toast(
      oauth[1] === 'conectado'
        ? 'Melhor Envio conectado.'
        : 'Não foi possível conectar o Melhor Envio. Tente de novo.',
      oauth[1] === 'conectado' ? 'ok' : 'err',
    );
    globalThis.history.replaceState(null, '', globalThis.location.pathname + '#/shipping-settings');
  }
  drawShippingSettings(root, res.data, alive);
}

function shipFieldHtml(key, label, values, envValues, opts = {}) {
  const value = values[key] ?? '';
  const fromEnv = !value && envValues[key];
  return `<label class="field ${opts.cls || ''}"><span>${esc(label)}${fromEnv ? ' <span class="badge">Variável do servidor</span>' : ''}</span>
    <input class="input${opts.mono ? ' mono' : ''}" name="${key}" ${opts.inputmode ? `inputmode="${opts.inputmode}"` : ''} type="${opts.type || 'text'}" maxlength="${opts.max || 120}" value="${esc(value)}" placeholder="${esc(fromEnv || opts.placeholder || '')}" autocomplete="off" spellcheck="false" ${opts.dis || ''} /></label>`;
}

function shipSecretHtml(key, st, ready) {
  const [label, help] = SHIP_SECRET_LABELS[key];
  const badge = st.set
    ? `<span class="badge ok">${st.source === 'panel' ? 'Salvo no painel' : 'Variável do servidor'}</span> <span class="mono small">${esc(st.hint || '')}</span>`
    : '<span class="badge">Não configurado</span>';
  return `<div class="field span-2"><span>${esc(label)} ${badge}</span>
    <div style="display:flex;gap:8px;align-items:center">
      <input class="input mono" name="${key}" type="password" autocomplete="new-password" spellcheck="false" placeholder="${st.set ? 'Cole um novo valor para substituir' : 'Cole o valor'}" ${ready ? '' : 'disabled'} />
      ${st.source === 'panel' ? `<button class="btn btn-danger btn-sm" type="button" data-clear-secret="${key}">Remover</button>` : ''}
    </div>
    <span class="hint muted small">${esc(help)}</span></div>`;
}

function shipStatusHtml(name, it, testId) {
  const conn =
    it.lastCheckOk === true
      ? ['ok', 'Conexão validada']
      : it.lastCheckOk === false
        ? ['danger', 'Falhou no último teste']
        : ['', 'Ainda não testada'];
  const envLabel =
    {
      sandbox: 'Testes (sandbox)',
      production: 'Produção',
      homologacao: 'Testes (homologação)',
      producao: 'Produção',
    }[it.environment] || it.environment;
  return `<section class="panel">
    <div class="panel-head"><div><h2>${esc(name)}</h2><p>${it.active ? 'Usada nas cotações do checkout.' : it.enabled ? 'Fora das cotações até completar a configuração.' : 'Desligada: fora das cotações.'}</p></div>
      <span class="badge ${it.active ? 'ok' : 'warn'}">${it.active ? 'Ativa' : 'Inativa'}</span></div>
    <div class="panel-body">
      <dl class="dl">
        <div><dt>Conexão</dt><dd><span class="badge ${conn[0]}">${conn[1]}</span></dd></div>
        <div><dt>Ambiente</dt><dd>${esc(envLabel)}</dd></div>
        <div><dt>Última verificação</dt><dd>${it.lastCheckAt ? esc(fmtDate(it.lastCheckAt)) : '—'}</dd></div>
        ${it.lastCheckMessage ? `<div><dt>Resultado</dt><dd>${esc(it.lastCheckMessage)}</dd></div>` : ''}
        ${it.missing.length ? `<div><dt>Falta configurar</dt><dd>${it.missing.map(esc).join(', ')}</dd></div>` : ''}
        ${it.missingForLabels?.length ? `<div><dt>Falta para etiquetas</dt><dd>${it.missingForLabels.map(esc).join(', ')}</dd></div>` : ''}
        ${it.connectionMode ? `<div><dt>Conta</dt><dd>${it.connectionMode === 'env_token' ? 'Token fixo' : `Conectada pelo painel${it.tokenExpiresAt ? ` · renova até ${esc(fmtDate(it.tokenExpiresAt))}` : ''}`}</dd></div>` : ''}
      </dl>
      <div class="form-actions"><button class="btn btn-ghost" type="button" id="${testId}">${icon('refresh')}Testar conexão</button></div>
      <p class="hint muted small">O teste só cota um pacote de exemplo do CEP de origem para ele mesmo. Nada é comprado.</p>
    </div></section>`;
}

function drawShippingSettings(root, d, alive) {
  const ready = d.encryptionReady;
  const st = d.store;
  const me = d.melhorEnvio;
  const co = d.correios;
  const sf = d.superfrete;
  const sv = st.values;
  const hookUrl = `${globalThis.location.origin}${sf.webhook.path}`;
  const services = [...(co.values.services || [])];
  while (services.length < 6) services.push({ code: '', name: '' });
  const callback = `${globalThis.location.origin}/api/v1/shipping/melhorenvio/callback`;
  root.innerHTML = `
    ${ready ? '' : `<div class="notice warn">${icon('alert')}<div><strong>Criptografia não configurada</strong>Sem a variável MYLLER_SETTINGS_ENCRYPTION_KEY no servidor, as credenciais não podem ser salvas aqui: continuam só nas variáveis da hospedagem. Os demais campos funcionam normalmente.</div></div>`}
    <div class="grid-2-even">${shipStatusHtml('SuperFrete', sf, 'ss-test-sf')}
      <section class="panel" id="sf-account"><div class="panel-head"><div><h2>Carteira SuperFrete</h2><p>Saldo usado para pagar as etiquetas.</p></div></div>
        <div class="panel-body"><p class="muted">Consultando…</p></div></section></div>
    <section class="panel">
      <div class="panel-head"><div><h2>Envios pela SuperFrete</h2><p>Pedidos pagos aguardando etiqueta, etiquetas em andamento, falhas e histórico. Clique no pedido para gerar, pagar ou imprimir a etiqueta.</p></div></div>
      <div class="panel-body">
        <div class="tabs" role="tablist" id="sf-ship-tabs">
          <button class="tab active" type="button" role="tab" aria-selected="true" data-filter="awaiting">Aguardando etiqueta</button>
          <button class="tab" type="button" role="tab" aria-selected="false" data-filter="in_progress">Em andamento</button>
          <button class="tab" type="button" role="tab" aria-selected="false" data-filter="errors">Falhas</button>
          <button class="tab" type="button" role="tab" aria-selected="false" data-filter="history">Histórico</button>
        </div>
        <div id="sf-ship-list"><p class="muted">Carregando…</p></div>
      </div>
    </section>
    <section class="panel">
      <div class="panel-head"><div><h2>SuperFrete</h2><p>Integração única de frete: cotação no checkout, etiquetas e rastreio.${sf.updatedAt ? ` Última alteração ${esc(fmtDate(sf.updatedAt))}${sf.updatedBy ? ` por ${esc(sf.updatedBy)}` : ''}.` : ''}</p></div></div>
      <form class="panel-body form-grid" id="ss-sf" autocomplete="off" novalidate>
        <label class="check span-2"><input type="checkbox" name="enabled" ${sf.enabled ? 'checked' : ''} /> Usar a SuperFrete nas cotações do checkout</label>
        <label class="field"><span>Ambiente</span><select class="select" name="environment"><option value="sandbox" ${sf.environment === 'sandbox' ? 'selected' : ''}>Testes (sandbox)</option><option value="production" ${sf.environment === 'production' ? 'selected' : ''}>Produção</option></select></label>
        ${shipFieldHtml('services', 'Serviços cotados (códigos)', sf.values, sf.envValues, { max: 30, mono: true, placeholder: sf.defaultServices })}
        ${shipFieldHtml('userAgent', 'Identificação com e-mail técnico', sf.values, sf.envValues, { cls: 'span-2', max: 120, placeholder: 'MYLLER Loja (contato@seudominio.com.br)' })}
        <p class="hint span-2">Códigos: 1 PAC, 2 SEDEX, 17 Mini Envios (Correios), 3 Jadlog, 31 Loggi, 33 J&amp;T (só em contas liberadas). Vazio usa ${esc(sf.defaultServices)}.</p>
        ${shipSecretHtml('sandboxToken', sf.secrets.sandboxToken, ready)}
        ${shipSecretHtml('token', sf.secrets.token, ready)}
        <div class="field span-2"><span>Webhook</span>
          <input class="input mono" readonly value="${esc(hookUrl)}" aria-label="Endereço do webhook" />
          <span class="hint muted small">Cadastre este endereço na SuperFrete com os eventos ${sf.webhook.events.map(esc).join(', ')}. Cole abaixo o secret_token que a SuperFrete devolve na criação. Notificações sem assinatura válida são recusadas.</span></div>
        ${shipSecretHtml('sandboxWebhookSecret', sf.secrets.sandboxWebhookSecret, ready)}
        ${shipSecretHtml('webhookSecret', sf.secrets.webhookSecret, ready)}
        <div class="form-actions span-2"><button class="btn btn-primary" type="submit" id="ss-sf-save">Salvar SuperFrete</button></div>
      </form>
    </section>
    <section class="panel">
      <div class="panel-head"><div><h2>Loja e expedição</h2><p>Origem das encomendas e remetente das etiquetas.${st.updatedAt ? ` Última alteração ${esc(fmtDate(st.updatedAt))}${st.updatedBy ? ` por ${esc(st.updatedBy)}` : ''}.` : ''}</p></div></div>
      <form class="panel-body form-grid" id="ss-store" autocomplete="off" novalidate>
        ${SHIP_STORE_FIELDS.map(([k, l, kind, max, cls]) => shipFieldHtml(k, l, sv, st.envValues, { cls, max, type: kind === 'email' ? 'email' : kind === 'tel' ? 'tel' : 'text', inputmode: kind === 'numeric' ? 'numeric' : '' })).join('')}
        <fieldset class="field span-2 measures"><legend>Embalagem padrão <span class="hint">(usada quando a peça não tem peso e medidas próprios)</span></legend>
          <div class="measures-grid">${SHIP_PACKAGE_FIELDS.map(([k, l]) => shipFieldHtml(k, l, sv, st.envValues, { inputmode: 'numeric', max: 5 })).join('')}</div>
        </fieldset>
        <label class="field"><span>Valor declarado</span><select class="select" name="declaredValueMode">${Object.entries(
          st.declaredModes,
        )
          .map(
            ([k, l]) =>
              `<option value="${k}" ${(sv.declaredValueMode || 'ITEMS') === k ? 'selected' : ''}>${esc(l)}</option>`,
          )
          .join('')}</select></label>
        <label class="field" id="ss-declared-wrap" ${(sv.declaredValueMode || 'ITEMS') === 'FIXED' ? '' : 'hidden'}><span>Valor fixo por envio</span><span class="input-prefix"><b>R$</b><input class="input" name="declaredValue" inputmode="decimal" placeholder="100,00" value="${esc(centsToInput(sv.declaredValueCents))}" /></span></label>
        <p class="hint span-2">O valor declarado entra na cotação e na etiqueta da SuperFrete (seguro).</p>
        <fieldset class="field span-2 measures"><legend>Retirada na loja física <span class="hint">(a cliente busca a peça e não paga frete)</span></legend>
          <label class="check"><input type="checkbox" name="pickupEnabled" ${sv.pickupEnabled ? 'checked' : ''} /> Oferecer retirada na loja no checkout</label>
          <label class="field"><span>Endereço da loja</span><input class="input" name="pickupAddress" maxlength="200" placeholder="Rua, número, bairro, cidade" value="${esc(sv.pickupAddress || '')}" /></label>
          <label class="field"><span>Horário de retirada</span><input class="input" name="pickupHours" maxlength="120" placeholder="Seg a sáb, 9h às 18h" value="${esc(sv.pickupHours || '')}" /></label>
          <label class="field"><span>Observação (opcional)</span><input class="input" name="pickupNotes" maxlength="200" placeholder="Ex.: traga um documento com foto" value="${esc(sv.pickupNotes || '')}" /></label>
        </fieldset>
        <div class="form-actions span-2"><button class="btn btn-primary" type="submit" id="ss-store-save">Salvar loja e expedição</button></div>
      </form>
    </section>
    <details class="panel legacy-integrations"><summary class="panel-head"><div><h2>Integrações antigas (fora do checkout)</h2><p>Melhor Envio e Correios diretos foram substituídos pela SuperFrete. Ficam aqui só para consultar pedidos antigos.</p></div></summary>
    <div class="grid-2-even">${shipStatusHtml('Melhor Envio', me, 'ss-test-me')}${shipStatusHtml('Correios (contrato da loja)', co, 'ss-test-co')}</div>
    <section class="panel">
      <div class="panel-head"><div><h2>Melhor Envio</h2><p>Dados do aplicativo criado na Área Dev do Melhor Envio.${me.updatedAt ? ` Última alteração ${esc(fmtDate(me.updatedAt))}${me.updatedBy ? ` por ${esc(me.updatedBy)}` : ''}.` : ''}</p></div></div>
      <form class="panel-body form-grid" id="ss-me" autocomplete="off" novalidate>
        <label class="check span-2"><input type="checkbox" name="enabled" ${me.enabled ? 'checked' : ''} /> Usar o Melhor Envio nas cotações</label>
        <label class="field"><span>Ambiente</span><select class="select" name="environment"><option value="sandbox" ${me.environment === 'sandbox' ? 'selected' : ''}>Testes (sandbox)</option><option value="production" ${me.environment === 'production' ? 'selected' : ''}>Produção</option></select></label>
        ${shipFieldHtml('clientId', 'Client ID', me.values, me.envValues, { inputmode: 'numeric', max: 12, mono: true })}
        ${shipFieldHtml('redirectUri', 'URL de retorno (cadastre igual no aplicativo)', me.values, me.envValues, { cls: 'span-2', max: 200, mono: true, placeholder: callback })}
        ${shipFieldHtml('userAgent', 'Identificação com e-mail técnico', me.values, me.envValues, { cls: 'span-2', max: 120, placeholder: 'MYLLER Loja (contato@seudominio.com.br)' })}
        ${shipSecretHtml('clientSecret', me.secrets.clientSecret, ready)}
        ${shipSecretHtml('accessToken', me.secrets.accessToken, ready)}
        <div class="form-actions span-2"><button class="btn btn-primary" type="submit" id="ss-me-save">Salvar Melhor Envio</button>
          ${!me.secrets.accessToken.set ? '<button class="btn btn-ghost" type="button" id="ss-me-connect">Conectar conta do Melhor Envio</button>' : ''}</div>
      </form>
    </section>
    <section class="panel">
      <div class="panel-head"><div><h2>Correios</h2><p>Exige contrato com os Correios e as APIs Preço e Prazo liberadas no contrato.${co.updatedAt ? ` Última alteração ${esc(fmtDate(co.updatedAt))}${co.updatedBy ? ` por ${esc(co.updatedBy)}` : ''}.` : ''}</p></div></div>
      <form class="panel-body form-grid" id="ss-co" autocomplete="off" novalidate>
        <label class="check span-2"><input type="checkbox" name="enabled" ${co.enabled ? 'checked' : ''} /> Usar os Correios nas cotações</label>
        <label class="field"><span>Ambiente</span><select class="select" name="environment"><option value="homologacao" ${co.environment === 'homologacao' ? 'selected' : ''}>Testes (homologação)</option><option value="producao" ${co.environment === 'producao' ? 'selected' : ''}>Produção</option></select></label>
        ${shipFieldHtml('username', 'Usuário do Meu Correios', co.values, co.envValues, { max: 60, mono: true })}
        ${shipSecretHtml('accessCode', co.secrets.accessCode, ready)}
        ${shipFieldHtml('postcard', 'Cartão de postagem', co.values, co.envValues, { inputmode: 'numeric', max: 16, mono: true })}
        ${shipFieldHtml('contract', 'Contrato (opcional)', co.values, co.envValues, { inputmode: 'numeric', max: 16, mono: true })}
        ${shipFieldHtml('dr', 'DR do contrato (opcional)', co.values, co.envValues, { inputmode: 'numeric', max: 2, mono: true })}
        <fieldset class="field span-2 measures"><legend>Serviços do contrato <span class="hint">(código de 5 números e nome; até 6)</span>${!co.values.services?.length && co.envValues.services ? ' <span class="badge">Variável do servidor</span>' : ''}</legend>
          <div class="services-grid">${services.map((sv2, i) => `<input class="input mono" name="svc-code-${i}" inputmode="numeric" maxlength="5" placeholder="Código" aria-label="Código do serviço ${i + 1}" value="${esc(sv2.code)}" /><input class="input" name="svc-name-${i}" maxlength="40" placeholder="Nome, ex.: SEDEX" aria-label="Nome do serviço ${i + 1}" value="${esc(sv2.name)}" />`).join('')}</div>
        </fieldset>
        <p class="hint span-2">A etiqueta (pré-postagem) dos Correios continua no sistema dos Correios; depois informe o código de rastreio na entrega.</p>
        <div class="form-actions span-2"><button class="btn btn-primary" type="submit" id="ss-co-save">Salvar Correios</button></div>
      </form>
    </section></details>`;

  const redraw = (data) => alive() && drawShippingSettings(root, data, alive);
  const formData = (form) =>
    Object.fromEntries(
      [...form.elements]
        .filter((e) => e.name)
        .map((e) => [e.name, e.type === 'checkbox' ? e.checked : e.value.trim()]),
    );
  const save = async (btn, url, body, msg) => {
    setBusy(btn, true);
    const r = await api(url, { method: 'PUT', body });
    setBusy(btn, false);
    if (!r.ok) {
      toast(r.error, 'err');
      return;
    }
    toast(msg);
    redraw(r.data);
  };
  const form = $('#ss-store');
  form.declaredValueMode.addEventListener(
    'change',
    () => ($('#ss-declared-wrap').hidden = form.declaredValueMode.value !== 'FIXED'),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const body = formData(form);
    const cents = body.declaredValue ? parseMoney(body.declaredValue) : null;
    if (body.declaredValueMode === 'FIXED' && cents === null)
      return fieldError(form.declaredValue, 'Valor declarado inválido.');
    delete body.declaredValue;
    body.declaredValueCents = cents;
    save(
      $('#ss-store-save'),
      '/api/v1/admin/shipping/settings/store',
      body,
      'Loja e expedição salvas.',
    );
  });
  const integrationForm = (id, path, label) => {
    const f = $(id);
    const clear = new Set();
    $$('[data-clear-secret]', f).forEach((b) =>
      b.addEventListener('click', async () => {
        const yes = await confirmDialog({
          title: 'Remover credencial?',
          text: 'O valor salvo no painel será apagado. Se houver variável do servidor, ela volta a valer.',
          okLabel: 'Remover',
          danger: true,
        });
        if (!yes) return;
        clear.add(b.dataset.clearSecret);
        save(
          b,
          `/api/v1/admin/shipping/settings/integrations/${path}`,
          { ...collect(), clearSecrets: [...clear] },
          'Credencial removida.',
        );
      }),
    );
    const collect = () => {
      const body = formData(f);
      if (path === 'correios') {
        body.services = [0, 1, 2, 3, 4, 5].map((i) => ({
          code: body[`svc-code-${i}`],
          name: body[`svc-name-${i}`],
        }));
        Object.keys(body)
          .filter((k) => k.startsWith('svc-'))
          .forEach((k) => delete body[k]);
      }
      Object.keys(SHIP_SECRET_LABELS).forEach((k) => {
        if (k in body && !body[k]) delete body[k];
      });
      return body;
    };
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const body = collect();
      $$('input[type="password"]', f).forEach((i) => (i.value = ''));
      save(
        $(`${id}-save`),
        `/api/v1/admin/shipping/settings/integrations/${path}`,
        body,
        `${label} salvo.`,
      );
    });
  };
  integrationForm('#ss-sf', 'superfrete', 'SuperFrete');
  integrationForm('#ss-me', 'melhorenvio', 'Melhor Envio');
  integrationForm('#ss-co', 'correios', 'Correios');
  const test = (btnId, path) =>
    $(btnId).addEventListener('click', async (e) => {
      setBusy(e.currentTarget, true);
      const r = await api(`/api/v1/admin/shipping/settings/integrations/${path}/test`, {
        method: 'POST',
        body: {},
      });
      setBusy(e.currentTarget, false);
      if (!r.ok) return toast(r.error, 'err');
      toast(r.data.message, r.data.ok ? 'ok' : 'err');
      redraw(r.data.settings);
    });
  test('#ss-test-sf', 'superfrete');
  test('#ss-test-me', 'melhorenvio');
  loadSuperFreteAccount(alive);
  wireShipmentsList(alive);
  test('#ss-test-co', 'correios');
  $('#ss-me-connect')?.addEventListener('click', async () => {
    const r = await api('/api/v1/admin/shipping/melhorenvio/authorize', {
      method: 'POST',
      body: {},
    });
    if (!r.ok) return toast(r.error, 'err');
    if (/^https:\/\/(sandbox\.)?melhorenvio\.com\.br\//.test(r.data.url))
      globalThis.location.assign(r.data.url);
  });
}

// ---------------------------------------------------------------------------
// Pedidos
// ---------------------------------------------------------------------------
const orderFilters = { q: '', status: '', paymentStatus: '', page: 1 };

async function renderOrders(root, alive) {
  const statusOpts = Object.entries(ORDER_STATUS)
    .map(
      ([k, [l]]) =>
        `<option value="${k}" ${orderFilters.status === k ? 'selected' : ''}>${esc(l)}</option>`,
    )
    .join('');
  const payOpts = Object.entries(PAY_STATUS)
    .map(
      ([k, [l]]) =>
        `<option value="${k}" ${orderFilters.paymentStatus === k ? 'selected' : ''}>${esc(l)}</option>`,
    )
    .join('');
  root.innerHTML = `<section class="panel">
    <div class="toolbar">
      <label class="search"><span class="sr-only">Buscar pedidos</span>${icon('search')}<input class="input" id="o-q" type="search" placeholder="Código, cliente ou destinatário" value="${esc(orderFilters.q)}" /></label>
      <select class="select" id="o-status" aria-label="Status do pedido"><option value="">Status: todos</option>${statusOpts}</select>
      <select class="select" id="o-pay" aria-label="Status do pagamento"><option value="">Pagamento: todos</option>${payOpts}</select>
      <span class="spacer"></span>
      <button class="btn btn-ghost" type="button" id="o-refresh">${icon('refresh')}Atualizar</button>
    </div>
    <div id="o-list">${skeleton(6)}</div>
    <div class="panel-foot" id="o-pager" hidden></div>
  </section>`;
  const load = async () => {
    const list = $('#o-list');
    list.innerHTML = skeleton(6);
    const params = new URLSearchParams({ page: orderFilters.page, pageSize: 20 });
    if (orderFilters.q) params.set('q', orderFilters.q);
    if (orderFilters.status) params.set('status', orderFilters.status);
    if (orderFilters.paymentStatus) params.set('paymentStatus', orderFilters.paymentStatus);
    const r = await api(`/api/v1/admin/orders?${params}`);
    if (!alive()) return;
    const pager = $('#o-pager');
    if (!r.ok) {
      list.innerHTML = errorState(r.error, 'o-retry');
      $('#o-retry')?.addEventListener('click', load);
      pager.hidden = true;
      return;
    }
    const { items, pagination } = r.data;
    if (!items.length) {
      const filtered = orderFilters.q || orderFilters.status || orderFilters.paymentStatus;
      list.innerHTML = stateBox(
        'empty',
        filtered ? 'Nenhum pedido com esses filtros' : 'Nenhum pedido ainda',
        filtered ? 'Ajuste a busca ou limpe os filtros.' : '',
      );
      pager.hidden = true;
      return;
    }
    list.innerHTML = table(
      [
        {
          label: 'Pedido',
          primary: true,
          render: (o) =>
            `<div class="cell-main ${o.kind ? '' : 'mono'}">${esc(o.code)}</div><div class="cell-sub">${esc(fmtDate(o.createdAt))} · ${esc(CHANNEL[o.channel] || o.channel || '')}</div>`,
        },
        {
          label: 'Cliente',
          render: (o) =>
            `<div>${esc(o.customer?.fullName || o.recipientName || 'Não informado')}</div><div class="cell-sub">${esc([o.shippingCity, o.shippingState].filter(Boolean).join(' / '))}</div>`,
        },
        { label: 'Status', render: (o) => badge(ORDER_STATUS, o.status) },
        { label: 'Pagamento', render: (o) => badge(PAY_STATUS, o.paymentStatus) },
        { label: 'Itens', cls: 'num', render: (o) => num(o._count?.items) },
        {
          label: 'Total',
          cls: 'num',
          render: (o) =>
            o.totalCents === null
              ? `<span class="muted">A cotar</span><div class="cell-sub">${esc(money(o.subtotalCents))} + frete</div>`
              : esc(money(o.totalCents)),
        },
      ],
      items,
      { rowAttrs: orderRowAttrs },
    );
    onRowOpen(list, 'tr[data-id]', (id) => openOrder(id, load));
    onRowOpen(list, 'tr[data-writeoff]', openWriteOffs);
    pager.innerHTML = pagerHtml(pagination);
    pager.hidden = false;
    bindPager(pager, (p) => {
      orderFilters.page = p;
      load();
    });
  };
  const refilter = () => {
    orderFilters.page = 1;
    load();
  };
  $('#o-q').addEventListener(
    'input',
    debounce((e) => {
      orderFilters.q = e.target.value.trim();
      refilter();
    }),
  );
  $('#o-status').addEventListener('change', (e) => {
    orderFilters.status = e.target.value;
    refilter();
  });
  $('#o-pay').addEventListener('change', (e) => {
    orderFilters.paymentStatus = e.target.value;
    refilter();
  });
  $('#o-refresh').addEventListener('click', load);
  await load();
}

async function openOrder(id, onChange) {
  drawer.loading('Pedido');
  const r = await api(`/api/v1/admin/orders/${encodeURIComponent(id)}`);
  if (!r.ok) {
    drawer.open({ title: 'Pedido', body: errorState(r.error) });
    return;
  }
  const o = r.data.order;
  const ship = o.shipping || {};
  const address = [
    [ship.street, ship.number].filter(Boolean).join(', '),
    ship.complement,
    ship.district,
    [ship.city, ship.state].filter(Boolean).join(' / '),
    ship.cep ? `CEP ${ship.cep}` : '',
  ].filter(Boolean);
  const items = (o.items || [])
    .map(
      (it) =>
        `<div class="box-row"><div><div class="cell-main">${esc(it.productNameSnapshot)}</div><div class="cell-sub">${esc(sizeText(it.sizeSnapshot))} · ${num(it.quantity)} × ${esc(money(it.unitPriceCents))}</div></div><b class="tnum">${esc(money(it.lineTotalCents))}</b></div>`,
    )
    .join('');
  const payments = (o.payments || [])
    .map(
      (p) =>
        `<div class="box-row"><div><div class="cell-main">${esc(PAY_METHOD[p.method] || p.method)} · ${esc(money(p.amountCents))}</div><div class="cell-sub">Gerado em ${esc(fmtDate(p.createdAt))}${p.paidAt ? ` · pago em ${esc(fmtDate(p.paidAt))}` : ''}</div></div>${badge(PAY_STATUS, p.status)}</div>`,
    )
    .join('');

  const statusEvents = (o.events || []).map((e) => ({
    at: e.at,
    text: e.label,
    tone: e.tone === 'warn' ? 'gold' : e.tone || '',
  }));
  const events = statusEvents.length
    ? statusEvents
    : [{ at: o.createdAt, text: 'Pedido criado', tone: '' }];
  (o.payments || []).forEach((p) => {
    events.push({
      at: p.createdAt,
      text: `Cobrança ${PAY_METHOD[p.method] || p.method} gerada (${money(p.amountCents)})`,
      tone: 'gold',
    });
    if (p.paidAt) events.push({ at: p.paidAt, text: 'Pagamento confirmado', tone: 'ok' });
  });
  (o.inventoryMovements || []).forEach((m) =>
    events.push({
      at: m.createdAt,
      text: `Estoque: ${(MOVE_TYPE[m.type] || [m.type])[0]} de ${m.quantity}`,
      tone: '',
    }),
  );
  if (!statusEvents.length && o.updatedAt && o.updatedAt !== o.createdAt)
    events.push({
      at: o.updatedAt,
      text: `Última atualização · status atual: ${(ORDER_STATUS[o.status] || [o.status])[0]}`,
      tone: o.status === 'CANCELED' ? 'danger' : '',
    });
  events.sort((a, b) => new Date(a.at) - new Date(b.at));

  const transitions = o.allowedTransitions || [];
  const canUpdate = can('orders:update') && transitions.length > 0;
  const statusForm = canUpdate
    ? `<section><h3 class="section-title">Atualizar status</h3>
        <form id="order-status-form" class="form-grid">
          <label class="field"><span>Novo status</span><select class="select" id="os-next" required><option value="">Selecione</option>${transitions
            .map((t) => `<option value="${t}">${esc((ORDER_STATUS[t] || [t])[0])}</option>`)
            .join('')}</select></label>
          <label class="field span-2" id="os-tracking-field" hidden><span>Código de rastreio <span class="hint">(aparece para a cliente em Meus pedidos)</span></span><input class="input" id="os-tracking" maxlength="40" autocomplete="off" value="${esc(o.trackingCode || '')}" placeholder="Ex.: QB123456789BR"></label>
          <label class="field span-2"><span>Nota interna <span class="hint">(opcional, visível só no painel)</span></span><textarea class="textarea" id="os-note" rows="2" maxlength="1000">${esc(o.adminNote || '')}</textarea></label>
          <p class="hint span-2 muted small">“Pago” só é aceito com pagamento confirmado pelo provedor do PIX. Pedidos pagos não podem ser cancelados por aqui.</p>
        </form></section>`
    : '';

  drawer.open({
    title: `Pedido ${o.code}`,
    subtitle: `${fmtDate(o.createdAt)} · ${CHANNEL[o.channel] || o.channel || ''}`,
    body: `
      <div style="display:flex;gap:8px;flex-wrap:wrap">${badge(ORDER_STATUS, o.status)}${badge(PAY_STATUS, o.paymentStatus)}<span class="badge plain">${esc(PAY_METHOD[o.paymentMethod] || o.paymentMethod || '—')}</span></div>
      <section><h3 class="section-title">Cliente e entrega</h3>
        <dl class="dl">
          <div><dt>Cliente</dt><dd>${esc(o.customer?.fullName || 'Compra sem cadastro')}</dd></div>
          <div><dt>E-mail</dt><dd>${esc(o.customer?.email || '—')}</dd></div>
          <div><dt>Destinatário</dt><dd>${esc(ship.recipientName || '—')}</dd></div>
          <div><dt>Telefone</dt><dd>${esc(ship.phone || o.customer?.phone || '—')}</dd></div>
          ${o.trackingCode ? `<div><dt>Rastreio</dt><dd>${esc(o.trackingCode)}</dd></div>` : ''}<div style="grid-column:1/-1"><dt>Endereço</dt><dd>${address.length ? address.map(esc).join('<br>') : '—'}</dd></div>
        </dl>
        ${o.customer && can('customers:read') ? `<button class="btn btn-ghost btn-sm" type="button" id="od-customer" style="margin-top:12px">Ver cadastro do cliente</button>` : ''}
      </section>
      <section><h3 class="section-title">Itens</h3>
        <div class="box">${items || '<div class="box-row muted">Sem itens.</div>'}
          <div class="totals">
            <div><span>Subtotal</span><span class="tnum">${esc(money(o.subtotalCents))}</span></div>
            ${o.discountCents ? `<div><span>Desconto</span><span class="tnum">− ${esc(money(o.discountCents))}</span></div>` : ''}
            <div><span>Frete</span><span class="tnum">${o.shippingCents === null ? 'A cotar' : esc(money(o.shippingCents))}</span></div>
            <div class="grand"><span>Total</span><span class="tnum">${o.totalCents === null ? 'Aguardando frete' : esc(money(o.totalCents))}</span></div>
          </div>
        </div>
      </section>
      <section><h3 class="section-title">Pagamentos</h3><div class="box">${payments || '<div class="box-row muted">Nenhuma cobrança gerada.</div>'}</div></section>
      ${o.paymentStatus === 'PAID' && o.delivery && can('deliveries:read') ? `<section><h3 class="section-title">Entrega</h3><div class="box"><div class="box-row"><div><div class="cell-main">${o.delivery.statusLabel ? esc(o.delivery.statusLabel) : 'Sem movimentação'}</div><div class="cell-sub">${esc(o.delivery.carrierLabel || 'Transportadora a definir')}${o.delivery.trackingCode ? ` · ${esc(o.delivery.trackingCode)}` : ''}</div></div><button class="btn btn-ghost btn-sm" type="button" id="od-delivery">Gerenciar entrega</button></div></div></section>` : ''}
      ${o.customerNote ? `<section><h3 class="section-title">Observação do cliente</h3><p style="margin:0">${esc(o.customerNote)}</p></section>` : ''}
      ${o.adminNote && !canUpdate ? `<section><h3 class="section-title">Nota interna</h3><p style="margin:0">${esc(o.adminNote)}</p></section>` : ''}
      <section><h3 class="section-title">Histórico</h3><ol class="timeline">${events
        .map((e) => `<li class="${e.tone}"><time>${esc(fmtDate(e.at))}</time>${esc(e.text)}</li>`)
        .join('')}</ol></section>
      ${statusForm}`,
    foot: canUpdate
      ? `<button class="btn btn-ghost" type="button" data-close-drawer>Fechar</button><button class="btn btn-primary" type="submit" form="order-status-form" id="os-save">Salvar status</button>`
      : '',
  });
  $('#od-customer')?.addEventListener('click', () => openCustomer(o.customer.id));
  $('#od-delivery')?.addEventListener('click', () => openDelivery(o.id, onChange));
  $('#os-next')?.addEventListener('change', (e) => {
    const field = $('#os-tracking-field');
    if (field) field.hidden = e.target.value !== 'SHIPPED';
  });
  $('#order-status-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const next = $('#os-next').value;
    if (!next) {
      toast('Selecione o novo status.', 'warn');
      return;
    }
    if (next === 'CANCELED') {
      const yes = await confirmDialog({
        title: 'Cancelar pedido?',
        text: `O pedido ${o.code} será cancelado e as reservas de estoque liberadas. Essa ação não pode ser desfeita.`,
        okLabel: 'Cancelar pedido',
        danger: true,
      });
      if (!yes) return;
    }
    const btn = $('#os-save');
    setBusy(btn, true);
    const res = await api(`/api/v1/admin/orders/${encodeURIComponent(o.id)}/status`, {
      method: 'PATCH',
      body: {
        status: next,
        adminNote: $('#os-note').value.trim() || null,
        ...(next === 'SHIPPED' ? { trackingCode: $('#os-tracking').value.trim() } : {}),
      },
    });
    setBusy(btn, false);
    if (!res.ok) {
      toast(res.error, 'err');
      return;
    }
    toast(`Pedido ${o.code}: ${(ORDER_STATUS[next] || [next])[0]}.`);
    onChange?.();
    openOrder(o.id, onChange);
  });
}

// ---------------------------------------------------------------------------
// Cotação de frete
// ---------------------------------------------------------------------------
async function renderShipping(root, alive) {
  setActions(
    `<button class="btn btn-ghost" type="button" id="sh-refresh">${icon('refresh')}<span class="btn-label">Atualizar</span></button>`,
  );
  $('#sh-refresh').addEventListener('click', () => renderShipping(root, alive));
  const r = await api('/api/v1/admin/orders/awaiting-shipping');
  if (!alive()) return;
  if (!r.ok) {
    root.innerHTML = `<div class="panel">${errorState(r.error)}</div>`;
    return;
  }
  const items = r.data.items || [];
  navCounts.shipping = items.length;
  buildNav();
  const canQuote = can('shipping:quote');
  const info = `<div class="notice info">${icon('info')}<div><strong>Como funciona</strong>Ao salvar o frete, o total do pedido é calculado e o cliente passa a poder pagar via PIX.${canQuote ? '' : ' Seu perfil pode consultar, mas somente administradores salvam cotações.'}</div></div>`;
  if (!items.length) {
    root.innerHTML = `${info}<section class="panel">${stateBox('empty', 'Nenhum pedido aguardando frete', 'Novos pedidos do site aparecem aqui automaticamente.')}</section>`;
    return;
  }
  root.innerHTML = `${info}<section class="panel"><div class="panel-head"><div><h2>${num(items.length)} pedido(s) aguardando cotação</h2><p>Mais antigos primeiro</p></div></div>${table(
    [
      {
        label: 'Pedido',
        primary: true,
        render: (o) =>
          `<div class="cell-main mono">${esc(o.code)}</div><div class="cell-sub">${esc(fmtDate(o.createdAt))} · ${esc(relTime(o.createdAt))}</div>`,
      },
      {
        label: 'Destino',
        render: (o) =>
          esc([o.shippingCity, o.shippingState].filter(Boolean).join(' / ') || '—') +
          (o.shippingCep ? `<div class="cell-sub">CEP ${esc(o.shippingCep)}</div>` : ''),
      },
      { label: 'Subtotal', cls: 'num', render: (o) => esc(money(o.subtotalCents)) },
      {
        label: 'Frete',
        cls: 'actions',
        render: (o) =>
          canQuote
            ? `<form class="ship-form" data-id="${esc(o.id)}" data-code="${esc(o.code)}" style="display:inline-flex;gap:8px;align-items:center"><span class="input-prefix" style="width:130px"><b>R$</b><input class="input" name="ship" inputmode="decimal" placeholder="0,00" aria-label="Frete do pedido ${esc(o.code)}" required /></span><button class="btn btn-primary btn-sm" type="submit">Salvar</button></form>`
            : '<span class="muted">Somente leitura</span>',
      },
    ],
    items,
  )}</section>`;
  $$('.ship-form', root).forEach((form) =>
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const cents = parseMoney(form.ship.value);
      if (cents === null || cents < 0) {
        toast('Valor de frete inválido. Use o formato 29,90.', 'warn');
        form.ship.focus();
        return;
      }
      const yes = await confirmDialog({
        title: 'Confirmar frete?',
        text: `Frete de ${money(cents)} para o pedido ${form.dataset.code}. O pagamento PIX será liberado para o cliente.`,
        okLabel: 'Salvar frete',
      });
      if (!yes) return;
      const btn = form.querySelector('button');
      setBusy(btn, true);
      const res = await api(
        `/api/v1/admin/orders/${encodeURIComponent(form.dataset.id)}/shipping`,
        { method: 'PATCH', body: { shippingCents: cents } },
      );
      setBusy(btn, false);
      if (!res.ok) {
        toast(res.error, 'err');
        return;
      }
      toast(
        `Frete salvo para ${res.data?.order?.code || form.dataset.code}. Total: ${money(res.data?.order?.totalCents)}.`,
      );
      renderShipping(root, alive);
    }),
  );
}

// ---------------------------------------------------------------------------
// Pagamentos
// ---------------------------------------------------------------------------
const PAY_PROVIDER = { MERCADOPAGO: 'Mercado Pago' };
const PAY_REVIEW = {
  duplicate_payment: 'Pedido pago duas vezes: devolver um dos PIX',
  amount_or_currency_mismatch: 'Valor recebido diferente do cobrado',
  external_reference_mismatch: 'A cobrança não corresponde a este pedido',
  environment_mismatch: 'Pagamento de teste em ambiente de Produção',
  stock_release_failed: 'Conferir a reserva de estoque',
};
const PAY_CREATE = {
  creating: 'Em andamento',
  created: 'Criada',
  uncertain: 'Sem resposta do provedor',
  rejected: 'Recusada pelo provedor',
};
const payFilters = { q: '', status: '', method: '', attention: false, page: 1 };

async function renderPayments(root, alive) {
  root.innerHTML = `<div id="pay-env"></div><section class="panel">
    <div class="toolbar">
      <label class="search"><span class="sr-only">Buscar pagamentos</span>${icon('search')}<input class="input" id="p-q" type="search" placeholder="Pedido, peça ou ID externo" value="${esc(payFilters.q)}" /></label>
      <select class="select" id="p-status" aria-label="Status"><option value="">Status: todos</option>${Object.entries(
        PAY_STATUS,
      )
        .map(
          ([k, [l]]) =>
            `<option value="${k}" ${payFilters.status === k ? 'selected' : ''}>${esc(l)}</option>`,
        )
        .join('')}</select>
      <select class="select" id="p-method" aria-label="Método"><option value="">Método: todos</option>${Object.entries(
        PAY_METHOD,
      )
        .map(
          ([k, l]) =>
            `<option value="${k}" ${payFilters.method === k ? 'selected' : ''}>${esc(l)}</option>`,
        )
        .join('')}</select>
      <label class="check"><input type="checkbox" id="p-attention" ${payFilters.attention ? 'checked' : ''} /> Com falha ou em revisão</label>
      <span class="spacer"></span>
      <button class="btn btn-ghost" type="button" id="p-refresh">${icon('refresh')}Atualizar</button>
    </div>
    <div class="panel-body muted small" id="p-received" hidden></div>
    <div id="p-list">${skeleton(6)}</div>
    <div class="panel-foot" id="p-pager" hidden></div>
  </section>`;
  api('/api/v1/checkout/config').then((cfg) => {
    if (!alive() || !cfg.ok) return;
    const list = cfg.data.providers || [];
    const line = (x) =>
      `${esc(x.name)}: ${x.available ? (x.environment === 'production' ? 'Produção, cobranças reais' : 'Sandbox, não movimenta dinheiro') : 'ligado, mas sem configuração completa'}`;
    const ok = list.some((x) => x.available);
    $('#pay-env').innerHTML =
      `<div class="notice ${ok ? 'info' : 'warn'}">${icon(ok ? 'check' : 'alert')}<div><strong>${ok ? 'PIX disponível no checkout' : 'Nenhum PIX disponível no checkout'}</strong>${list.length ? list.map(line).join(' · ') : 'Ative o Mercado Pago em Integrações PIX.'}</div></div>`;
  });
  const load = async () => {
    const list = $('#p-list');
    list.innerHTML = skeleton(6);
    const params = new URLSearchParams({ page: payFilters.page, pageSize: 20 });
    if (payFilters.q) params.set('q', payFilters.q);
    if (payFilters.status) params.set('status', payFilters.status);
    if (payFilters.method) params.set('method', payFilters.method);
    if (payFilters.attention) params.set('attention', '1');
    const r = await api(`/api/v1/admin/payments?${params}`);
    if (!alive()) return;
    const pager = $('#p-pager');
    const received = r.ok ? r.data.received : null;
    $('#p-received').hidden = !received?.count;
    if (received?.count)
      $('#p-received').innerHTML =
        `<strong>${esc(money(received.amountCents))} recebidos</strong> em ${num(received.count)} ${received.count === 1 ? 'pagamento' : 'pagamentos'}${received.writeOffs ? `, ${num(received.writeOffs)} por baixa na loja` : ''}`;
    if (!r.ok) {
      list.innerHTML = errorState(r.error);
      pager.hidden = true;
      return;
    }
    const { items, pagination } = r.data;
    if (!items.length) {
      list.innerHTML = stateBox('empty', 'Nenhum pagamento encontrado');
      pager.hidden = true;
      return;
    }
    list.innerHTML = table(
      [
        {
          label: 'Pedido',
          primary: true,
          render: (p) =>
            `<div class="cell-main ${p.kind ? '' : 'mono'}">${esc(p.order?.code || '—')}</div><div class="cell-sub">${esc(fmtDate(p.createdAt))}</div>`,
        },
        { label: 'Cliente', render: (p) => esc(p.order?.customer?.fullName || '—') },
        { label: 'Método', render: (p) => esc(PAY_METHOD[p.method] || p.method) },
        {
          label: 'Provedor',
          render: (p) =>
            p.kind === 'WRITE_OFF'
              ? 'Baixa no painel'
              : `${esc(PAY_PROVIDER[p.provider] || p.provider)}<div class="cell-sub mono">${esc(p.externalIdMasked || 'sem ID')}</div>`,
        },
        { label: 'Status', render: (p) => badge(PAY_STATUS, p.status) },
        {
          label: 'Expira',
          render: (p) =>
            p.status === 'PENDING' ? esc(fmtDate(p.expiresAt)) : '<span class="muted">—</span>',
        },
        { label: 'Valor', cls: 'num', render: (p) => esc(money(p.amountCents)) },
      ],
      items,
      { rowAttrs: orderRowAttrs },
    );
    onRowOpen(list, 'tr[data-id]', openPayment);
    onRowOpen(list, 'tr[data-writeoff]', openWriteOffs);
    pager.innerHTML = pagerHtml(pagination);
    pager.hidden = false;
    bindPager(pager, (pg) => {
      payFilters.page = pg;
      load();
    });
  };
  const refilter = () => {
    payFilters.page = 1;
    load();
  };
  $('#p-q').addEventListener(
    'input',
    debounce((e) => {
      payFilters.q = e.target.value.trim();
      refilter();
    }),
  );
  $('#p-status').addEventListener('change', (e) => {
    payFilters.status = e.target.value;
    refilter();
  });
  $('#p-method').addEventListener('change', (e) => {
    payFilters.method = e.target.value;
    refilter();
  });
  $('#p-attention').addEventListener('change', (e) => {
    payFilters.attention = e.target.checked;
    refilter();
  });
  $('#p-refresh').addEventListener('click', load);
  await load();
}

async function openPayment(id) {
  drawer.loading('Pagamento');
  const r = await api(`/api/v1/admin/payments/${encodeURIComponent(id)}`);
  if (!r.ok) {
    drawer.open({ title: 'Pagamento', body: errorState(r.error) });
    return;
  }
  const p = r.data.payment;
  const md = p.metadata || {};
  drawer.open({
    title: `Pagamento ${PAY_METHOD[p.method] || p.method}`,
    subtitle: `Pedido ${p.order?.code || '—'}`,
    body: `
      <div style="display:flex;gap:8px;flex-wrap:wrap">${badge(PAY_STATUS, p.status)}<span class="badge plain">${esc(p.providerName || p.provider)}</span>${md.environment === 'sandbox' ? '<span class="badge warn">Teste</span>' : ''}</div>
      ${md.review || md.hold || md.lateApproval ? `<div class="notice warn">${icon('alert')}<div><strong>Precisa de conferência</strong>${esc(PAY_REVIEW[md.review] || (md.hold ? 'O provedor confirmou o PIX, mas ainda não liberou o valor. Não envie o pedido.' : 'Pago depois do prazo: as peças podem ter voltado à venda.'))}</div></div>` : ''}
      <section><h3 class="section-title">Cobrança</h3><dl class="dl">
        <div><dt>Valor</dt><dd class="tnum">${esc(money(p.amountCents))}</dd></div>
        <div><dt>ID no provedor</dt><dd class="mono">${esc(p.externalId || '—')}</dd></div>
        <div><dt>Gerado em</dt><dd>${esc(fmtDate(p.generatedAt || p.createdAt))}</dd></div>
        <div><dt>Expira em</dt><dd>${esc(fmtDate(p.expiresAt))}</dd></div>
        <div><dt>Pago em</dt><dd>${esc(fmtDate(p.paidAt))}</dd></div>
        <div><dt>Status no provedor</dt><dd>${esc(md.providerStatus || '—')}${md.providerStatusDetail ? ` <span class="muted">(${esc(md.providerStatusDetail)})</span>` : ''}</dd></div>
        ${md.providerCreateState ? `<div><dt>Criação no provedor</dt><dd>${esc(PAY_CREATE[md.providerCreateState] || md.providerCreateState)}${md.providerCreateError ? ` <span class="muted">(${esc(md.providerCreateError)})</span>` : ''}</dd></div>` : ''}
        ${md.closeState === 'uncertain' ? '<div><dt>Cancelamento</dt><dd>Ainda não confirmado pelo provedor; será tentado de novo</dd></div>' : ''}
      </dl></section>
      <section><h3 class="section-title">Pedido</h3><dl class="dl">
        <div><dt>Código</dt><dd class="mono">${esc(p.order?.code || '—')}</dd></div>
        <div><dt>Status</dt><dd>${badge(ORDER_STATUS, p.order?.status)}</dd></div>
        <div><dt>Cliente</dt><dd>${esc(p.order?.customer?.fullName || '—')}</dd></div>
        <div><dt>Total do pedido</dt><dd class="tnum">${esc(money(p.order?.totalCents))}</dd></div>
      </dl>
      ${can('orders:read') && p.order?.id ? `<button class="btn btn-ghost btn-sm" type="button" id="pd-order" style="margin-top:12px">Abrir pedido</button>` : ''}</section>
      <section><h3 class="section-title">Histórico</h3>${
        (p.events || []).length
          ? `<ul class="list">${p.events
              .map(
                (e) =>
                  `<li><div class="grow"><div class="title">${esc(e.type)} · ${esc(e.result || 'recebido')}</div><div class="cell-sub">${esc(fmtDate(e.createdAt))}${e.attempts > 1 ? ` · recebido ${num(e.attempts)} vezes` : ''}${e.detail ? ` · ${esc(e.detail)}` : ''}</div></div></li>`,
              )
              .join('')}</ul>`
          : '<p class="muted small">Sem eventos registrados (pagamentos antigos não têm histórico).</p>'
      }</section>
      ${can('orders:update') && p.externalId ? `<button class="btn btn-ghost btn-sm" type="button" id="pd-sync">${icon('refresh')}Consultar no provedor</button>` : ''}
      <p class="muted small" style="margin:0">O pagamento só é confirmado por consulta autenticada ao provedor (webhook, tela da cliente ou este botão). Não há confirmação manual.</p>`,
  });
  $('#pd-sync')?.addEventListener('click', async (e) => {
    setBusy(e.currentTarget, true);
    const res = await api(`/api/v1/admin/payments/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
    });
    if (!res.ok) {
      setBusy($('#pd-sync'), false);
      return toast(res.error, 'err');
    }
    toast(`Consulta feita: ${res.data.result}.`);
    openPayment(id);
  });
  $('#pd-order')?.addEventListener('click', () => openOrder(p.order.id));
}

// ---------------------------------------------------------------------------
// Produtos
// ---------------------------------------------------------------------------
const productFilters = { name: '', isActive: '', categoryId: '', section: '', page: 1 };
let catalogCache = null;

async function loadCatalogRefs(force = false) {
  if (catalogCache && !force) return catalogCache;
  const [cats, sizes] = await Promise.all([
    api('/api/v1/admin/categories'),
    api('/api/v1/admin/sizes'),
  ]);
  catalogCache = {
    categories: cats.ok ? cats.data.items : [],
    sizes: sizes.ok ? sizes.data.items : [],
    error: cats.ok && sizes.ok ? null : cats.error || sizes.error,
  };
  return catalogCache;
}

async function renderProducts(root, alive) {
  if (can('products:create')) {
    setActions(
      `<button class="btn btn-gold" type="button" id="pr-new">${icon('plus')}<span class="btn-label">Novo produto</span></button>`,
    );
    $('#pr-new').addEventListener('click', () => openProductForm(null, () => load()));
    const bar = $('#pr-new').parentElement;
    bar.insertAdjacentHTML(
      'afterbegin',
      `<button class="btn btn-ghost" type="button" id="pr-import">${icon('upload')}<span class="btn-label">Importar peças</span></button>`,
    );
    $('#pr-import').addEventListener('click', () => openImportForm(() => load()));
  }
  const refs = await loadCatalogRefs();
  if (!alive()) return;
  root.innerHTML = `<section class="panel">
    <div class="toolbar">
      <label class="search"><span class="sr-only">Buscar produtos</span>${icon('search')}<input class="input" id="pr-q" type="search" placeholder="Nome do produto" value="${esc(productFilters.name)}" /></label>
      <select class="select" id="pr-cat" aria-label="Categoria"><option value="">Categoria: todas</option>${refs.categories.map((c) => `<option value="${esc(c.id)}" ${productFilters.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <select class="select" id="pr-sec" aria-label="Onde aparece"><option value="">Onde aparece: todas</option>${sectionOptions(productFilters.section)}</select>
      <select class="select" id="pr-status" aria-label="Situação"><option value="">Ativos e inativos</option><option value="true" ${productFilters.isActive === 'true' ? 'selected' : ''}>Somente ativos</option><option value="false" ${productFilters.isActive === 'false' ? 'selected' : ''}>Somente inativos</option></select>
    </div>
    <div id="pr-list">${skeleton(6)}</div>
    <div class="panel-foot" id="pr-pager" hidden></div>
  </section>`;
  const load = async () => {
    const list = $('#pr-list');
    list.innerHTML = skeleton(6);
    const params = new URLSearchParams({ page: productFilters.page, pageSize: 15 });
    for (const k of ['name', 'isActive', 'categoryId', 'section'])
      if (productFilters[k]) params.set(k, productFilters[k]);
    const r = await api(`/api/v1/admin/products?${params}`);
    if (!alive()) return;
    const pager = $('#pr-pager');
    if (!r.ok) {
      list.innerHTML = errorState(r.error);
      pager.hidden = true;
      return;
    }
    const { items, pagination } = r.data;
    if (!items.length) {
      const filtered = Object.entries(productFilters).some(([k, v]) => k !== 'page' && v);
      list.innerHTML = stateBox(
        'empty',
        filtered ? 'Nenhum produto com esses filtros' : 'Nenhum produto cadastrado',
        filtered
          ? ''
          : can('products:create')
            ? 'Use “Novo produto” para cadastrar o primeiro.'
            : '',
      );
      pager.hidden = true;
      return;
    }
    list.innerHTML = table(
      [
        {
          label: 'Produto',
          primary: true,
          render: (p) =>
            `<div class="cell-product"><img class="thumb" src="${esc(p.primaryImageUrl || p.primaryImage?.url || '/assets/img/placeholder-product.svg')}" alt="" loading="lazy" width="44" height="56" /><div><div class="cell-main">${esc(p.name)}</div><div class="cell-sub">${esc(p.category?.name || 'Sem categoria')}</div></div></div>`,
        },
        {
          label: 'Onde aparece',
          render: (p) =>
            can('products:update')
              ? `<select class="select" data-section="${esc(p.id)}" data-name="${esc(p.name)}" data-current="${esc(p.section)}" aria-label="Onde ${esc(p.name)} aparece na loja">${sectionOptions(p.section)}</select>`
              : esc(SECTION[p.section] || p.section || ''),
        },
        {
          label: 'Preço PIX',
          cls: 'num',
          render: (p) =>
            `<b>${esc(money(p.pricePixCents))}</b>${p.priceNormalCents !== null && p.priceNormalCents !== undefined ? `<div class="cell-sub">Normal ${esc(money(p.priceNormalCents))}</div>` : ''}`,
        },
        {
          label: 'Estoque',
          cls: 'num',
          render: (p) =>
            `${num(p.stockAvailable)} disp.<div class="cell-sub">${num(p.variantsCount)} tamanho(s) · ${num(p.stockOnHand)} físico</div>`,
        },
        {
          label: 'Situação',
          render: (p) =>
            p.isActive
              ? '<span class="badge ok">Ativo</span>'
              : '<span class="badge">Inativo</span>',
        },
        {
          label: 'Ações',
          cls: 'actions',
          render: (p) =>
            `${can('products:toggle') ? `<button class="btn btn-ghost btn-sm" type="button" data-toggle="${esc(p.id)}" data-name="${esc(p.name)}" data-active="${p.isActive}">${p.isActive ? 'Desativar' : 'Ativar'}</button>` : ''}<button class="btn btn-ghost btn-sm" type="button" data-edit="${esc(p.id)}">${can('products:update') ? 'Editar' : 'Ver'}</button>`,
        },
      ],
      items,
      { rowAttrs: (p) => `class="is-clickable" tabindex="0" data-id="${esc(p.id)}"` },
    );
    onRowOpen(list, 'tr[data-id]', (id) => openProductForm(id, load));
    $$('[data-edit]', list).forEach((b) =>
      b.addEventListener('click', () => openProductForm(b.dataset.edit, load)),
    );
    $$('[data-section]', list).forEach((sel) =>
      sel.addEventListener('change', async () => {
        sel.disabled = true;
        const res = await api(`/api/v1/admin/products/${encodeURIComponent(sel.dataset.section)}`, {
          method: 'PATCH',
          body: { section: sel.value },
        });
        sel.disabled = false;
        if (!res.ok) {
          sel.value = sel.dataset.current;
          toast(res.error, 'err');
          return;
        }
        sel.dataset.current = sel.value;
        toast(`${sel.dataset.name}: ${SECTION[sel.value]}.`);
        if (productFilters.section) load();
      }),
    );
    $$('[data-toggle]', list).forEach((b) =>
      b.addEventListener('click', async () => {
        const active = b.dataset.active === 'true';
        const yes = await confirmDialog({
          title: active ? 'Desativar produto?' : 'Ativar produto?',
          text: active
            ? `“${b.dataset.name}” deixará de aparecer na loja. Pedidos e estoque existentes são preservados.`
            : `“${b.dataset.name}” voltará a aparecer na loja.`,
          okLabel: active ? 'Desativar' : 'Ativar',
          danger: active,
        });
        if (!yes) return;
        setBusy(b, true);
        const res = await api(
          `/api/v1/admin/products/${encodeURIComponent(b.dataset.toggle)}/toggle`,
          { method: 'PATCH' },
        );
        setBusy(b, false);
        if (!res.ok) {
          toast(res.error, 'err');
          return;
        }
        toast(res.data.isActive ? 'Produto ativado.' : 'Produto desativado.');
        load();
      }),
    );
    pager.innerHTML = pagerHtml(pagination);
    pager.hidden = false;
    bindPager(pager, (pg) => {
      productFilters.page = pg;
      load();
    });
  };
  const refilter = () => {
    productFilters.page = 1;
    load();
  };
  $('#pr-q').addEventListener(
    'input',
    debounce((e) => {
      productFilters.name = e.target.value.trim();
      refilter();
    }),
  );
  $('#pr-cat').addEventListener('change', (e) => {
    productFilters.categoryId = e.target.value;
    refilter();
  });
  $('#pr-sec').addEventListener('change', (e) => {
    productFilters.section = e.target.value;
    refilter();
  });
  $('#pr-status').addEventListener('change', (e) => {
    productFilters.isActive = e.target.value;
    refilter();
  });
  await load();
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

// ---------------------------------------------------------------------------
// Importar várias peças (planilha ou PDF com tabela)
// ---------------------------------------------------------------------------
const IMPORT_ACCEPT =
  '.csv,.xlsx,.pdf,text/csv,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function importRowHtml(r, i) {
  const bad = r.errors.length > 0;
  const line = esc(String(r.line ?? ''));
  const sizes = r.sizes
    .map((z) => `<span class="imp-size">${esc(z.label)} <b>${z.stock}</b></span>`)
    .join('');
  const notes = [
    ...r.errors.map((e) => `<li class="imp-err">${icon('alert')}${esc(e)}</li>`),
    ...r.warnings.map((w) => `<li class="imp-warn">${icon('info')}${esc(w)}</li>`),
  ].join('');
  const price = r.pricePixCents ? (r.pricePixCents / 100).toFixed(2).replace('.', ',') : '';
  const photos = r.photos || [];
  const photoHtml = photos.length
    ? `<div class="imp-photos">${photos
        .slice(0, 3)
        .map((ph, n) =>
          ph.src
            ? `<img src="${esc(ph.src)}" alt="Foto ${n + 1} de ${esc(r.name || 'peça')}" width="48" height="60" loading="lazy" />`
            : `<span class="imp-photo-off" title="Foto grande: aparece depois de importar">${icon('image')}</span>`,
        )
        .join(
          '',
        )}${photos.length > 3 ? `<span class="imp-photo-more">+${photos.length - 3}</span>` : ''}</div>`
    : '<span class="muted small">Sem foto</span>';
  return `<tr class="${bad ? 'is-bad' : 'is-ok'}" data-row="${i}">
    <td class="imp-line" data-label="Linha">${line}</td>
    <td class="imp-photo-cell" data-label="Fotos">${photoHtml}</td>
    <td data-label="Nome"><input class="input imp-input" data-f="name" value="${esc(r.name)}" aria-label="Nome, linha ${line}" maxlength="200" placeholder="Nome da peça" /></td>
    <td data-label="Categoria"><input class="input imp-input" data-f="category" value="${esc(r.category)}" aria-label="Categoria, linha ${line}" maxlength="100" placeholder="Categoria" list="imp-cats" /></td>
    <td data-label="Preço PIX"><div class="imp-money"><span aria-hidden="true">R$</span><input class="input imp-input imp-price" data-f="price" inputmode="decimal" value="${price}" aria-label="Preço PIX, linha ${line}" placeholder="0,00" /></div></td>
    <td data-label="Tamanhos"><div class="imp-sizes">${sizes || '<span class="muted">—</span>'}</div></td>
    <td class="imp-status" data-label="Situação">${bad ? '<span class="badge danger">Corrigir</span>' : '<span class="badge ok">Pronta</span>'}${notes ? `<ul class="imp-notes">${notes}</ul>` : ''}</td>
  </tr>`;
}

function readImportEdits(body, rows) {
  body.querySelectorAll('tr[data-row]').forEach((tr) => {
    const r = rows[Number(tr.dataset.row)];
    r.name = tr.querySelector('[data-f=name]').value.trim();
    r.category = tr.querySelector('[data-f=category]').value.trim();
    const raw = tr.querySelector('[data-f=price]').value.replace(/[^\d,.]/g, '');
    const num = Number(raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw);
    r.pricePixCents = raw && Number.isFinite(num) ? Math.round(num * 100) : null;
  });
  return rows;
}

async function openImportForm(onDone) {
  const refs = await loadCatalogRefs();
  const fmtSize = (n) =>
    n < 1024 * 1024
      ? `${Math.max(1, Math.round(n / 1024))} KB`
      : `${(n / 1048576).toFixed(1).replace('.', ',')} MB`;
  const body = drawer.open({
    title: 'Importar peças',
    subtitle: 'Cadastre várias peças de uma vez. Nada é gravado antes da sua confirmação.',
    body: `<ol class="imp-steps">
        <li><span class="imp-num">1</span><div><strong>Envie o arquivo</strong><span>Planilha ou PDF com uma peça por linha.</span></div></li>
        <li><span class="imp-num">2</span><div><strong>Confira a prévia</strong><span>Corrija nome, categoria e preço aqui.</span></div></li>
        <li><span class="imp-num">3</span><div><strong>Importe</strong><span>Entram desativadas; depois é pôr fotos e ativar.</span></div></li>
      </ol>
      <label class="imp-drop" id="imp-drop">
        <input class="sr-only" type="file" id="imp-file" accept="${IMPORT_ACCEPT}" />
        <span class="imp-drop__icon">${icon('upload')}</span>
        <strong id="imp-drop-title">Arraste o arquivo aqui ou clique para escolher</strong>
        <span class="imp-drop__hint" id="imp-drop-hint">Excel (.xlsx), CSV ou PDF (com as fotos) · até 300 peças; PDF até 25 MB</span>
      </label>
      <div class="imp-options">
        <label class="field imp-defcat"><span>Categoria das peças sem categoria no arquivo</span>
          <input class="input" id="imp-defcat" list="imp-cats" maxlength="100" placeholder="Ex.: Vestidos" /></label>
        <label class="check"><input type="checkbox" id="imp-newcat" /> <span>Criar as categorias que ainda não existem</span></label>
        <a class="btn btn-ghost btn-sm" href="/api/v1/admin/products/import/template" download>${icon('download')}Baixar planilha modelo</a>
      </div>
      <details class="imp-help"><summary>Quais colunas o arquivo pode ter?</summary>
        <p><strong>Obrigatórias:</strong> Nome, Categoria e Preço (ou Preço PIX).</p>
        <p><strong>Opcionais:</strong> Preço normal, Tamanhos, Estoque, Seção (Novidades, Nova coleção ou Estoque), Descrição, Código e Peso (g).</p>
        <p><strong>Tamanhos:</strong> “P, M, G” usa o mesmo estoque para todos; “P:2, M:4” informa o estoque de cada um. Sem tamanho, a peça fica com “Tamanho único”.</p>
        <p><strong>PDF em tabela:</strong> uma peça por linha; a foto ao lado de cada linha vai para aquela peça.</p>
        <p><strong>PDF catálogo:</strong> uma peça por página, com o nome na primeira linha, o preço em R$ (“De R$ 209,90 por R$ 189,90” também vale) e, se quiser, “Tamanhos: P, M, G”, “Estoque: 3”, “Categoria: Vestidos” e “Ref: VST-01”. O resto do texto vira a descrição, com as mesmas quebras de linha; as fotos da página vão para a peça, a maior como principal.</p>
        <p>PDF escaneado (foto de papel) não tem texto para ler: use a planilha. Planilhas não trazem fotos.</p>
      </details>
      <datalist id="imp-cats">${refs.categories.map((c) => `<option value="${esc(c.name)}"></option>`).join('')}</datalist>
      <div id="imp-result" aria-live="polite"></div>`,
  });
  drawer.el.classList.add('is-wide');
  let rows = [];
  let file = null;
  const result = body.querySelector('#imp-result');
  const drop = body.querySelector('#imp-drop');
  const newCat = body.querySelector('#imp-newcat');
  const defCat = body.querySelector('#imp-defcat');
  const draw = (data) => {
    rows = data.rows;
    const onlyBad = data.invalid > 0;
    result.innerHTML = `<div class="imp-stats">
        <div class="imp-stat"><span>Lidas</span><strong>${data.total}</strong></div>
        <div class="imp-stat is-ok"><span>Prontas</span><strong>${data.valid}</strong></div>
        <div class="imp-stat"><span>Fotos</span><strong>${rows.reduce((t, row) => t + (row.photos || []).length, 0)}</strong></div>
        <div class="imp-stat ${data.invalid ? 'is-bad' : ''}"><span>Para corrigir</span><strong>${data.invalid}</strong></div>
      </div>
      ${data.invalid ? `<label class="check imp-filter"><input type="checkbox" id="imp-only-bad" ${onlyBad ? 'checked' : ''} /> <span>Mostrar só as que precisam de correção</span></label>` : ''}
      <div class="table-wrap imp-wrap"><table class="table imp-table"><thead><tr><th>Linha</th><th>Fotos</th><th>Nome</th><th>Categoria</th><th>Preço PIX</th><th>Tamanhos e estoque</th><th>Situação</th></tr></thead>
      <tbody>${rows.map(importRowHtml).join('')}</tbody></table></div>
      <div class="imp-bar">
        <p class="muted small">${data.invalid ? 'As linhas “Corrigir” ficam de fora se você importar agora.' : 'Tudo certo. As peças entram desativadas.'}</p>
        ${data.invalid ? `<button class="btn btn-ghost" type="button" id="imp-recheck">${icon('refresh')}Conferir correções</button>` : ''}
        <button class="btn btn-gold" type="button" id="imp-go" ${data.valid ? '' : 'disabled'}>${icon('check')}Importar ${data.valid} ${data.valid === 1 ? 'peça' : 'peças'}</button>
      </div>`;
    const table = result.querySelector('.imp-table');
    const filter = result.querySelector('#imp-only-bad');
    const applyFilter = () => table.classList.toggle('only-bad', !!filter?.checked);
    filter?.addEventListener('change', applyFilter);
    applyFilter();
    result.querySelector('#imp-recheck')?.addEventListener('click', () => send(true));
    result.querySelector('#imp-go')?.addEventListener('click', () => send(false));
  };
  const send = async (onlyCheck) => {
    const btn = result.querySelector(onlyCheck ? '#imp-recheck' : '#imp-go');
    readImportEdits(result, rows);
    if (!onlyCheck) {
      const ok = await confirmDialog({
        title: 'Importar peças?',
        text: 'As peças prontas serão criadas desativadas, com o estoque informado. As linhas com erro ficam de fora.',
        okLabel: 'Importar',
      });
      if (!ok) return;
    }
    setBusy(btn, true);
    const payload = {
      rows: rows.map((row) => ({
        ...row,
        images: (row.photos || []).map((ph) => ph.ref),
        photos: undefined,
      })),
      createCategories: newCat.checked,
      dryRun: onlyCheck,
    };
    let res;
    if (!onlyCheck && payload.rows.some((row) => row.images.length) && file) {
      // As fotos não voltam pela rede: o servidor lê de novo o mesmo PDF.
      const form = new globalThis.FormData();
      form.append('file', file);
      form.append('payload', JSON.stringify(payload));
      res = await api('/api/v1/admin/products/import', { method: 'POST', raw: form });
    } else {
      res = await api('/api/v1/admin/products/import', { method: 'POST', body: payload });
    }
    setBusy(btn, false);
    if (!res.ok) {
      toast(res.error, 'err');
      return;
    }
    if (onlyCheck) {
      const seen = new Map(rows.map((row) => [row.line, row.photos]));
      res.data.rows.forEach((row) => {
        row.photos = seen.get(row.line) || [];
      });
      draw(res.data);
      toast(
        res.data.invalid
          ? `Ainda faltam ${res.data.invalid} para corrigir`
          : 'Todas as peças estão prontas',
      );
      return;
    }
    const n = res.data.created.length;
    const ph = res.data.photosSaved || 0;
    const phFail = res.data.photosFailed || [];
    toast(`${n} ${n === 1 ? 'peça importada' : 'peças importadas'} (desativadas)`);
    result.innerHTML = `<div class="imp-done">${icon('check')}<div><strong>${n} ${n === 1 ? 'peça criada' : 'peças criadas'}</strong>
        <span>${ph ? `${ph} ${ph === 1 ? 'foto salva' : 'fotos salvas'}. ` : ''}Estão desativadas: confira na lista de produtos e ative.${res.data.skipped.length ? ` ${res.data.skipped.length} linha(s) ficaram de fora por erro.` : ''}${phFail.length ? ` Não deu para salvar as fotos de: ${esc(phFail.join(', '))}; envie pelo cadastro da peça.` : ''}</span></div></div>
      <div class="imp-bar"><button class="btn btn-ghost" type="button" id="imp-again">${icon('upload')}Importar outro arquivo</button>
      <button class="btn btn-primary" type="button" id="imp-close">Ver produtos</button></div>`;
    result.querySelector('#imp-close').addEventListener('click', () => drawer.close());
    result.querySelector('#imp-again').addEventListener('click', () => {
      file = null;
      result.innerHTML = '';
      setDrop();
      drop.focus();
    });
    onDone?.();
  };
  const setDrop = () => {
    drop.classList.toggle('has-file', !!file);
    body.querySelector('#imp-drop-title').textContent = file
      ? file.name
      : 'Arraste o arquivo aqui ou clique para escolher';
    body.querySelector('#imp-drop-hint').textContent = file
      ? `${fmtSize(file.size)} · clique para trocar de arquivo`
      : 'Excel (.xlsx), CSV ou PDF (com as fotos) · até 300 peças; PDF até 25 MB';
  };
  const read = async () => {
    if (!file) return;
    const isPdf = /\.pdf$/i.test(file.name);
    if (file.size > (isPdf ? 25 : 5) * 1024 * 1024) {
      result.innerHTML = stateBox(
        'error',
        'Arquivo grande demais',
        `O limite é ${isPdf ? 25 : 5} MB. Divida em arquivos menores.`,
      );
      return;
    }
    drop.classList.add('is-busy');
    result.innerHTML = skeleton(5);
    const form = new globalThis.FormData();
    form.append('file', file);
    form.append('createCategories', newCat.checked ? 'true' : '');
    form.append('defaultCategory', defCat.value.trim());
    const res = await api('/api/v1/admin/products/import/preview', { method: 'POST', raw: form });
    drop.classList.remove('is-busy');
    if (!res.ok) {
      result.innerHTML = stateBox('error', 'Não deu para ler o arquivo', res.error);
      return;
    }
    draw(res.data);
  };
  const pick = (f) => {
    if (!f) return;
    file = f;
    setDrop();
    read();
  };
  body.querySelector('#imp-file').addEventListener('change', (ev) => pick(ev.target.files[0]));
  ['dragenter', 'dragover'].forEach((t) =>
    drop.addEventListener(t, (ev) => {
      ev.preventDefault();
      drop.classList.add('is-over');
    }),
  );
  ['dragleave', 'drop'].forEach((t) =>
    drop.addEventListener(t, () => drop.classList.remove('is-over')),
  );
  drop.addEventListener('drop', (ev) => {
    ev.preventDefault();
    pick(ev.dataTransfer?.files?.[0]);
  });
  // Mudar a opção de categorias refaz a prévia com o mesmo arquivo.
  newCat.addEventListener('change', () => file && read());
  defCat.addEventListener('change', () => file && read());
}

async function openProductForm(id, onSaved) {
  const editable = id ? can('products:update') : can('products:create');
  drawer.loading(id ? 'Produto' : 'Novo produto');
  const [refs, detail] = await Promise.all([
    loadCatalogRefs(),
    id ? api(`/api/v1/admin/products/${encodeURIComponent(id)}`) : Promise.resolve(null),
  ]);
  if (detail && !detail.ok) {
    drawer.open({ title: 'Produto', body: errorState(detail.error) });
    return;
  }
  const p = detail?.data?.product || {
    name: '',
    categoryId: '',
    section: 'COLECAO',
    description: '',
    pricePixCents: null,
    priceNormalCents: null,
    isActive: true,
    images: [],
    variants: [],
  };
  const state = {
    images: (p.images || []).map((i) => ({ ...i })),
    pendingFiles: [],
    imagesDirty: false,
  };
  const variantBySize = new Map((p.variants || []).map((v) => [v.size?.label, v]));
  const dis = editable ? '' : 'disabled';

  const sizes = refs.sizes.length ? refs.sizes : [];
  const sizeHtml = sizes.length
    ? `<div class="size-grid">${sizes
        .map((s) => {
          const v = variantBySize.get(s.label);
          const checked = v ? v.isActive : !id;
          return `<label class="size-pill"><input type="checkbox" name="size" value="${esc(s.label)}" ${checked ? 'checked' : ''} ${dis} /><span>${esc(s.label)}</span></label>`;
        })
        .join('')}</div>`
    : '<p class="muted small" style="margin:0">Nenhum tamanho cadastrado. Cadastre em “Categorias e tamanhos”.</p>';

  const stockRows = (p.variants || [])
    .map((v) => {
      const inv = v.inventory;
      const avail = inv ? inv.quantityOnHand - inv.quantityReserved : 0;
      return `<div class="box-row"><div><b>${esc(v.size?.label)}</b> ${v.isActive ? '' : '<span class="badge plain small">inativo</span>'}</div><div class="cell-sub tnum">${inv ? `${num(avail)} disponível · ${num(inv.quantityOnHand)} físico · ${num(inv.quantityReserved)} reservado` : 'Sem estoque registrado'}</div></div>`;
    })
    .join('');

  drawer.open({
    title: id ? p.name : 'Novo produto',
    subtitle: id
      ? `${p.isActive ? 'Ativo' : 'Inativo'} · /${p.slug || ''}`
      : 'O endereço (slug) é gerado automaticamente a partir do nome.',
    body: `<form id="product-form" class="form-grid" novalidate>
      <label class="field span-2"><span>Nome *</span><input class="input" name="name" required maxlength="255" value="${esc(p.name)}" ${dis} /></label>
      <label class="field"><span>Categoria *</span><select class="select" name="categoryId" required ${dis}><option value="">Selecione</option>${refs.categories
        .map(
          (c) =>
            `<option value="${esc(c.id)}" ${p.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}${c.isActive ? '' : ' (inativa)'}</option>`,
        )
        .join('')}</select></label>
      <label class="field"><span>Onde aparece na loja</span><select class="select" name="section" ${dis}>${sectionOptions(p.section)}</select></label>
      <label class="field"><span>Preço PIX *</span><span class="input-prefix"><b>R$</b><input class="input" name="pricePix" inputmode="decimal" placeholder="149,90" required value="${esc(centsToInput(p.pricePixCents))}" ${dis} /></span></label>
      <label class="field"><span>Preço normal <span class="hint">(referência, opcional)</span></span><span class="input-prefix"><b>R$</b><input class="input" name="priceNormal" inputmode="decimal" placeholder="159,90" value="${esc(centsToInput(p.priceNormalCents))}" ${dis} /></span></label>
      ${editable ? `<label class="field"><span>Custo de aquisição <span class="hint">(só no painel, para o lucro)</span></span><span class="input-prefix"><b>R$</b><input class="input" name="cost" inputmode="decimal" placeholder="60,00" value="${esc(centsToInput(p.costCents))}" /></span></label>` : ''}
      <fieldset class="field span-2 measures"><legend>Peça embalada, para o frete <span class="hint">(sem esses dados o frete é cotado à mão)</span></legend>
        <div class="measures-grid">
          <label class="field"><span>Peso (g)</span><input class="input" name="weightGrams" inputmode="numeric" placeholder="350" value="${esc(p.weightGrams ?? '')}" ${dis} /></label>
          <label class="field"><span>Comprimento (cm)</span><input class="input" name="lengthCm" inputmode="numeric" placeholder="30" value="${esc(p.lengthCm ?? '')}" ${dis} /></label>
          <label class="field"><span>Largura (cm)</span><input class="input" name="widthCm" inputmode="numeric" placeholder="25" value="${esc(p.widthCm ?? '')}" ${dis} /></label>
          <label class="field"><span>Altura (cm)</span><input class="input" name="heightCm" inputmode="numeric" placeholder="4" value="${esc(p.heightCm ?? '')}" ${dis} /></label>
        </div>
      </fieldset>
      <label class="field span-2"><span>Descrição</span><textarea class="textarea" name="description" rows="4" ${dis}>${esc(p.description || '')}</textarea></label>
      <div class="field span-2"><span>Tamanhos disponíveis</span>${sizeHtml}<span class="hint">Desmarcar um tamanho o desativa; o estoque e o histórico continuam guardados.</span></div>
      ${!id ? `<label class="check span-2"><input type="checkbox" name="isActive" checked ${dis} /> Publicar na loja ao salvar</label>` : ''}
      <div class="field span-2"><span>Imagens <span class="hint">(até 8 · JPEG, PNG ou WEBP · máx. 5 MB cada)</span></span>
        <div class="gallery" id="pf-gallery"></div>
        ${
          editable
            ? `<label class="dropzone" id="pf-drop">${icon('upload')}<span><b>Enviar imagens</b> ou arraste aqui</span><input type="file" id="pf-files" accept="image/jpeg,image/png,image/webp" multiple hidden /></label>
        <div style="display:flex;gap:8px"><input class="input" id="pf-url" type="url" placeholder="Ou cole a URL de uma imagem (https://…)" /><button class="btn btn-ghost" type="button" id="pf-add-url">Adicionar</button></div>`
            : ''
        }
      </div>
      ${id && stockRows ? `<div class="field span-2"><span>Estoque por tamanho</span><div class="box">${stockRows}</div>${can('inventory:read') ? '<a class="small" href="#/inventory">Movimentar em Estoque</a>' : ''}</div>` : ''}
    </form>`,
    foot: editable
      ? `<button class="btn btn-ghost" type="button" data-close-drawer>Cancelar</button><button class="btn btn-primary" type="submit" form="product-form" id="pf-save">${id ? 'Salvar alterações' : 'Cadastrar produto'}</button>`
      : '',
  });

  const gallery = $('#pf-gallery');
  const drawGallery = () => {
    const saved = state.images.map((img, i) => ({ kind: 'saved', img, i }));
    const pending = state.pendingFiles.map((f, i) => ({ kind: 'pending', f, i }));
    if (!saved.length && !pending.length) {
      gallery.innerHTML = `<div class="muted small" style="grid-column:1/-1">Nenhuma imagem ainda.</div>`;
      return;
    }
    gallery.innerHTML =
      saved
        .map(({ img, i }) => {
          const primary = img.isPrimary || (i === 0 && !state.images.some((x) => x.isPrimary));
          return `<div class="gallery-item"><img src="${esc(img.url)}" alt="${esc(img.altText || p.name)}" loading="lazy" />${primary ? '<span class="badge gold tag plain">Principal</span>' : ''}${
            editable
              ? `<div class="tools">${primary ? '' : `<button class="btn btn-ghost" type="button" data-primary="${i}">Principal</button>`}<button class="btn btn-danger" type="button" data-remove="${i}">Remover</button></div>`
              : ''
          }</div>`;
        })
        .join('') +
      pending
        .map(
          ({ f, i }) =>
            `<div class="gallery-item"><img src="${esc(URL.createObjectURL(f))}" alt="" /><span class="badge info tag plain">Ao salvar</span><div class="tools"><button class="btn btn-danger" type="button" data-unqueue="${i}">Remover</button></div></div>`,
        )
        .join('');
    $$('[data-primary]', gallery).forEach((b) =>
      b.addEventListener('click', () => {
        state.images.forEach((img, i) => (img.isPrimary = i === Number(b.dataset.primary)));
        const [chosen] = state.images.splice(Number(b.dataset.primary), 1);
        state.images.unshift(chosen);
        state.imagesDirty = true;
        drawGallery();
      }),
    );
    $$('[data-remove]', gallery).forEach((b) =>
      b.addEventListener('click', async () => {
        const img = state.images[Number(b.dataset.remove)];
        if (img.id && id) {
          const yes = await confirmDialog({
            title: 'Remover imagem?',
            text: 'A imagem será removida do produto imediatamente.',
            okLabel: 'Remover',
            danger: true,
          });
          if (!yes) return;
          setBusy(b, true);
          const res = await api(
            `/api/v1/admin/products/${encodeURIComponent(id)}/images/${encodeURIComponent(img.id)}`,
            { method: 'DELETE' },
          );
          setBusy(b, false);
          if (!res.ok) {
            toast(res.error, 'err');
            return;
          }
          toast('Imagem removida.');
          onSaved?.();
        } else {
          state.imagesDirty = true;
        }
        state.images.splice(Number(b.dataset.remove), 1);
        drawGallery();
      }),
    );
    $$('[data-unqueue]', gallery).forEach((b) =>
      b.addEventListener('click', () => {
        state.pendingFiles.splice(Number(b.dataset.unqueue), 1);
        drawGallery();
      }),
    );
  };
  drawGallery();

  const queueFiles = (files) => {
    for (const f of files) {
      if (!IMAGE_TYPES.includes(f.type)) {
        toast(`${f.name}: formato não suportado. Use JPEG, PNG ou WEBP.`, 'warn');
        continue;
      }
      if (f.size > MAX_IMAGE_BYTES) {
        toast(`${f.name}: acima de 5 MB.`, 'warn');
        continue;
      }
      if (state.images.length + state.pendingFiles.length >= 8) {
        toast('Limite de 8 imagens por produto.', 'warn');
        break;
      }
      state.pendingFiles.push(f);
    }
    drawGallery();
  };
  const drop = $('#pf-drop');
  if (drop) {
    $('#pf-files').addEventListener('change', (e) => {
      queueFiles(Array.from(e.target.files || []));
      e.target.value = '';
    });
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('is-over');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('is-over');
      queueFiles(Array.from(e.dataTransfer?.files || []));
    });
    $('#pf-add-url').addEventListener('click', () => {
      const input = $('#pf-url');
      const url = input.value.trim();
      if (!/^(https:\/\/|\/)/i.test(url)) {
        toast('Informe uma URL começando com https:// ou um caminho /assets/….', 'warn');
        return;
      }
      if (state.images.length + state.pendingFiles.length >= 8) {
        toast('Limite de 8 imagens por produto.', 'warn');
        return;
      }
      state.images.push({ url, altText: '', isPrimary: state.images.length === 0 });
      state.imagesDirty = true;
      input.value = '';
      drawGallery();
    });
  }

  const form = $('#product-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editable) return;
    const name = form.name.value.trim();
    const pricePixCents = parseMoney(form.pricePix.value);
    const normalRaw = form.priceNormal.value.trim();
    const priceNormalCents = normalRaw ? parseMoney(normalRaw) : null;
    if (!name) return fieldError(form.name, 'Informe o nome do produto.');
    if (!form.categoryId.value) return fieldError(form.categoryId, 'Selecione a categoria.');
    if (pricePixCents === null)
      return fieldError(form.pricePix, 'Preço PIX inválido. Exemplo: 149,90.');
    if (normalRaw && priceNormalCents === null)
      return fieldError(form.priceNormal, 'Preço normal inválido.');
    const costRaw = form.cost.value.trim();
    const costCents = costRaw ? parseMoney(costRaw) : null;
    if (costRaw && costCents === null)
      return fieldError(form.cost, 'Custo inválido. Exemplo: 60,00.');
    const measures = {};
    for (const [name, max, label] of [
      ['weightGrams', 30000, 'Peso'],
      ['lengthCm', 200, 'Comprimento'],
      ['widthCm', 200, 'Largura'],
      ['heightCm', 200, 'Altura'],
    ]) {
      const raw = form[name].value.trim();
      if (!raw) {
        measures[name] = null;
        continue;
      }
      const value = Number(raw);
      if (!Number.isInteger(value) || value < 1 || value > max)
        return fieldError(form[name], `${label} inválido: use um número inteiro de 1 a ${max}.`);
      measures[name] = value;
    }
    const checked = $$('input[name="size"]', form)
      .filter((c) => c.checked)
      .map((c) => c.value);
    const variants = [
      ...checked.map((label) => ({ sizeLabel: label, isActive: true })),
      // tamanhos desmarcados que já existem continuam cadastrados, mas inativos
      ...(p.variants || [])
        .filter((v) => !checked.includes(v.size?.label))
        .map((v) => ({ sizeLabel: v.size?.label, isActive: false })),
    ];
    const body = {
      name,
      categoryId: form.categoryId.value,
      section: form.section.value,
      description: form.description.value.trim() || null,
      pricePixCents,
      priceNormalCents,
      costCents,
      ...measures,
    };
    if (variants.length) body.variants = variants;
    if (!id) body.isActive = form.isActive.checked;
    if (!id || state.imagesDirty) {
      body.images = state.images.map((img, i) => ({
        url: img.url,
        localPath: img.localPath || null,
        altText: img.altText || null,
        position: i,
        isPrimary: i === 0,
      }));
    }
    const btn = $('#pf-save');
    setBusy(btn, true);
    const res = id
      ? await api(`/api/v1/admin/products/${encodeURIComponent(id)}`, { method: 'PATCH', body })
      : await api('/api/v1/admin/products', { method: 'POST', body });
    if (!res.ok) {
      setBusy(btn, false);
      toast(res.error, 'err');
      return;
    }
    const savedId = res.data?.id || id;
    let failed = 0;
    for (const file of state.pendingFiles) {
      const up = await api(`/api/v1/admin/products/${encodeURIComponent(savedId)}/images/upload`, {
        method: 'POST',
        raw: file,
        headers: { 'Content-Type': file.type },
      });
      if (!up.ok) {
        failed += 1;
        toast(`${file.name}: ${up.error}`, 'err');
      }
    }
    setBusy(btn, false);
    toast(
      failed
        ? `Produto salvo, mas ${failed} imagem(ns) não foram enviadas.`
        : id
          ? 'Produto atualizado.'
          : 'Produto cadastrado.',
      failed ? 'warn' : 'ok',
    );
    onSaved?.();
    openProductForm(savedId, onSaved);
  });
}

function fieldError(input, message) {
  toast(message, 'warn');
  input.focus();
  input.setAttribute('aria-invalid', 'true');
  input.addEventListener('input', () => input.removeAttribute('aria-invalid'), { once: true });
}

// ---------------------------------------------------------------------------
// Estoque
// ---------------------------------------------------------------------------
const invFilters = { q: '', low: false, page: 1, tab: 'balance', movesPage: 1 };

async function renderInventory(root, alive) {
  root.innerHTML = `<section class="panel">
    <div class="tabs" role="tablist">
      <button type="button" role="tab" data-tab="balance" aria-selected="${invFilters.tab === 'balance'}">Saldo por tamanho</button>
      <button type="button" role="tab" data-tab="moves" aria-selected="${invFilters.tab === 'moves'}">Movimentações</button>
      ${can('finance:regularize') ? `<button type="button" role="tab" data-tab="finance" aria-selected="${invFilters.tab === 'finance'}">Baixas no financeiro</button>` : ''}
    </div>
    <div id="inv-tab"></div>
  </section>`;
  $$('[data-tab]', root).forEach((b) =>
    b.addEventListener('click', () => {
      invFilters.tab = b.dataset.tab;
      renderInventory(root, alive);
    }),
  );
  const tab = $('#inv-tab');
  if (invFilters.tab === 'moves') {
    await renderMovements(tab, alive);
    return;
  }
  if (invFilters.tab === 'finance' && can('finance:regularize')) {
    await renderSalesAudit(tab, alive);
    return;
  }
  tab.innerHTML = `<div class="toolbar">
      <label class="search"><span class="sr-only">Buscar no estoque</span>${icon('search')}<input class="input" id="i-q" type="search" placeholder="Produto ou tamanho" value="${esc(invFilters.q)}" /></label>
      <label class="check"><input type="checkbox" id="i-low" ${invFilters.low ? 'checked' : ''} /> Somente estoque baixo</label>
      <span class="spacer"></span>
      <button class="btn btn-ghost" type="button" id="i-refresh">${icon('refresh')}Atualizar</button>
    </div>
    <div id="i-list">${skeleton(6)}</div>
    <div class="panel-foot" id="i-pager" hidden></div>`;
  const load = async () => {
    const list = $('#i-list');
    list.innerHTML = skeleton(6);
    const params = new URLSearchParams({ page: invFilters.page, pageSize: 25 });
    if (invFilters.q) params.set('q', invFilters.q);
    if (invFilters.low) params.set('lowStock', 'true');
    const r = await api(`/api/v1/admin/inventory?${params}`);
    if (!alive() || !list.isConnected) return; // trocou de aba antes de carregar
    const pager = $('#i-pager');
    if (!r.ok) {
      list.innerHTML = errorState(r.error);
      pager.hidden = true;
      return;
    }
    const { items, pagination } = r.data;
    if (!items.length) {
      list.innerHTML = stateBox(
        'empty',
        invFilters.low ? 'Nenhum tamanho com estoque baixo' : 'Nenhum item de estoque encontrado',
      );
      pager.hidden = true;
      return;
    }
    const canWrite = can('inventory:write');
    list.innerHTML = table(
      [
        {
          label: 'Produto',
          primary: true,
          render: (i) =>
            `<div class="cell-main">${esc(i.productName)}</div><div class="cell-sub">${esc(sizeText(i.sizeLabel))}</div>`,
        },
        { label: 'Disponível', cls: 'num', render: (i) => `<b>${num(i.quantityAvailable)}</b>` },
        { label: 'Físico', cls: 'num', render: (i) => num(i.quantityOnHand) },
        { label: 'Reservado', cls: 'num', render: (i) => num(i.quantityReserved) },
        { label: 'Mínimo', cls: 'num', render: (i) => num(i.minStock) },
        {
          label: 'Situação',
          render: (i) =>
            i.quantityAvailable <= 0
              ? '<span class="badge danger">Esgotado</span>'
              : i.lowStock
                ? '<span class="badge warn">Baixo</span>'
                : '<span class="badge ok">OK</span>',
        },
        ...(canWrite
          ? [
              {
                label: 'Ações',
                cls: 'actions',
                render: (i) =>
                  `<button class="btn btn-primary btn-sm" type="button" data-sale="${esc(i.variantId)}" ${i.quantityAvailable > 0 ? '' : 'disabled title="Sem estoque disponível"'}>Venda WhatsApp</button> <button class="btn btn-ghost btn-sm" type="button" data-move="${esc(i.variantId)}">Movimentar</button>`,
              },
            ]
          : []),
      ],
      items,
      { rowAttrs: (i) => (i.lowStock ? 'class="row-low"' : '') },
    );
    $$('[data-move]', list).forEach((b) =>
      b.addEventListener('click', () =>
        openMovementForm(
          items.find((x) => x.variantId === b.dataset.move),
          load,
        ),
      ),
    );
    $$('[data-sale]', list).forEach((b) =>
      b.addEventListener('click', () =>
        openMovementForm(
          items.find((x) => x.variantId === b.dataset.sale),
          load,
          'WHATSAPP_SALE',
        ),
      ),
    );
    pager.innerHTML = pagerHtml(pagination);
    pager.hidden = false;
    bindPager(pager, (pg) => {
      invFilters.page = pg;
      load();
    });
  };
  $('#i-q').addEventListener(
    'input',
    debounce((e) => {
      invFilters.q = e.target.value.trim();
      invFilters.page = 1;
      load();
    }),
  );
  $('#i-low').addEventListener('change', (e) => {
    invFilters.low = e.target.checked;
    invFilters.page = 1;
    load();
  });
  $('#i-refresh').addEventListener('click', load);
  await load();
}

async function renderMovements(tab, alive) {
  tab.innerHTML = `<div id="m-list">${skeleton(6)}</div><div class="panel-foot" id="m-pager" hidden></div>`;
  const r = await api(`/api/v1/admin/inventory/movements?page=${invFilters.movesPage}&pageSize=25`);
  if (!alive()) return;
  const list = $('#m-list');
  const pager = $('#m-pager');
  if (!r.ok) {
    list.innerHTML = errorState(r.error);
    return;
  }
  if (!r.data.items.length) {
    list.innerHTML = stateBox('empty', 'Nenhuma movimentação registrada');
    return;
  }
  list.innerHTML = table(
    [
      {
        label: 'Data',
        primary: true,
        render: (m) =>
          `<div class="cell-main">${esc(fmtDate(m.createdAt))}</div><div class="cell-sub">${esc(relTime(m.createdAt))}</div>`,
      },
      {
        label: 'Produto',
        render: (m) =>
          `${esc(m.variant?.product?.name || '—')}<div class="cell-sub">${esc(sizeText(m.variant?.sizeLabel))}</div>`,
      },
      {
        label: 'Tipo',
        render: (m) => {
          const [l, d] = MOVE_TYPE[m.type] || [m.type, ''];
          return `<span class="badge ${d === 'in' ? 'ok' : 'danger'}">${esc(l)}</span>`;
        },
      },
      { label: 'Qtd.', cls: 'num', render: (m) => num(m.quantity) },
      { label: 'Responsável', render: (m) => esc(m.createdByAdmin?.name || 'Sistema') },
      { label: 'Motivo', render: (m) => esc(m.reason || '—') },
    ],
    r.data.items,
  );
  pager.innerHTML = pagerHtml(r.data.pagination);
  pager.hidden = false;
  bindPager(pager, (pg) => {
    invFilters.movesPage = pg;
    renderMovements(tab, alive);
  });
}

const SALE_STATUS = {
  DISMISSED: ['Não é venda', 'plain'],
  RECORDED: ['No financeiro', 'ok'],
  PENDING: ['Falta lançar', 'warn'],
  REVIEW: ['Conferir', 'danger'],
};

async function renderSalesAudit(tab, alive, loaded = null) {
  if (!loaded) tab.innerHTML = skeleton(6);
  const r = loaded || (await api('/api/v1/admin/inventory/sales-audit'));
  if (!alive() || !tab.isConnected) return;
  if (!r.ok) {
    tab.innerHTML = errorState(r.error);
    return;
  }
  const a = r.data.audit;
  const t = a.totals;
  if (!a.profileFound) {
    tab.innerHTML = stateBox(
      'empty',
      'Perfil MYLLER não encontrado',
      `Nenhum acesso do painel tem o nome “${a.profileName}”. Só as baixas desse perfil entram no financeiro.`,
    );
    return;
  }
  const row = (label, value, note = '') =>
    `<div><dt>${esc(label)}</dt><dd class="tnum">${esc(value)}${note ? `<div class="cell-sub">${esc(note)}</div>` : ''}</dd></div>`;
  const others = a.ignored.byAdmin.map((o) => `${o.name}: ${num(o.pieces)} ${o.pieces === 1 ? 'peça' : 'peças'}`).join(' · ');
  const open = a.items.filter((i) => i.status === 'PENDING' || i.status === 'REVIEW');
  tab.innerHTML = `<div class="panel-body">
      <dl class="dl">
        ${row('Peças baixadas pelo perfil MYLLER', num(t.pieces), `${num(t.movements)} baixas`)}
        ${row('Já no financeiro', num(t.recordedPieces))}
        ${row('Falta lançar', num(t.pendingPieces), money(t.pendingRevenueCents))}
        ${row('Para conferir', num(t.reviewPieces))}
        ${row('Marcadas “não é venda”', num(t.dismissedPieces), t.dismissedPieces ? 'Fora do financeiro' : '')}
        ${row('Valor recebido', money(t.revenueCents))}
        ${row('Custo das peças', money(t.costCents), t.piecesWithoutCost ? `${num(t.piecesWithoutCost)} sem custo cadastrado` : '')}
        ${row('Lucro', money(t.profitCents), t.piecesWithoutCost ? 'Só das peças com custo' : '')}
        ${row('Baixas de outros perfis (fora)', num(a.ignored.movements), others)}
      </dl>
      <p class="hint">Pedidos do site (${num(a.ignored.siteMovements)} saídas) já contam pelo pagamento. Ajustes de inventário (${num(a.ignored.storeAdjustments)}) não são venda e ficam fora.</p>
    </div>
    ${open.length ? `<div class="toolbar"><span id="sa-sum" class="muted small"></span><span class="spacer"></span><button class="btn btn-primary" type="button" id="sa-apply">Lançar no financeiro</button></div>` : ''}
    <div id="sa-list"></div>`;
  $('#sa-list').innerHTML = a.items.length
    ? table(
        [
          {
            label: 'Peça',
            primary: true,
            render: (i) =>
              `<label class="check">${i.status === 'RECORDED' || i.status === 'DISMISSED' ? '' : `<input type="checkbox" data-sale="${esc(i.movementId)}" ${i.status === 'PENDING' ? 'checked' : ''} />`}<span><span class="cell-main">${esc(i.productName)}</span><span class="cell-sub">${esc(sizeText(i.sizeLabel))}${i.reason ? ` · ${esc(i.reason)}` : ''}</span></span></label>`,
          },
          { label: 'Data da baixa', render: (i) => esc(fmtDate(i.soldAt)) },
          { label: 'Qtd.', cls: 'num', render: (i) => num(i.quantity) },
          { label: 'Valor', cls: 'num', render: (i) => esc(money(i.revenueCents)) },
          {
            label: 'Custo',
            cls: 'num',
            render: (i) => (i.costCents === null ? 'Sem custo' : esc(money(i.costCents))),
          },
          {
            label: 'Lucro',
            cls: 'num',
            render: (i) => (i.profitCents === null ? '—' : esc(money(i.profitCents))),
          },
          {
            label: 'Situação',
            render: (i) =>
              `${badge(SALE_STATUS, i.status)}${i.note ? `<div class="cell-sub">${esc(i.note)}</div>` : ''}`,
          },
          {
            label: '',
            render: (i) =>
              `<button class="btn btn-ghost btn-sm" type="button" data-dismiss="${esc(i.movementId)}" aria-label="${i.status === 'DISMISSED' ? 'Voltar a contar como venda' : 'Marcar como não é venda'}: ${esc(i.productName)}">${i.status === 'DISMISSED' ? 'Voltar a contar' : 'Não é venda'}</button>`,
          },
        ],
        a.items,
      )
    : stateBox('empty', 'Nenhuma baixa do perfil MYLLER');
  $$('[data-dismiss]', tab).forEach((button) => {
    button.addEventListener('click', async () => {
      const item = a.items.find((i) => i.movementId === button.dataset.dismiss);
      const restoring = item.status === 'DISMISSED';
      const ok =
        restoring ||
        (await confirmDialog({
          title: 'Marcar como “não é venda”?',
          text: `${item.productName}, ${money(item.revenueCents)}: ${item.status === 'RECORDED' ? 'sai do faturamento e do lucro' : 'não entra no faturamento'}. A baixa continua no histórico e o estoque não muda.`,
          okLabel: 'Não é venda',
        }));
      if (!ok) return;
      setBusy(button, true);
      const res = await api('/api/v1/admin/inventory/sales-audit', {
        method: 'POST',
        body: { action: restoring ? 'restore' : 'dismiss', movementIds: [item.movementId] },
      });
      setBusy(button, false);
      if (!res.ok) {
        toast(res.error, 'err');
        return;
      }
      toast(restoring ? 'A baixa voltou para “Falta lançar”.' : 'Marcada como “não é venda”.');
      if (alive()) renderSalesAudit(tab, alive, res);
    });
  });
  if (!open.length) return;

  const chosen = () => {
    const ids = new Set($$('[data-sale]:checked', tab).map((c) => c.dataset.sale));
    return open.filter((i) => ids.has(i.movementId));
  };
  const sum = (list, key) => list.reduce((acc, i) => acc + (i[key] || 0), 0);
  const apply = $('#sa-apply');
  const sync = () => {
    const list = chosen();
    $('#sa-sum').textContent =
      `${num(sum(list, 'quantity'))} peças selecionadas · ${money(sum(list, 'revenueCents'))}`;
    apply.disabled = !list.length;
  };
  $('#sa-list').addEventListener('change', sync);
  sync();
  apply.addEventListener('click', async () => {
    const list = chosen();
    const ok = await confirmDialog({
      title: 'Lançar no financeiro?',
      text: `${num(sum(list, 'quantity'))} peças, ${money(sum(list, 'revenueCents'))} recebidos, cada uma na data original da baixa e pelo preço Pix cadastrado hoje. Estoque, pedidos e histórico não mudam.`,
      okLabel: 'Lançar',
    });
    if (!ok) return;
    setBusy(apply, true);
    const res = await api('/api/v1/admin/inventory/sales-audit', {
      method: 'POST',
      body: { movementIds: list.map((i) => i.movementId) },
    });
    setBusy(apply, false);
    if (!res.ok) {
      toast(res.error, 'err');
      return;
    }
    toast(
      `${num(res.data.result.createdPieces)} peças lançadas: ${money(res.data.result.revenueCents)}.`,
    );
    if (alive()) renderSalesAudit(tab, alive, res);
  });
}

const WHATSAPP_SALE_REASON = 'Venda pelo WhatsApp';
const SALE_FINANCE_HINT =
  'Baixa feita pelo perfil MYLLER entra no financeiro pelo preço Pix e conta como 1 pedido pago.';
const OUTGOING_TYPES = new Set(['WHATSAPP_SALE', 'OUT', 'ADJUSTMENT_OUT']);

function newIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return `mv-${globalThis.crypto.randomUUID()}`;
  return `mv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function openMovementForm(item, onSaved, initialType = 'IN') {
  // Uma chave por abertura do formulário: reenviar (clique duplo, nova tentativa) não baixa duas vezes.
  const idempotencyKey = newIdempotencyKey();
  const sale = initialType === 'WHATSAPP_SALE';
  drawer.open({
    title: sale ? 'Venda pelo WhatsApp' : 'Movimentar estoque',
    subtitle: `${item.productName} · ${sizeText(item.sizeLabel)}`,
    body: `<dl class="dl"><div><dt>Disponível</dt><dd class="tnum">${num(item.quantityAvailable)}</dd></div><div><dt>Físico / reservado</dt><dd class="tnum">${num(item.quantityOnHand)} / ${num(item.quantityReserved)}</dd></div></dl>
      <form id="move-form" class="form-grid" novalidate>
        <label class="field"><span>Tipo</span><select class="select" name="type">
          <option value="WHATSAPP_SALE">Venda pelo WhatsApp (baixa)</option>
          <option value="IN">Entrada (recebimento)</option><option value="OUT">Venda por outro canal (baixa)</option>
          <option value="ADJUSTMENT_IN">Ajuste de inventário (+)</option><option value="ADJUSTMENT_OUT">Ajuste de inventário (−)</option>
        </select></label>
        <label class="field"><span>Quantidade</span><input class="input" name="quantity" type="number" min="1" step="1" value="1" required /></label>
        <label class="field span-2"><span><span id="mv-reason-label">Motivo</span> <span class="hint" id="mv-reason-hint">(opcional)</span></span><input class="input" name="reason" maxlength="200" /></label>
        <label class="field"><span>Estoque mínimo <span class="hint">(alerta)</span></span><input class="input" name="minStock" type="number" min="0" step="1" value="${esc(item.minStock)}" /></label>
        <p class="hint span-2" id="mv-help"></p>
      </form>`,
    foot: `<button class="btn btn-ghost" type="button" data-close-drawer>Cancelar</button><button class="btn btn-primary" type="submit" form="move-form" id="mv-save">Registrar movimentação</button>`,
  });
  const form = $('#move-form');
  form.type.value = initialType;
  const syncType = () => {
    const type = form.type.value;
    const isSale = type === 'WHATSAPP_SALE';
    $('#mv-reason-label').textContent = isSale ? 'Observação' : 'Motivo';
    $('#mv-reason-hint').textContent = type.startsWith('ADJUSTMENT')
      ? '(obrigatório para ajustes)'
      : '(opcional)';
    form.reason.placeholder = isSale
      ? 'Ex.: nome da cliente ou combinado da conversa'
      : 'Ex.: reposição do fornecedor, contagem física';
    if (OUTGOING_TYPES.has(type)) form.quantity.max = String(item.quantityAvailable);
    else form.quantity.removeAttribute('max');
    $('#mv-help').textContent = isSale
      ? `Registra a saída da peça vendida fora do site. Fica no histórico como “${WHATSAPP_SALE_REASON}”. ${SALE_FINANCE_HINT}`
      : type === 'OUT'
        ? SALE_FINANCE_HINT
        : type === 'ADJUSTMENT_OUT'
          ? 'Para perda, defeito ou contagem. Não entra no financeiro.'
          : '';
    $('#mv-save').textContent = isSale ? 'Dar baixa da venda' : 'Registrar movimentação';
  };
  form.type.addEventListener('change', syncType);
  syncType();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = form.type.value;
    const isSale = type === 'WHATSAPP_SALE';
    const quantity = Number(form.quantity.value);
    const note = form.reason.value.trim();
    const minStock = form.minStock.value === '' ? undefined : Number(form.minStock.value);
    if (!Number.isInteger(quantity) || quantity <= 0)
      return fieldError(form.quantity, 'Informe uma quantidade inteira maior que zero.');
    if (OUTGOING_TYPES.has(type) && quantity > item.quantityAvailable)
      return fieldError(
        form.quantity,
        `Só há ${num(item.quantityAvailable)} disponível neste tamanho.`,
      );
    if (type.startsWith('ADJUSTMENT') && !note)
      return fieldError(form.reason, 'Informe o motivo do ajuste.');
    if (minStock !== undefined && (!Number.isInteger(minStock) || minStock < 0))
      return fieldError(form.minStock, 'Estoque mínimo inválido.');
    const reason = isSale
      ? note
        ? `${WHATSAPP_SALE_REASON}: ${note}`
        : WHATSAPP_SALE_REASON
      : note;
    const btn = $('#mv-save');
    setBusy(btn, true);
    const res = await api('/api/v1/admin/inventory/movements', {
      method: 'POST',
      body: {
        variantId: item.variantId,
        type: isSale ? 'OUT' : type,
        quantity,
        reason: reason || undefined,
        minStock,
        idempotencyKey,
      },
    });
    setBusy(btn, false);
    if (!res.ok) {
      toast(res.error, 'err');
      return;
    }
    toast(
      isSale
        ? `Venda registrada${res.data.sale ? ` e ${money(res.data.sale.revenueCents)} no financeiro` : ''}. Restam ${num(res.data.inventory.quantityAvailable)} disponíveis.`
        : `Estoque atualizado: ${num(res.data.inventory.quantityAvailable)} disponível.`,
    );
    drawer.close();
    onSaved?.();
  });
}

// ---------------------------------------------------------------------------
// Clientes
// ---------------------------------------------------------------------------
const customerFilters = { q: '', page: 1 };

async function renderCustomers(root, alive) {
  root.innerHTML = `<section class="panel">
    <div class="toolbar">
      <label class="search"><span class="sr-only">Buscar clientes</span>${icon('search')}<input class="input" id="c-q" type="search" placeholder="Nome, e-mail ou telefone" value="${esc(customerFilters.q)}" /></label>
      <span class="spacer"></span>
      <button class="btn btn-ghost" type="button" id="c-refresh">${icon('refresh')}Atualizar</button>
    </div>
    <div id="c-list">${skeleton(6)}</div>
    <div class="panel-foot" id="c-pager" hidden></div>
  </section>`;
  const load = async () => {
    const list = $('#c-list');
    list.innerHTML = skeleton(6);
    const params = new URLSearchParams({ page: customerFilters.page, pageSize: 20 });
    if (customerFilters.q) params.set('q', customerFilters.q);
    const r = await api(`/api/v1/admin/customers?${params}`);
    if (!alive()) return;
    const pager = $('#c-pager');
    if (!r.ok) {
      list.innerHTML = errorState(r.error);
      pager.hidden = true;
      return;
    }
    const { items, pagination } = r.data;
    if (!items.length) {
      list.innerHTML = stateBox(
        'empty',
        customerFilters.q ? 'Nenhum cliente encontrado' : 'Nenhum cliente cadastrado',
      );
      pager.hidden = true;
      return;
    }
    list.innerHTML = table(
      [
        {
          label: 'Cliente',
          primary: true,
          render: (c) =>
            `<div class="cell-product" style="min-width:0"><span class="avatar" aria-hidden="true">${esc(initials(c.fullName))}</span><div><div class="cell-main">${esc(c.fullName)}</div><div class="cell-sub">${esc(c.email || 'Sem e-mail')}</div></div></div>`,
        },
        { label: 'Pedidos', cls: 'num', render: (c) => num(c.ordersCount) },
        { label: 'Cadastro', render: (c) => esc(fmtDate(c.createdAt, false)) },
        {
          label: 'Situação',
          render: (c) =>
            c.isActive
              ? '<span class="badge ok">Ativo</span>'
              : '<span class="badge">Inativo</span>',
        },
      ],
      items,
      { rowAttrs: (c) => `class="is-clickable" tabindex="0" data-id="${esc(c.id)}"` },
    );
    onRowOpen(list, 'tr[data-id]', openCustomer);
    pager.innerHTML = pagerHtml(pagination);
    pager.hidden = false;
    bindPager(pager, (pg) => {
      customerFilters.page = pg;
      load();
    });
  };
  $('#c-q').addEventListener(
    'input',
    debounce((e) => {
      customerFilters.q = e.target.value.trim();
      customerFilters.page = 1;
      load();
    }),
  );
  $('#c-refresh').addEventListener('click', load);
  await load();
}

async function openCustomer(id) {
  drawer.loading('Cliente');
  const r = await api(`/api/v1/admin/customers/${encodeURIComponent(id)}`);
  if (!r.ok) {
    drawer.open({ title: 'Cliente', body: errorState(r.error) });
    return;
  }
  const c = r.data.customer;
  const paid = (c.orders || []).filter((o) => o.paymentStatus === 'PAID');
  const paidTotal = paid.reduce((acc, o) => acc + (o.totalCents || 0), 0);
  const addresses = (c.addresses || [])
    .map(
      (a) =>
        `<div class="box-row"><div><div class="cell-main">${esc(a.label || a.recipientName || 'Endereço')} ${a.isDefault ? '<span class="badge gold plain">Padrão</span>' : ''}</div><div class="cell-sub">${esc([[a.street, a.number].filter(Boolean).join(', '), a.district, [a.city, a.state].filter(Boolean).join(' / '), a.cep ? `CEP ${a.cep}` : ''].filter(Boolean).join(' · '))}</div></div></div>`,
    )
    .join('');
  const orders = (c.orders || [])
    .map(
      (o) =>
        `<div class="box-row is-clickable" data-order="${esc(o.id)}" tabindex="0" role="button" style="cursor:pointer"><div><div class="cell-main mono">${esc(o.code)}</div><div class="cell-sub">${esc(fmtDate(o.createdAt))}</div></div><div style="text-align:right">${badge(ORDER_STATUS, o.status)}<div class="cell-sub tnum">${esc(money(o.totalCents))}</div></div></div>`,
    )
    .join('');
  drawer.open({
    title: c.fullName,
    subtitle: `Cliente desde ${fmtDate(c.createdAt, false)}`,
    body: `
      <section><h3 class="section-title">Contato</h3><dl class="dl">
        <div><dt>E-mail</dt><dd>${esc(c.email || '—')}</dd></div>
        <div><dt>Telefone</dt><dd>${esc(c.phone || '—')}</dd></div>
        <div><dt>Situação</dt><dd>${c.isActive ? '<span class="badge ok">Ativo</span>' : '<span class="badge">Inativo</span>'}</dd></div>
        <div><dt>Compras pagas</dt><dd class="tnum">${num(paid.length)} · ${esc(money(paidTotal))}</dd></div>
      </dl><p class="muted small" style="margin:10px 0 0">Total de compras pagas calculado sobre os 20 pedidos mais recentes.</p></section>
      <section><h3 class="section-title">Endereços (${num(c._count?.addresses ?? 0)})</h3><div class="box">${addresses || '<div class="box-row muted">Nenhum endereço salvo.</div>'}</div></section>
      <section><h3 class="section-title">Pedidos (${num(c._count?.orders ?? 0)})</h3><div class="box">${orders || '<div class="box-row muted">Nenhum pedido.</div>'}</div></section>`,
  });
  if (can('orders:read')) {
    $$('[data-order]', $('#drawer-body')).forEach((row) => {
      const go = () => openOrder(row.dataset.order);
      row.addEventListener('click', go);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') go();
      });
    });
  }
}

// ---------------------------------------------------------------------------
// Categorias e tamanhos
// ---------------------------------------------------------------------------
async function renderCategories(root, alive) {
  const refs = await loadCatalogRefs(true);
  if (!alive()) return;
  if (refs.error) {
    root.innerHTML = `<div class="panel">${errorState(refs.error)}</div>`;
    return;
  }
  const canWrite = can('categories:write');
  root.innerHTML = `<div class="grid-2">
    <section class="panel">
      <div class="panel-head"><div><h2>Categorias</h2><p>${num(refs.categories.length)} cadastrada(s)</p></div></div>
      ${
        refs.categories.length
          ? table(
              [
                {
                  label: 'Categoria',
                  primary: true,
                  render: (c) =>
                    `<div class="cell-main">${esc(c.name)}</div><div class="cell-sub mono">/${esc(c.slug)}</div>`,
                },
                { label: 'Produtos', cls: 'num', render: (c) => num(c._count?.products) },
                {
                  label: 'Situação',
                  render: (c) =>
                    c.isActive
                      ? '<span class="badge ok">Ativa</span>'
                      : '<span class="badge">Inativa</span>',
                },
                ...(canWrite
                  ? [
                      {
                        label: 'Ações',
                        cls: 'actions',
                        render: (c) =>
                          `<button class="btn btn-ghost btn-sm" type="button" data-rename="${esc(c.id)}">Renomear</button><button class="btn btn-ghost btn-sm" type="button" data-cat-toggle="${esc(c.id)}">${c.isActive ? 'Desativar' : 'Ativar'}</button>`,
                      },
                    ]
                  : []),
              ],
              refs.categories,
            )
          : stateBox('empty', 'Nenhuma categoria')
      }
      ${canWrite ? `<form class="panel-foot" id="cat-form" style="justify-content:flex-start"><input class="input" name="name" placeholder="Nova categoria" required maxlength="255" style="flex:1;min-width:180px" aria-label="Nome da nova categoria" /><button class="btn btn-primary" type="submit">${icon('plus')}Criar</button></form>` : ''}
    </section>
    <section class="panel">
      <div class="panel-head"><div><h2>Tamanhos</h2><p>Usados nas variações de produto</p></div></div>
      ${refs.sizes.length ? `<ul class="list">${refs.sizes.map((s) => `<li><b style="min-width:44px">${esc(s.label)}</b><span class="grow muted">${num(s._count?.variants)} variação(ões)</span></li>`).join('')}</ul>` : stateBox('empty', 'Nenhum tamanho')}
      ${canWrite ? `<form class="panel-foot" id="size-form" style="justify-content:flex-start"><input class="input" name="label" placeholder="Ex.: GG" required maxlength="20" style="flex:1;min-width:120px" aria-label="Novo tamanho" /><button class="btn btn-primary" type="submit">${icon('plus')}Criar</button></form>` : ''}
    </section>
  </div>`;
  const rerender = () => renderCategories(root, alive);
  $('#cat-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    setBusy(btn, true);
    const res = await api('/api/v1/admin/categories', {
      method: 'POST',
      body: { name: e.target.name.value.trim() },
    });
    setBusy(btn, false);
    if (!res.ok) return toast(res.error, 'err');
    toast(`Categoria “${res.data.name}” criada.`);
    rerender();
  });
  $('#size-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    setBusy(btn, true);
    const res = await api('/api/v1/admin/sizes', {
      method: 'POST',
      body: { label: e.target.label.value.trim() },
    });
    setBusy(btn, false);
    if (!res.ok) return toast(res.error, 'err');
    toast(`${sizeText(res.data.label)} disponível.`);
    rerender();
  });
  $$('[data-cat-toggle]', root).forEach((b) =>
    b.addEventListener('click', async () => {
      const c = refs.categories.find((x) => x.id === b.dataset.catToggle);
      const yes = await confirmDialog({
        title: c.isActive ? 'Desativar categoria?' : 'Ativar categoria?',
        text: c.isActive
          ? `“${c.name}” deixará de ser exibida como categoria ativa. Os produtos não são apagados.`
          : `“${c.name}” voltará a ficar ativa.`,
        okLabel: c.isActive ? 'Desativar' : 'Ativar',
        danger: c.isActive,
      });
      if (!yes) return;
      const res = await api(`/api/v1/admin/categories/${encodeURIComponent(c.id)}`, {
        method: 'PATCH',
        body: { isActive: !c.isActive },
      });
      if (!res.ok) return toast(res.error, 'err');
      toast('Categoria atualizada.');
      rerender();
    }),
  );
  $$('[data-rename]', root).forEach((b) =>
    b.addEventListener('click', () => {
      const c = refs.categories.find((x) => x.id === b.dataset.rename);
      drawer.open({
        title: 'Renomear categoria',
        subtitle: `O endereço /${c.slug} é mantido para não quebrar links.`,
        body: `<form id="rename-form" class="form-grid"><label class="field span-2"><span>Nome</span><input class="input" name="name" required maxlength="255" value="${esc(c.name)}" /></label></form>`,
        foot: `<button class="btn btn-ghost" type="button" data-close-drawer>Cancelar</button><button class="btn btn-primary" type="submit" form="rename-form">Salvar</button>`,
      });
      $('#rename-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = e.target.name.value.trim();
        if (!name) return fieldError(e.target.name, 'Informe o nome.');
        const res = await api(`/api/v1/admin/categories/${encodeURIComponent(c.id)}`, {
          method: 'PATCH',
          body: { name },
        });
        if (!res.ok) return toast(res.error, 'err');
        toast('Categoria renomeada.');
        drawer.close();
        rerender();
      });
    }),
  );
}

// ---------------------------------------------------------------------------
// Conteúdo do site (CMS)
// ---------------------------------------------------------------------------
const CMS_FIELDS = [
  ['brandName', 'Nome da marca', 'text'],
  ['contactEmail', 'E-mail de contato', 'email'],
  ['instagramUrl', 'Instagram (URL)', 'url'],
  ['whatsappUrl', 'WhatsApp (URL)', 'url'],
  ['logoUrl', 'Logo (URL)', 'url'],
  ['faviconUrl', 'Favicon (URL)', 'url'],
  ['announcementText', 'Aviso no topo da loja', 'text', true],
  ['footerText', 'Texto do rodapé', 'text', true],
];

/* ---------- Textos do site (CMS) ---------- */
const TEXT_STATUS = {
  ORIGINAL: ['Original', ''],
  CUSTOM: ['Alterado', 'ok'],
  DRAFT: ['Rascunho', 'warn'],
};
const TEXT_ACTIONS = {
  DRAFT: 'Rascunho salvo',
  PUBLISH: 'Publicado',
  DISCARD: 'Rascunho descartado',
  RESTORE: 'Versão restaurada como rascunho',
};
const textFilters = { q: '', page: '', status: '' };

async function renderTexts(root, alive) {
  const res = await api('/api/v1/admin/cms/content');
  if (!alive()) return;
  if (!res.ok) {
    root.innerHTML = errorState(res.error, 'txt-retry');
    $('#txt-retry')?.addEventListener('click', () => renderTexts(root, alive));
    return;
  }
  const { items, canWrite, canPublish } = res.data;
  const pages = [...new Set(items.map((i) => i.page))];
  const drafts = items.filter((i) => i.hasDraft).length;

  root.innerHTML = `
    <div class="notice info">${icon('info')}<div><strong>Como funciona</strong>Edite o texto, salve como rascunho e confira na prévia. A loja só muda quando você clicar em Publicar.${canPublish ? '' : ' Seu perfil pode preparar rascunhos; a publicação é feita pela proprietária.'}</div></div>
    <div class="toolbar">
      <label class="search"><span class="sr-only">Buscar textos</span>${icon('search')}<input class="input" id="t-q" type="search" placeholder="Buscar por texto ou campo" value="${esc(textFilters.q)}" /></label>
      <select class="select" id="t-page" aria-label="Página"><option value="">Página: todas</option>${pages.map((p) => `<option value="${esc(p)}" ${textFilters.page === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
      <select class="select" id="t-status" aria-label="Situação"><option value="">Situação: todas</option>${Object.entries(
        TEXT_STATUS,
      )
        .map(
          ([k, [label]]) =>
            `<option value="${k}" ${textFilters.status === k ? 'selected' : ''}>${esc(label)}</option>`,
        )
        .join('')}</select>
      <a class="btn btn-ghost btn-sm" href="/?cms_preview=1" target="_blank" rel="noopener">${icon('layout')}Ver prévia${drafts ? ` (${num(drafts)} rascunho${drafts > 1 ? 's' : ''})` : ''}</a>
    </div>
    <div id="t-list"></div>`;

  const list = $('#t-list');
  const draw = () => {
    const q = textFilters.q.trim().toLowerCase();
    const shown = items.filter(
      (i) =>
        (!textFilters.page || i.page === textFilters.page) &&
        (!textFilters.status || i.status === textFilters.status) &&
        (!q ||
          `${i.label} ${i.section} ${i.publishedText} ${i.draftText || ''}`
            .toLowerCase()
            .includes(q)),
    );
    if (!shown.length) {
      list.innerHTML = stateBox(
        'empty',
        'Nenhum texto encontrado',
        'Ajuste a busca ou os filtros.',
      );
      return;
    }
    const groups = new Map();
    shown.forEach((i) => {
      const k = `${i.page} › ${i.section}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(i);
    });
    list.innerHTML = [...groups.entries()]
      .map(
        ([title, rows]) => `<section class="panel">
          <div class="panel-head"><div><h2>${esc(title)}</h2></div></div>
          <ul class="list">${rows
            .map((i) => {
              const [stLabel, stTone] = TEXT_STATUS[i.status] || [i.status, ''];
              const meta = i.hasDraft
                ? `Rascunho ${i.draftUpdatedBy ? `de ${i.draftUpdatedBy} ` : ''}${i.draftUpdatedAt ? relTime(i.draftUpdatedAt) : ''}`
                : i.publishedAt
                  ? `Publicado ${i.publishedBy ? `por ${i.publishedBy} ` : ''}${relTime(i.publishedAt)}`
                  : 'Texto original do site';
              return `<li><div class="grow"><div class="title">${esc(i.label)}</div>${i.kind === 'image' ? photoCell(i.hasDraft ? i.draftText : i.publishedText) : `<div class="cell-sub">${esc(i.hasDraft ? i.draftText : i.publishedText)}</div>`}<div class="cell-sub muted small">${esc(meta)}</div></div><span class="badge ${stTone}">${esc(stLabel)}</span><button class="btn btn-ghost btn-sm" type="button" data-text-edit="${esc(i.key)}">${canWrite ? 'Editar' : 'Ver'}</button></li>`;
            })
            .join('')}</ul>
        </section>`,
      )
      .join('');
    $$('[data-text-edit]', list).forEach((b) =>
      b.addEventListener('click', () =>
        openTextEditor(
          items.find((i) => i.key === b.dataset.textEdit),
          { canWrite, canPublish },
          () => renderTexts(root, alive),
        ),
      ),
    );
  };
  draw();
  $('#t-q').addEventListener('input', (e) => {
    textFilters.q = e.target.value;
    draw();
  });
  $('#t-page').addEventListener('change', (e) => {
    textFilters.page = e.target.value;
    draw();
  });
  $('#t-status').addEventListener('change', (e) => {
    textFilters.status = e.target.value;
    draw();
  });
}

function photoCell(url) {
  return url
    ? `<img class="cms-photo-thumb" src="${esc(url)}" alt="" loading="lazy" />`
    : '<div class="cell-sub">Sem foto (mostra o desenho da MYLLER)</div>';
}

async function loadProductPhotos() {
  const photos = [];
  for (let page = 1; page <= 6; page += 1) {
    const res = await api(`/api/v1/admin/products?page=${page}&pageSize=50`);
    if (!res.ok) break;
    (res.data.items || []).forEach((p) => {
      if (p.primaryImageUrl) photos.push({ url: p.primaryImageUrl, name: p.name });
    });
    if (page >= (res.data.pagination?.totalPages || 1)) break;
  }
  return photos;
}

async function openPhotoEditor(item, { canWrite, canPublish }, onChanged) {
  const path = `/api/v1/admin/cms/content/${encodeURIComponent(item.key)}`;
  let chosen = item.hasDraft ? item.draftText : item.publishedText;
  const body = drawer.open({
    title: item.label,
    subtitle: `${item.page} › ${item.section}`,
    body: `
      <section><h3 class="section-title">No site agora</h3>${photoCell(item.publishedText)}</section>
      <section><h3 class="section-title">${canWrite ? 'Escolha uma foto das peças' : 'Rascunho'}</h3>
        <p class="hint muted small">A foto aparece no quadro em arco da seção Sobre. Fotos em pé combinam melhor.</p>
        <div class="cms-photo-grid" id="ph-grid">${skeleton(2)}</div>
      </section>`,
    foot: canWrite
      ? `${item.hasDraft ? '<button class="btn btn-ghost" type="button" id="tx-discard">Descartar rascunho</button>' : ''}
         <button class="btn btn-ghost" type="button" id="ph-none">Sem foto</button>
         <button class="btn btn-ghost" type="button" id="tx-draft">Salvar rascunho</button>
         ${canPublish ? '<button class="btn btn-primary" type="button" id="tx-publish">Publicar</button>' : ''}`
      : '',
  });
  const grid = $('#ph-grid', body);
  const photos = await loadProductPhotos();
  const mark = () =>
    $$('[data-photo]', grid).forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.photo === chosen)),
    );
  grid.innerHTML = photos.length
    ? photos
        .map(
          (ph) =>
            `<button type="button" class="cms-photo-opt" data-photo="${esc(ph.url)}" aria-pressed="false" ${canWrite ? '' : 'disabled'}><img src="${esc(ph.url)}" alt="" loading="lazy" /><span>${esc(ph.name)}</span></button>`,
        )
        .join('')
    : stateBox('empty', 'Nenhuma foto', 'Cadastre fotos nas peças primeiro.');
  $$('[data-photo]', grid).forEach((b) =>
    b.addEventListener('click', () => {
      chosen = b.dataset.photo;
      mark();
    }),
  );
  mark();
  const save = async () => {
    const res = await api(`${path}/draft`, { method: 'PUT', body: { text: chosen } });
    if (!res.ok) {
      toast(res.error, 'err');
      return null;
    }
    return res.data;
  };
  $('#ph-none')?.addEventListener('click', () => {
    chosen = '';
    mark();
    toast('Sem foto: salve ou publique para confirmar.');
  });
  $('#tx-draft')?.addEventListener('click', async (e) => {
    setBusy(e.currentTarget, true);
    const saved = await save();
    setBusy(e.currentTarget, false);
    if (!saved) return;
    toast('Rascunho salvo. Confira na prévia antes de publicar.');
    drawer.close();
    onChanged();
  });
  $('#tx-publish')?.addEventListener('click', async (e) => {
    const ok = await confirmDialog({
      title: 'Publicar foto?',
      text: chosen
        ? 'A foto escolhida vai aparecer na seção Sobre da loja.'
        : 'A seção Sobre volta a mostrar o desenho da MYLLER.',
      okLabel: 'Publicar',
    });
    if (!ok) return;
    const btn = e.currentTarget;
    setBusy(btn, true);
    const saved = await save();
    if (!saved) return setBusy(btn, false);
    const res = await api(`${path}/publish`, {
      method: 'POST',
      body: { expectedText: saved.draftText },
    });
    setBusy(btn, false);
    if (!res.ok) return toast(res.error, 'err');
    toast('Foto publicada na loja.');
    drawer.close();
    onChanged();
  });
  $('#tx-discard')?.addEventListener('click', async () => {
    const res = await api(`${path}/discard`, { method: 'POST' });
    if (!res.ok) return toast(res.error, 'err');
    toast('Rascunho descartado.');
    drawer.close();
    onChanged();
  });
}

async function openTextEditor(item, { canWrite, canPublish }, onChanged) {
  if (!item) return;
  if (item.kind === 'image') return openPhotoEditor(item, { canWrite, canPublish }, onChanged);
  const path = `/api/v1/admin/cms/content/${encodeURIComponent(item.key)}`;
  const initial = item.hasDraft ? item.draftText : item.publishedText;
  const field = item.multiline
    ? `<textarea class="textarea" id="tx-text" rows="5" maxlength="${item.maxLength}" ${canWrite ? '' : 'disabled'}>${esc(initial)}</textarea>`
    : `<input class="input" id="tx-text" type="text" maxlength="${item.maxLength}" value="${esc(initial)}" ${canWrite ? '' : 'disabled'} />`;
  const body = drawer.open({
    title: item.label,
    subtitle: `${item.page} › ${item.section}`,
    body: `
      <section><h3 class="section-title">No site agora</h3><p class="cell-sub">${esc(item.publishedText)}</p></section>
      <section><h3 class="section-title">${canWrite ? 'Novo texto' : 'Rascunho'}</h3>
        <label class="field"><span class="sr-only">Texto</span>${field}</label>
        <p class="hint muted small"><span id="tx-count">0</span>/${num(item.maxLength)} caracteres · só texto, sem formatação. O visual do site é mantido.</p>
        ${item.hasDraft ? `<p class="hint small">${icon('alert')} Há um rascunho ainda não publicado.</p>` : ''}
      </section>
      ${canWrite ? `<section><button class="btn btn-ghost btn-sm" type="button" id="tx-original" ${item.status === 'ORIGINAL' && !item.hasDraft ? 'disabled' : ''}>${icon('refresh')}Voltar ao texto original</button></section>` : ''}
      <section><h3 class="section-title">Histórico</h3><div id="tx-history">${skeleton(3)}</div></section>`,
    foot: canWrite
      ? `${item.hasDraft ? '<button class="btn btn-ghost" type="button" id="tx-discard">Descartar rascunho</button>' : ''}
         <button class="btn btn-ghost" type="button" id="tx-cancel">Cancelar</button>
         <button class="btn btn-ghost" type="button" id="tx-draft">Salvar rascunho</button>
         ${canPublish ? '<button class="btn btn-primary" type="button" id="tx-publish">Publicar</button>' : ''}`
      : '',
  });
  const input = $('#tx-text', body);
  const count = $('#tx-count', body);
  const sync = () => (count.textContent = String(input.value.trim().length));
  input.addEventListener('input', sync);
  sync();

  const saveDraft = async () => {
    const text = input.value.trim();
    if (!text) {
      fieldError(input, 'O texto não pode ficar vazio.');
      return null;
    }
    const current = item.hasDraft ? item.draftText : item.publishedText;
    if (text === current && item.hasDraft) return item;
    const res = await api(`${path}/draft`, { method: 'PUT', body: { text } });
    if (!res.ok) {
      toast(res.error, 'err');
      return null;
    }
    return res.data;
  };

  $('#tx-cancel')?.addEventListener('click', () => drawer.close());
  $('#tx-draft')?.addEventListener('click', async (e) => {
    setBusy(e.currentTarget, true);
    const saved = await saveDraft();
    setBusy(e.currentTarget, false);
    if (!saved) return;
    toast('Rascunho salvo. Confira na prévia antes de publicar.');
    drawer.close();
    onChanged();
  });
  $('#tx-publish')?.addEventListener('click', async (e) => {
    const text = input.value.trim();
    const ok = await confirmDialog({
      title: 'Publicar texto?',
      text: `“${text}” vai aparecer na loja para todas as clientes.`,
      okLabel: 'Publicar',
    });
    if (!ok) return;
    const btn = e.currentTarget;
    setBusy(btn, true);
    const saved = await saveDraft();
    if (!saved) return setBusy(btn, false);
    const res = await api(`${path}/publish`, {
      method: 'POST',
      body: { expectedText: saved.draftText },
    });
    setBusy(btn, false);
    if (!res.ok) return toast(res.error, 'err');
    toast('Texto publicado na loja.');
    drawer.close();
    onChanged();
  });
  $('#tx-discard')?.addEventListener('click', async (e) => {
    const ok = await confirmDialog({
      title: 'Descartar rascunho?',
      text: 'O texto publicado continua como está.',
      okLabel: 'Descartar',
      danger: true,
    });
    if (!ok) return;
    setBusy(e.currentTarget, true);
    const res = await api(`${path}/discard`, { method: 'POST' });
    if (!res.ok) return toast(res.error, 'err');
    toast('Rascunho descartado.');
    drawer.close();
    onChanged();
  });
  $('#tx-original')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Voltar ao texto original?',
      text: `O texto original (“${item.defaultText}”) vira um rascunho. A loja só muda quando você publicar.`,
      okLabel: 'Criar rascunho',
    });
    if (!ok) return;
    const res = await api(`${path}/restore`, { method: 'POST', body: { original: true } });
    if (!res.ok) return toast(res.error, 'err');
    toast('Texto original colocado como rascunho.');
    drawer.close();
    onChanged();
  });

  const hist = await api(`${path}/history`);
  const box = $('#tx-history', body);
  if (!box) return;
  if (!hist.ok) {
    box.innerHTML = errorState(hist.error);
    return;
  }
  if (!hist.data.items.length) {
    box.innerHTML = stateBox(
      'empty',
      'Sem alterações ainda',
      'Este texto ainda é o original do site.',
    );
    return;
  }
  box.innerHTML = `<ul class="list">${hist.data.items
    .map(
      (h) =>
        `<li><div class="grow"><div class="title">${esc(TEXT_ACTIONS[h.action] || h.action)}</div><div class="cell-sub">${esc(h.newText ?? h.previousText ?? '')}</div><div class="cell-sub muted small">${esc(h.actorName || 'Sistema')} · ${esc(fmtDate(h.createdAt))}</div></div>${
          canWrite && (h.newText ?? h.previousText)
            ? `<button class="btn btn-ghost btn-sm" type="button" data-text-restore="${esc(h.id)}">Usar esta versão</button>`
            : ''
        }</li>`,
    )
    .join('')}</ul>`;
  $$('[data-text-restore]', box).forEach((b) =>
    b.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Usar esta versão?',
        text: 'Ela vira um rascunho. A loja só muda quando você publicar.',
        okLabel: 'Criar rascunho',
      });
      if (!ok) return;
      const res = await api(`${path}/restore`, {
        method: 'POST',
        body: { revisionId: b.dataset.textRestore },
      });
      if (!res.ok) return toast(res.error, 'err');
      toast('Versão colocada como rascunho.');
      drawer.close();
      onChanged();
    }),
  );
}

/* ---------- Integrações PIX: Mercado Pago ---------- */
const MP_SETTINGS = '/api/v1/admin/settings/mercadopago';
const MP_FIELDS = [
  [
    'accessToken',
    'access-token',
    'Access Token',
    'Credencial secreta do ambiente escolhido (Suas integrações › Credenciais).',
  ],
  ['publicKey', 'public-key', 'Public Key', 'Chave pública do mesmo ambiente do Access Token.'],
  [
    'webhookSecret',
    'webhook-secret',
    'Webhook Secret',
    'Assinatura secreta das notificações (painel do Mercado Pago › Webhooks).',
  ],
];
// ---------------------------------------------------------------------------
// Galeria de vídeos (/galeria/)
// ---------------------------------------------------------------------------
const GALLERY_API = '/api/v1/admin/cms/gallery';

async function renderGallery(root, alive) {
  const res = await api(GALLERY_API);
  if (!alive()) return;
  if (!res.ok) {
    root.innerHTML = `<div class="panel">${errorState(res.error, 'gv-retry')}</div>`;
    $('#gv-retry')?.addEventListener('click', () => renderGallery(root, alive));
    return;
  }
  const { items, canWrite } = res.data;
  const rerender = () => renderGallery(root, alive);
  const move = (i, dir, name, off) =>
    `<button class="btn btn-ghost btn-sm" type="button" data-gv-move="${i}" data-dir="${dir}" ${off ? 'disabled' : ''} aria-label="${dir < 0 ? 'Subir' : 'Descer'} ${esc(name)}">${icon(dir < 0 ? 'arrowUp' : 'arrowDown')}</button>`;
  const row = (v, i) => {
    // Links do Instagram cadastrados antes de a galeria aceitar só TikTok: ficam guardados, fora da página.
    const old = v.platform !== 'TIKTOK';
    const product = old
      ? 'Link do Instagram: em Editar, troque pelo link do TikTok para mostrar.'
      : !v.product
      ? 'Sem peça ligada'
      : `Peça: ${v.product.name}${v.product.isActive ? '' : ' (fora da loja: o botão não aparece)'}`;
    return `<li class="gv-row">
      <span class="gv-row__pos">${i + 1}</span>
      ${v.product?.imageUrl ? `<img class="gv-row__photo" src="${esc(v.product.imageUrl)}" alt="" loading="lazy" />` : `<span class="gv-row__photo">${icon('video')}</span>`}
      <div class="grow"><div class="title">${esc(v.title)}</div><div class="cell-sub">${esc(product)}</div>
        <div class="gv-row__tags"><span class="badge ${v.isActive && !old ? 'ok' : 'warn'}">${v.isActive && !old ? 'Na galeria' : 'Oculto'}</span></div></div>
      <div class="gv-row__actions">
        ${v.isActive && !old ? `<a class="btn btn-ghost btn-sm" href="/galeria/?video=${esc(v.id)}" target="_blank" rel="noopener">Assistir</a>` : ''}
        ${canWrite ? `${move(i, -1, v.title, i === 0)}${move(i, 1, v.title, i === items.length - 1)}<button class="btn btn-ghost btn-sm" type="button" data-gv-edit="${esc(v.id)}">Editar</button>` : ''}
      </div></li>`;
  };
  root.innerHTML = `
    <div class="notice info">${icon('info')}<div><strong>Como funciona</strong>Cole o link do vídeo, escreva o nome do vestido e salve. As clientes rolam a tela e assistem um por um em <a href="/galeria/" target="_blank" rel="noopener">${esc(location.host)}/galeria/</a>. Elas chegam lá pelo link Galeria, no menu da loja.${canWrite ? '' : ' Só a proprietária pode alterar a galeria.'}</div></div>
    <section class="panel">
      <div class="panel-head"><div><h2>Vídeos</h2><p>${items.length ? `${num(items.length)} na ordem em que aparecem na galeria.` : 'Nenhum vídeo cadastrado.'}</p></div>
        ${canWrite ? `<button class="btn btn-primary" type="button" id="gv-new">${icon('plus')}Adicionar vídeo</button>` : ''}</div>
      ${items.length ? `<ul class="list" id="gv-list">${items.map(row).join('')}</ul>` : stateBox('empty', 'A galeria está vazia', canWrite ? 'Cole o primeiro link em “Adicionar vídeo”.' : '')}
    </section>`;
  $('#gv-new')?.addEventListener('click', () => openGalleryForm(null, rerender));
  $$('[data-gv-edit]', root).forEach((b) =>
    b.addEventListener('click', () =>
      openGalleryForm(
        items.find((v) => v.id === b.dataset.gvEdit),
        rerender,
      ),
    ),
  );
  $$('[data-gv-move]', root).forEach((b) =>
    b.addEventListener('click', async () => {
      const from = Number(b.dataset.gvMove);
      const to = from + Number(b.dataset.dir);
      const ids = items.map((v) => v.id);
      ids.splice(to, 0, ...ids.splice(from, 1));
      $$('[data-gv-move]', root).forEach((x) => (x.disabled = true));
      const saved = await api(`${GALLERY_API}/order`, { method: 'POST', body: { ids } });
      if (!saved.ok) toast(saved.error, 'err');
      await rerender();
      // O foco acompanha o vídeo, para dar para tocar várias vezes seguidas.
      const same = $$(`[data-gv-move="${to}"]`, root);
      (same.find((x) => x.dataset.dir === b.dataset.dir && !x.disabled) || same.find((x) => !x.disabled))?.focus();
    }),
  );
}

async function loadProductOptions() {
  const products = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await api(`/api/v1/admin/products?page=${page}&pageSize=50`);
    if (!res.ok) return null;
    products.push(...(res.data.items || []));
    if (page >= (res.data.pagination?.totalPages || 1)) break;
  }
  return products.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

async function openGalleryForm(video, onSaved) {
  const v = video || { isActive: true };
  drawer.open({
    title: video ? 'Editar vídeo' : 'Adicionar vídeo',
    subtitle: video ? v.title : 'O vídeo novo entra em primeiro lugar.',
    body: `<form id="gv-form" class="form-grid" novalidate>
      <label class="field span-2"><span>Link do vídeo *</span><input class="input" name="url" type="url" required maxlength="2000" autocomplete="off" value="${esc(v.url || '')}" placeholder="Cole aqui o link do vídeo no TikTok" /><span class="hint">No TikTok: Compartilhar, depois Copiar link. A conta precisa ser pública.</span></label>
      <label class="field span-2"><span>Peça da loja <span class="hint">(opcional)</span></span><select class="select" name="productId" disabled><option value="">Carregando as peças…</option></select><span class="hint">Mostra o preço e o botão “Ver vestido na loja”. A foto da peça aparece enquanto o vídeo abre.</span></label>
      <label class="field span-2"><span>Nome do vestido *</span><input class="input" name="title" required maxlength="120" autocomplete="off" value="${esc(v.title || '')}" /></label>
      <label class="field span-2"><span>Descrição <span class="hint">(opcional)</span></span><textarea class="textarea" name="description" rows="3" maxlength="400" placeholder="Ex.: Lastex com brilho, veste do 36 ao 42.">${esc(v.description || '')}</textarea></label>
      <label class="check span-2"><input type="checkbox" name="isActive" ${v.isActive ? 'checked' : ''} /><span>Mostrar na galeria</span></label>
    </form>`,
    foot: `${video ? '<button class="btn btn-danger" type="button" id="gv-remove">Remover</button>' : ''}<button class="btn btn-ghost" type="button" data-close-drawer>Cancelar</button><button class="btn btn-primary" type="submit" form="gv-form" id="gv-save">${video ? 'Salvar alterações' : 'Adicionar vídeo'}</button>`,
  });
  const form = $('#gv-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!form.url.value.trim()) return fieldError(form.url, 'Cole o link do vídeo.');
    if (!form.title.value.trim()) return fieldError(form.title, 'Informe o nome do vestido.');
    const body = {
      url: form.url.value.trim(),
      title: form.title.value,
      description: form.description.value,
      isActive: form.isActive.checked,
    };
    // Lista de peças ainda carregando ou com erro: não mexe na peça já ligada.
    if (!form.productId.disabled) body.productId = form.productId.value || null;
    const btn = $('#gv-save');
    setBusy(btn, true);
    const res = await api(video ? `${GALLERY_API}/${encodeURIComponent(v.id)}` : GALLERY_API, {
      method: video ? 'PATCH' : 'POST',
      body,
    });
    setBusy(btn, false);
    if (!res.ok) return toast(res.error, 'err');
    drawer.close();
    toast(video ? 'Vídeo atualizado.' : 'Vídeo adicionado à galeria.');
    onSaved();
  });
  $('#gv-remove')?.addEventListener('click', async (e) => {
    const yes = await confirmDialog({
      title: 'Remover este vídeo?',
      text: `“${v.title}” sai da galeria. A publicação original não é apagada.`,
      okLabel: 'Remover',
      danger: true,
    });
    if (!yes) return;
    setBusy(e.target, true);
    const res = await api(`${GALLERY_API}/${encodeURIComponent(v.id)}`, { method: 'DELETE' });
    setBusy(e.target, false);
    if (!res.ok) return toast(res.error, 'err');
    drawer.close();
    toast('Vídeo removido da galeria.');
    onSaved();
  });
  const products = await loadProductOptions();
  if (!form.isConnected) return;
  const select = form.productId;
  if (!products) {
    select.innerHTML = '<option value="">Não foi possível carregar as peças</option>';
    return;
  }
  select.innerHTML = `<option value="">Nenhuma</option>${products.map((p) => `<option value="${esc(p.id)}" ${p.id === v.product?.id ? 'selected' : ''}>${esc(p.name)}${p.isActive ? '' : ' (fora da loja)'}</option>`).join('')}`;
  select.disabled = false;
  select.addEventListener('change', () => {
    const p = products.find((x) => x.id === select.value);
    if (p && !form.title.value.trim()) form.title.value = p.name;
  });
}

// ---------------------------------------------------------------------------
// Cupons de desconto
// ---------------------------------------------------------------------------
function couponValueText(c) {
  return c.kind === 'PERCENT' ? `${num(c.value)}%` : money(c.value);
}

function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function couponState(c) {
  const now = Date.now();
  if (!c.isActive) return '<span class="badge">Desativado</span>';
  if (c.endsAt && new Date(c.endsAt).getTime() <= now) return '<span class="badge">Expirado</span>';
  if (c.maxUses && c.uses >= c.maxUses) return '<span class="badge warn">Esgotado</span>';
  if (c.startsAt && new Date(c.startsAt).getTime() > now)
    return '<span class="badge info">Agendado</span>';
  return '<span class="badge ok">Valendo</span>';
}

function couponPeriod(c) {
  if (!c.startsAt && !c.endsAt) return 'Sem prazo';
  const from = c.startsAt ? `de ${fmtDate(c.startsAt)}` : '';
  const to = c.endsAt ? `até ${fmtDate(c.endsAt)}` : 'sem fim';
  return [from, to].filter(Boolean).join(' ');
}

async function renderCoupons(root, alive) {
  root.innerHTML = `<div class="panel">${skeleton(5)}</div>`;
  const r = await api('/api/v1/admin/coupons');
  if (!alive()) return;
  if (!r.ok) {
    root.innerHTML = `<div class="panel">${errorState(r.error, 'cp-retry')}</div>`;
    $('#cp-retry')?.addEventListener('click', () => renderCoupons(root, alive));
    return;
  }
  const items = r.data.items || [];
  const canWrite = can('coupons:write');
  root.innerHTML = `<section class="panel">
    <div class="panel-head">
      <div><h2>Cupons</h2><p>O desconto vale sobre as peças; o frete é cobrado inteiro.</p></div>
      ${canWrite ? `<button class="btn btn-primary" type="button" id="cp-new">${icon('plus')}Novo cupom</button>` : ''}
    </div>
    ${
      items.length
        ? table(
            [
              {
                label: 'Cupom',
                primary: true,
                render: (c) =>
                  `<div class="cell-main mono">${esc(c.code)}</div>${c.description ? `<div class="cell-sub">${esc(c.description)}</div>` : ''}`,
              },
              {
                label: 'Desconto',
                render: (c) =>
                  `${esc(couponValueText(c))}${c.minSubtotalCents ? `<div class="cell-sub">compras a partir de ${esc(money(c.minSubtotalCents))}</div>` : ''}`,
              },
              { label: 'Validade', render: (c) => esc(couponPeriod(c)) },
              {
                label: 'Usos',
                cls: 'num',
                render: (c) => `${num(c.uses)}${c.maxUses ? ` de ${num(c.maxUses)}` : ''}`,
              },
              { label: 'Situação', render: couponState },
              ...(canWrite
                ? [
                    {
                      label: 'Ações',
                      cls: 'actions',
                      render: (c) =>
                        `<button class="btn btn-ghost btn-sm" type="button" data-cp-edit="${esc(c.id)}">Editar</button><button class="btn btn-ghost btn-sm" type="button" data-cp-toggle="${esc(c.id)}">${c.isActive ? 'Desativar' : 'Ativar'}</button>`,
                    },
                  ]
                : []),
            ],
            items,
          )
        : stateBox(
            'empty',
            'Nenhum cupom ainda',
            canWrite ? 'Crie o primeiro em “Novo cupom”.' : '',
          )
    }
  </section>`;
  const rerender = () => renderCoupons(root, alive);
  $('#cp-new')?.addEventListener('click', () => openCouponForm(null, rerender));
  $$('[data-cp-edit]', root).forEach((b) =>
    b.addEventListener('click', () =>
      openCouponForm(
        items.find((c) => c.id === b.dataset.cpEdit),
        rerender,
      ),
    ),
  );
  $$('[data-cp-toggle]', root).forEach((b) =>
    b.addEventListener('click', async () => {
      const c = items.find((x) => x.id === b.dataset.cpToggle);
      const yes = await confirmDialog({
        title: c.isActive ? 'Desativar cupom?' : 'Ativar cupom?',
        text: c.isActive
          ? `${c.code} deixa de valer para novas compras. Pedidos já feitos com ele não mudam.`
          : `${c.code} volta a valer, dentro da validade e dos limites.`,
        okLabel: c.isActive ? 'Desativar' : 'Ativar',
        danger: c.isActive,
      });
      if (!yes) return;
      setBusy(b, true);
      const res = await api(`/api/v1/admin/coupons/${encodeURIComponent(c.id)}`, {
        method: 'PATCH',
        body: { isActive: !c.isActive },
      });
      setBusy(b, false);
      if (!res.ok) return toast(res.error, 'err');
      toast(c.isActive ? `Cupom ${c.code} desativado.` : `Cupom ${c.code} ativado.`);
      rerender();
    }),
  );
}

function openCouponForm(coupon, onSaved) {
  const editing = !!coupon;
  const c = coupon || { kind: 'PERCENT', maxUsesPerCustomer: 1, isActive: true };
  const valueInput =
    c.kind === 'FIXED' ? centsToInput(c.value) : c.value != null ? String(c.value) : '';
  drawer.open({
    title: editing ? `Cupom ${c.code}` : 'Novo cupom',
    subtitle: editing
      ? 'O código e o tipo não mudam depois de criado.'
      : 'Vale para clientes com conta, no checkout.',
    body: `<form id="coupon-form" class="form-grid" novalidate>
      <label class="field"><span>Código *</span><input class="input mono" name="code" required maxlength="32" autocomplete="off" value="${esc(c.code || '')}" ${editing ? 'readonly' : ''} placeholder="Ex.: BEMVINDA10" /><span class="hint">Letras, números, - ou _ (3 a 32).</span></label>
      <label class="field"><span>Tipo *</span><select class="select" name="kind" ${editing ? 'disabled' : ''}>
        <option value="PERCENT" ${c.kind === 'PERCENT' ? 'selected' : ''}>Porcentagem (%)</option>
        <option value="FIXED" ${c.kind === 'FIXED' ? 'selected' : ''}>Valor fixo (R$)</option>
      </select></label>
      <label class="field"><span id="cp-value-label">${c.kind === 'FIXED' ? 'Desconto em R$ *' : 'Desconto em % (1 a 90) *'}</span><input class="input" name="discount" required inputmode="decimal" value="${esc(valueInput)}" /></label>
      <label class="field"><span>Compra mínima (R$)</span><input class="input" name="minSubtotal" inputmode="decimal" value="${esc(c.minSubtotalCents ? centsToInput(c.minSubtotalCents) : '')}" placeholder="Sem mínimo" /></label>
      <label class="field"><span>Começa em</span><input class="input" type="datetime-local" name="startsAt" value="${esc(toLocalInput(c.startsAt))}" /><span class="hint">Vazio: vale assim que salvar.</span></label>
      <label class="field"><span>Termina em</span><input class="input" type="datetime-local" name="endsAt" value="${esc(toLocalInput(c.endsAt))}" /><span class="hint">Vazio: sem data para acabar.</span></label>
      <label class="field"><span>Limite de usos no total</span><input class="input" name="maxUses" inputmode="numeric" value="${esc(c.maxUses ?? '')}" placeholder="Sem limite" /></label>
      <label class="field"><span>Usos por cliente</span><input class="input" name="maxUsesPerCustomer" inputmode="numeric" value="${esc(c.maxUsesPerCustomer ?? 1)}" /><span class="hint">0 = sem limite por cliente.</span></label>
      <label class="field span-2"><span>Descrição interna <span class="hint">(opcional)</span></span><input class="input" name="description" maxlength="140" value="${esc(c.description || '')}" placeholder="Ex.: Campanha de Natal no Instagram" /></label>
      <p class="hint span-2 muted small">Horários de Brasília. O desconto deixa sempre pelo menos R$ 1,00 a pagar nas peças. Pedidos cancelados liberam o uso do cupom.</p>
    </form>`,
    foot: `<button class="btn btn-ghost" type="button" data-close-drawer>Cancelar</button><button class="btn btn-primary" type="submit" form="coupon-form" id="cp-save">${editing ? 'Salvar alterações' : 'Criar cupom'}</button>`,
  });
  const form = $('#coupon-form');
  form.kind.addEventListener('change', () => {
    $('#cp-value-label').textContent =
      form.kind.value === 'FIXED' ? 'Desconto em R$ *' : 'Desconto em % (1 a 90) *';
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const kind = editing ? c.kind : form.kind.value;
    const value =
      kind === 'FIXED' ? parseMoney(form.discount.value) : Number.parseInt(form.discount.value, 10);
    if (!value || value < 1) return toast('Informe o valor do desconto.', 'err');
    const minRaw = form.minSubtotal.value.trim();
    const minSubtotalCents = minRaw ? parseMoney(minRaw) : 0;
    if (minSubtotalCents === null) return toast('Compra mínima inválida.', 'err');
    const body = {
      value,
      minSubtotalCents,
      startsAt: form.startsAt.value || null,
      endsAt: form.endsAt.value || null,
      maxUses: form.maxUses.value.trim() || null,
      maxUsesPerCustomer: form.maxUsesPerCustomer.value.trim() || 0,
      description: form.description.value.trim(),
    };
    if (!editing) {
      body.code = form.code.value.trim().toUpperCase();
      body.kind = kind;
    }
    const btn = $('#cp-save');
    setBusy(btn, true);
    const res = editing
      ? await api(`/api/v1/admin/coupons/${encodeURIComponent(c.id)}`, { method: 'PATCH', body })
      : await api('/api/v1/admin/coupons', { method: 'POST', body });
    setBusy(btn, false);
    if (!res.ok) return toast(res.error, 'err');
    drawer.close();
    toast(
      editing
        ? `Cupom ${res.data.coupon.code} atualizado.`
        : `Cupom ${res.data.coupon.code} criado.`,
    );
    onSaved();
  });
}

async function renderMercadoPago(root, alive) {
  const res = await api(MP_SETTINGS);
  if (!alive()) return;
  if (!res.ok) {
    root.innerHTML = errorState(res.error, 'mp-retry');
    $('#mp-retry')?.addEventListener('click', () => renderMercadoPago(root, alive));
    return;
  }
  drawMercadoPago(root, res.data, alive);
}

const PIX_ENV = { sandbox: 'Sandbox (teste)', production: 'Produção' };

// Passos para o PIX funcionar, na ordem em que a loja resolve cada um.
function pixSteps(d) {
  const p = d.panel;
  const name = d.providerName;
  const fromPanel = p.accessToken.configured;
  const creds = fromPanel || d.env.accessToken;
  const tested = d.source !== 'none';
  const hook = p.webhookSecret.configured || d.env.webhookSecret;
  const result = p.lastTestResult;
  let testHelp = `Clique em “Testar conexão com ${name}”. O teste não cria cobrança.`;
  if (result === 'ENVIRONMENT_MISMATCH')
    testHelp =
      d.environment === 'production'
        ? `Estas credenciais são de uma conta de teste, mas o ambiente escolhido é Produção. Para testar, mude o ambiente para Sandbox e cole as mesmas credenciais. Para vender, use as credenciais de produção da conta principal da loja.`
        : `Estas credenciais são de produção, mas o ambiente escolhido é Sandbox. Use as credenciais de teste ou mude o ambiente para Produção.`;
  else if (result === 'INVALID_CREDENTIAL')
    testHelp = `O ${name} recusou as credenciais. Copie de novo e salve.`;
  else if (result === 'TEMPORARY_FAILURE' || result === 'COMMUNICATION_ERROR')
    testHelp = `O ${name} não respondeu. Tente o teste de novo em alguns minutos.`;
  else if (result === 'INCOMPLETE') testHelp = 'Falta uma das credenciais. Preencha e salve.';
  return [
    {
      done: !!creds,
      title: 'Credenciais',
      ok:
        d.source === 'env'
          ? `Nas variáveis da hospedagem${fromPanel ? '; as do painel só valem depois de um teste com sucesso' : ''}`
          : `Salvas no painel · ${PIX_ENV[d.environment]}`,
      todo: `Cole as credenciais do ${name} no formulário abaixo e salve.`,
    },
    {
      done: tested,
      title: 'Conexão testada',
      ok:
        d.source === 'panel' && p.validatedAt
          ? `Validada em ${fmtDate(p.validatedAt)}`
          : 'Credenciais das variáveis em uso pelos pagamentos',
      todo: testHelp,
    },
    {
      done: !!hook,
      title: 'Webhook',
      ok: 'Confirmação automática configurada',
      todo: 'Cadastre o webhook no Mercado Pago (Suas integrações › Webhooks, evento Pagamentos) com a URL abaixo e salve a assinatura secreta.',
    },
    {
      done: d.enabled && d.ready,
      title: 'No checkout',
      ok: 'As clientes já podem pagar com Pix',
      todo: d.enabled
        ? d.problem || 'Indisponível até os passos acima ficarem prontos.'
        : 'Desativado. Ative quando os passos acima estiverem prontos.',
    },
  ];
}

function drawMercadoPago(root, d, alive, lastTest) {
  const p = d.panel;
  const name = d.providerName;
  const ready = d.encryptionReady;
  const hasPanel = p.accessToken.configured || p.publicKey.configured;
  const testTone = (r) =>
    r === 'OK' ? 'ok' : r === 'INCOMPLETE' || r === 'TEMPORARY_FAILURE' ? 'warn' : 'danger';
  const envList = MP_FIELDS.map(([k, , label]) => [label, d.env[k]])
    .map(
      ([l, ok]) =>
        `<li><div class="grow"><div class="title">${esc(l)}</div></div><span class="badge ${ok ? 'ok' : ''}">${ok ? 'Configurada' : 'Não configurada'}</span></li>`,
    )
    .join('');

  const steps = pixSteps(d);
  const next = steps.find((x) => !x.done);
  root.innerHTML = `
    ${lastTest ? `<div class="notice ${testTone(lastTest.result) === 'ok' ? 'info' : testTone(lastTest.result) === 'warn' ? 'warn' : 'danger'}" role="status">${icon(lastTest.result === 'OK' ? 'check' : 'alert')}<div><strong>${esc(lastTest.message)}</strong>${lastTest.source === 'panel' ? (lastTest.result === 'OK' ? 'As credenciais do painel passaram a valer para os pagamentos.' : 'Os pagamentos continuam usando a configuração anterior.') : 'Teste feito com as variáveis da hospedagem.'}</div></div>` : ''}
    ${d.panelUndecryptable ? `<div class="notice danger">${icon('alert')}<div><strong>Credenciais do painel ilegíveis</strong>A chave de criptografia do servidor está ausente ou foi trocada. Os pagamentos estão usando as variáveis da hospedagem. Restaure a chave ou salve e teste as credenciais de novo.</div></div>` : ''}
    ${ready ? '' : `<div class="notice warn">${icon('alert')}<div><strong>Criptografia não configurada</strong>Para salvar credenciais aqui, crie a variável MYLLER_SETTINGS_ENCRYPTION_KEY na hospedagem. Enquanto isso, a central é só leitura e os pagamentos usam as variáveis da hospedagem.</div></div>`}
    <section class="panel">
      <div class="panel-head"><div><h2>PIX — ${esc(name)}</h2><p>${next ? `Próximo passo: ${esc(next.title.toLowerCase())}.` : 'Tudo pronto: as clientes já podem pagar por aqui.'} Ambiente escolhido: ${esc(PIX_ENV[d.environment] || d.environment)}${d.ready && d.effectiveEnvironment !== d.environment ? ` (em uso: ${esc(PIX_ENV[d.effectiveEnvironment])})` : ''}.</p></div></div>
      <div class="panel-body">
        <ol class="pix-steps">${steps
          .map(
            (x, i) =>
              `<li class="${x.done ? 'is-done' : x === next ? 'is-next' : ''}"><span class="pix-steps__mark" aria-hidden="true">${x.done ? icon('check') : i + 1}</span><div><strong>${esc(x.title)}</strong><span class="sr-only">${x.done ? ' (pronto)' : ' (pendente)'}</span><p>${esc(x.done ? x.ok : x.todo)}</p></div></li>`,
          )
          .join('')}</ol>
        <div class="pix-webhook">
          <span class="muted small">URL do webhook</span>
          <div class="pix-webhook__row"><code class="mono small" id="pix-hook-url">${esc(d.webhookUrl)}</code><button class="btn btn-ghost btn-sm" type="button" id="pix-copy-hook">Copiar</button></div>
        </div>
        <div class="form-actions"><button class="btn ${next && next.title === 'Conexão testada' ? 'btn-primary' : 'btn-ghost'}" type="button" id="mp-test">${icon('refresh')}Testar conexão com ${esc(name)}</button>
          <button class="btn ${d.enabled ? 'btn-ghost' : 'btn-primary'}" type="button" id="mp-toggle">${d.enabled ? 'Desativar no checkout' : 'Ativar no checkout'}</button></div>
        <p class="hint muted small">Último teste: ${p.lastTestAt ? `${esc(d.testResults[p.lastTestResult] || '—')} em ${esc(fmtDate(p.lastTestAt))}` : 'nunca'}. ${p.updatedAt && hasPanel ? `Última alteração ${esc(fmtDate(p.updatedAt))}${p.updatedBy ? ` por ${esc(p.updatedBy)}` : ''}. ` : ''}Credenciais do painel só passam a valer depois de um teste com sucesso.</p>
      </div>
    </section>
    <section class="panel">
      <div class="panel-head"><div><h2>Credenciais</h2><p>Guardadas cifradas no servidor; nenhum valor secreto é exibido. Para trocar, cole o novo valor; campos vazios mantêm o que já está salvo.</p></div></div>
      <form class="panel-body form-grid" id="mp-form" autocomplete="off">
        <label class="field span-2"><span>Ambiente</span><select class="select" id="mp-env" ${ready ? '' : 'disabled'}>
          <option value="sandbox" ${d.environment === 'sandbox' ? 'selected' : ''}>Sandbox (teste)</option>
          <option value="production" ${d.environment === 'production' ? 'selected' : ''}>Produção (cobranças reais)</option>
        </select><span class="hint muted small">Trocar de ambiente apaga as credenciais do ambiente anterior guardadas aqui.</span></label>
        ${MP_FIELDS.map(([k, slug, label, help]) => {
            const st = p[k];
            return `<div class="field span-2">
            <span>${esc(label)} ${st.configured ? `<span class="badge ok">Configurada</span> <span class="mono small">${esc(st.hint)}</span>` : '<span class="badge">Não configurada</span>'}</span>
            <div style="display:flex;gap:8px;align-items:center">
              <input class="input mono" id="mp-${slug}" type="password" autocomplete="new-password" spellcheck="false" placeholder="${st.configured ? 'Cole um novo valor para substituir' : 'Cole o valor'}" ${ready ? '' : 'disabled'} />
              ${st.configured ? `<button class="btn btn-danger btn-sm" type="button" data-mp-remove="${slug}" data-label="${esc(label)}">Remover</button>` : ''}
            </div>
            <span class="hint muted small">${esc(help)}</span>
          </div>`;
          })
          .join('')}
        ${ready ? '<div class="form-actions span-2"><button class="btn btn-primary" type="submit" id="mp-save">Salvar credenciais</button></div>' : ''}
      </form>
    </section>
    <details class="panel pix-tech">
      <summary class="panel-head"><div><h2>Detalhes técnicos</h2><p>Variáveis da hospedagem e registro de alterações.</p></div></summary>
      <div class="grid-2-even">
      <section class="panel">
        <div class="panel-head"><div><h2>Variáveis da hospedagem</h2><p>Valem enquanto o painel não tiver credenciais testadas.</p></div></div>
        <ul class="list">${envList}</ul>
      </section>
      <section class="panel">
        <div class="panel-head"><div><h2>Registro de alterações</h2><p>Sem valores de credenciais.</p></div></div>
        ${d.audit.length ? `<ul class="list">${d.audit.map((a) => `<li><div class="grow"><div class="title">${esc(a.detail)}</div><div class="cell-sub muted small">${esc(a.actorName || 'Sistema')} · ${esc(fmtDate(a.createdAt))}</div></div></li>`).join('')}</ul>` : stateBox('empty', 'Nenhuma alteração ainda')}
      </section>
    </div>
    </details>`;

  const redraw = (data, test) => {
    if (alive()) drawMercadoPago(root, data, alive, test);
  };
  $('#pix-copy-hook').addEventListener('click', async () => {
    try {
      await globalThis.navigator.clipboard.writeText(d.webhookUrl);
      toast('URL do webhook copiada.');
    } catch {
      toast('Não foi possível copiar. Selecione o endereço e copie.', 'err');
    }
  });
  $('#mp-toggle').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (d.enabled) {
      const ok = await confirmDialog({
        title: `Desativar o ${name} no checkout?`,
        text: 'O site fica sem pagamento por Pix até você ativar de novo. Cobranças já geradas continuam valendo e sendo confirmadas.',
        okLabel: 'Desativar',
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(btn, true);
    const r = await api(MP_SETTINGS, { method: 'PUT', body: { enabled: !d.enabled } });
    setBusy(btn, false);
    if (!r.ok) return toast(r.error, 'err');
    toast(r.data.enabled ? `${name} ativado no checkout.` : `${name} desativado no checkout.`);
    redraw(r.data);
  });
  $('#mp-test').addEventListener('click', async (e) => {
    setBusy(e.currentTarget, true);
    const r = await api(`${MP_SETTINGS}/test`, { method: 'POST' });
    setBusy(e.currentTarget, false);
    if (!r.ok) return toast(r.error, 'err');
    redraw(r.data, r.data.test);
  });
  $('#mp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { environment: $('#mp-env').value };
    MP_FIELDS.forEach(([k, slug]) => {
      const v = $(`#mp-${slug}`).value.trim();
      if (v) body[k] = v;
    });
    if (body.environment === 'production') {
      const ok = await confirmDialog({
        title: `Usar o ${name} em Produção?`,
        text: 'Depois do teste de conexão, os PIX gerados no checkout serão cobranças reais. Faça isso só com autorização do responsável pela conta financeira.',
        okLabel: 'Usar em Produção',
        danger: true,
      });
      if (!ok) return;
      body.confirmProduction = true;
    }
    const btn = $('#mp-save');
    setBusy(btn, true);
    const r = await api(MP_SETTINGS, { method: 'PUT', body });
    setBusy(btn, false);
    MP_FIELDS.forEach(([, slug]) => ($(`#mp-${slug}`).value = ''));
    if (!r.ok) return toast(r.error, 'err');
    toast('Credenciais salvas. Teste a conexão para elas passarem a valer.');
    redraw(r.data);
  });
  $$('[data-mp-remove]', root).forEach((b) =>
    b.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: `Remover ${b.dataset.label}?`,
        text:
          b.dataset.mpRemove === 'webhook-secret'
            ? 'As notificações passam a ser conferidas com o segredo das variáveis da hospedagem, se houver. Sem nenhum, os pagamentos não são confirmados automaticamente.'
            : 'As credenciais do painel deixam de valer e os pagamentos voltam a usar as variáveis da hospedagem. Sem elas, o PIX fica indisponível.',
        okLabel: 'Remover',
        danger: true,
      });
      if (!ok) return;
      const r = await api(`${MP_SETTINGS}/credentials/${b.dataset.mpRemove}`, {
        method: 'DELETE',
      });
      if (!r.ok) return toast(r.error, 'err');
      toast('Credencial removida.');
      redraw(r.data);
    }),
  );
}

async function renderCms(root, alive) {
  const [settings, banners, pages] = await Promise.all([
    api('/api/v1/admin/cms/settings'),
    api('/api/v1/admin/cms/banners'),
    api('/api/v1/admin/cms/pages'),
  ]);
  if (!alive()) return;
  const canWrite = can('categories:write');
  const dis = canWrite ? '' : 'disabled';
  if (!settings.ok && settings.status === 503) {
    root.innerHTML = `<div class="notice warn">${icon('alert')}<div><strong>Conteúdo indisponível</strong>${esc(settings.error)}</div></div>`;
    return;
  }
  const s = settings.data || {};
  const bannerList = banners.ok
    ? banners.data.items.length
      ? `<ul class="list">${banners.data.items
          .map(
            (b) =>
              `<li><img class="thumb" src="${esc(b.imageUrl)}" alt="" style="width:72px;height:44px" loading="lazy" /><div class="grow"><div class="title">${esc(b.title || 'Sem título')}</div><div class="cell-sub">Posição ${num(b.position)}${b.linkUrl ? ` · ${esc(b.linkUrl)}` : ''}</div></div>${b.isActive && b.publishedAt ? '<span class="badge ok">Publicado</span>' : '<span class="badge">Oculto</span>'}${canWrite ? `<button class="btn btn-ghost btn-sm" type="button" data-banner="${esc(b.id)}" data-pub="${b.isActive && b.publishedAt ? '1' : ''}">${b.isActive && b.publishedAt ? 'Ocultar' : 'Publicar'}</button>` : ''}</li>`,
          )
          .join('')}</ul>`
      : stateBox('empty', 'Nenhum banner cadastrado')
    : errorState(banners.error);
  const pageList = pages.ok
    ? pages.data.items.length
      ? `<ul class="list">${pages.data.items
          .map(
            (p) =>
              `<li><div class="grow"><div class="title">${esc(p.title)}</div><div class="cell-sub mono">/${esc(p.slug)} · atualizado ${esc(relTime(p.updatedAt))}</div></div>${p.isPublished ? '<span class="badge ok">Publicada</span>' : '<span class="badge">Rascunho</span>'}<button class="btn btn-ghost btn-sm" type="button" data-page-edit="${esc(p.id)}">${canWrite ? 'Editar' : 'Ver'}</button></li>`,
          )
          .join('')}</ul>`
      : stateBox('empty', 'Nenhuma página institucional')
    : errorState(pages.error);

  root.innerHTML = `
    <section class="panel">
      <div class="panel-head"><div><h2>Informações da loja</h2><p>Exibidas no site público</p></div></div>
      <form class="panel-body form-grid" id="cms-form">
        ${CMS_FIELDS.map(([k, label, type, wide]) => `<label class="field ${wide ? 'span-2' : ''}"><span>${esc(label)}</span><input class="input" name="${k}" type="${type}" value="${esc(s[k] || '')}" ${dis} /></label>`).join('')}
        ${canWrite ? `<div class="form-actions span-2"><button class="btn btn-primary" type="submit" id="cms-save">Salvar informações</button></div>` : ''}
      </form>
    </section>
    <div class="grid-2-even">
      <section class="panel">
        <div class="panel-head"><div><h2>Banners da página inicial</h2></div>${canWrite ? `<button class="btn btn-ghost btn-sm" type="button" id="banner-new">${icon('plus')}Novo banner</button>` : ''}</div>
        ${bannerList}
      </section>
      <section class="panel">
        <div class="panel-head"><div><h2>Páginas institucionais</h2></div>${canWrite ? `<button class="btn btn-ghost btn-sm" type="button" id="page-new">${icon('plus')}Nova página</button>` : ''}</div>
        ${pageList}
      </section>
    </div>`;
  const rerender = () => renderCms(root, alive);
  $('#cms-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {};
    CMS_FIELDS.forEach(([k]) => (body[k] = e.target[k].value.trim() || null));
    const btn = $('#cms-save');
    setBusy(btn, true);
    const res = await api('/api/v1/admin/cms/settings', { method: 'PUT', body });
    setBusy(btn, false);
    if (!res.ok) return toast(res.error, 'err');
    toast('Informações da loja salvas.');
  });
  $$('[data-banner]', root).forEach((b) =>
    b.addEventListener('click', async () => {
      const published = Boolean(b.dataset.pub);
      setBusy(b, true);
      const res = await api(`/api/v1/admin/cms/banners/${encodeURIComponent(b.dataset.banner)}`, {
        method: 'PATCH',
        body: published ? { unpublish: true } : { publish: true },
      });
      setBusy(b, false);
      if (!res.ok) return toast(res.error, 'err');
      toast(published ? 'Banner ocultado.' : 'Banner publicado.');
      rerender();
    }),
  );
  $('#banner-new')?.addEventListener('click', () => {
    drawer.open({
      title: 'Novo banner',
      body: `<form id="banner-form" class="form-grid" novalidate>
        <label class="field span-2"><span>Imagem (URL) *</span><input class="input" name="imageUrl" type="url" required placeholder="https://… ou /assets/…" /></label>
        <label class="field span-2"><span>Título</span><input class="input" name="title" maxlength="255" /></label>
        <label class="field"><span>Link</span><input class="input" name="linkUrl" placeholder="/colecao" /></label>
        <label class="field"><span>Posição</span><input class="input" name="position" type="number" value="0" step="1" /></label>
        <label class="check span-2"><input type="checkbox" name="publish" checked /> Publicar agora</label>
      </form>`,
      foot: `<button class="btn btn-ghost" type="button" data-close-drawer>Cancelar</button><button class="btn btn-primary" type="submit" form="banner-form">Salvar banner</button>`,
    });
    $('#banner-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      if (!f.imageUrl.value.trim()) return fieldError(f.imageUrl, 'Informe a URL da imagem.');
      const res = await api('/api/v1/admin/cms/banners', {
        method: 'POST',
        body: {
          imageUrl: f.imageUrl.value.trim(),
          title: f.title.value.trim() || null,
          linkUrl: f.linkUrl.value.trim() || null,
          position: Number(f.position.value || 0),
          publish: f.publish.checked,
        },
      });
      if (!res.ok) return toast(res.error, 'err');
      toast('Banner salvo.');
      drawer.close();
      rerender();
    });
  });
  const openPage = (page) => {
    const ro = canWrite ? '' : 'disabled';
    drawer.open({
      title: page ? page.title : 'Nova página',
      subtitle: page ? `/${page.slug}` : '',
      body: `<form id="page-form" class="form-grid" novalidate>
        <label class="field"><span>Endereço (slug) *</span><input class="input" name="slug" required pattern="[a-z0-9-]+" placeholder="sobre" value="${esc(page?.slug || '')}" ${ro} /></label>
        <label class="field"><span>Título *</span><input class="input" name="title" required maxlength="255" value="${esc(page?.title || '')}" ${ro} /></label>
        <label class="field span-2"><span>Conteúdo *</span><textarea class="textarea" name="content" rows="12" required ${ro}>${esc(page?.content || '')}</textarea></label>
        <label class="check span-2"><input type="checkbox" name="publish" ${page?.isPublished ? 'checked' : ''} ${ro} /> Publicada</label>
      </form>`,
      foot: canWrite
        ? `<button class="btn btn-ghost" type="button" data-close-drawer>Cancelar</button><button class="btn btn-primary" type="submit" form="page-form">Salvar página</button>`
        : '',
    });
    $('#page-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const slug = f.slug.value.trim();
      if (!/^[a-z0-9-]+$/.test(slug))
        return fieldError(f.slug, 'Use apenas letras minúsculas, números e hífen.');
      if (!f.title.value.trim()) return fieldError(f.title, 'Informe o título.');
      if (!f.content.value.trim()) return fieldError(f.content, 'Informe o conteúdo.');
      const body = { slug, title: f.title.value.trim(), content: f.content.value };
      const res = page
        ? await api(`/api/v1/admin/cms/pages/${encodeURIComponent(page.id)}`, {
            method: 'PATCH',
            body: { ...body, isPublished: f.publish.checked },
          })
        : await api('/api/v1/admin/cms/pages', {
            method: 'POST',
            body: { ...body, publish: f.publish.checked },
          });
      if (!res.ok) return toast(res.error, 'err');
      toast('Página salva.');
      drawer.close();
      rerender();
    });
  };
  $('#page-new')?.addEventListener('click', () => openPage(null));
  $$('[data-page-edit]', root).forEach((b) =>
    b.addEventListener('click', () =>
      openPage(pages.data.items.find((p) => p.id === b.dataset.pageEdit)),
    ),
  );
}

// ---------------------------------------------------------------------------
// Meu perfil
// ---------------------------------------------------------------------------
async function renderProfile(root) {
  root.innerHTML = `<div class="grid-2-even">
    <section class="panel">
      <div class="panel-head"><div><h2>Dados de acesso</h2><p>Perfil: ${esc(ROLE_LABEL[ME.role] || ME.role)}</p></div></div>
      <form class="panel-body form-grid" id="profile-form">
        <label class="field span-2"><span>Nome</span><input class="input" name="name" required minlength="2" maxlength="120" value="${esc(ME.name || '')}" autocomplete="name" /></label>
        <label class="field span-2"><span>E-mail</span><input class="input" name="email" type="email" required maxlength="254" value="${esc(ME.email || '')}" autocomplete="email" /></label>
        <div class="form-actions span-2"><button class="btn btn-primary" type="submit">Salvar perfil</button></div>
      </form>
    </section>
    <section class="panel">
      <div class="panel-head"><div><h2>Alterar senha</h2><p>Mínimo de 12 caracteres. A senha nunca é exibida.</p></div></div>
      <form class="panel-body form-grid" id="password-form">
        <label class="field span-2"><span>Senha atual</span><input class="input" name="currentPassword" type="password" required maxlength="128" autocomplete="current-password" /></label>
        <label class="field"><span>Nova senha</span><input class="input" name="newPassword" type="password" required minlength="12" maxlength="128" autocomplete="new-password" /></label>
        <label class="field"><span>Confirmar nova senha</span><input class="input" name="confirmPassword" type="password" required minlength="12" maxlength="128" autocomplete="new-password" /></label>
        <div class="form-actions span-2"><label class="check" style="margin-right:auto"><input type="checkbox" id="pw-show" /> Mostrar senhas</label><button class="btn btn-primary" type="submit">Atualizar senha</button></div>
      </form>
    </section>
  </div>`;
  $('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    setBusy(btn, true);
    const res = await api('/api/v1/admin/auth/profile', {
      method: 'PATCH',
      body: { name: e.target.name.value.trim(), email: e.target.email.value.trim() },
    });
    setBusy(btn, false);
    if (!res.ok) return toast(res.error, 'err');
    toast('Perfil atualizado.');
    await loadSession();
  });
  $('#pw-show').addEventListener('change', (e) => {
    $$('#password-form input[type=password], #password-form input[data-pw]').forEach((i) => {
      i.dataset.pw = '1';
      i.type = e.target.checked ? 'text' : 'password';
    });
  });
  $('#password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.newPassword.value.length < 12)
      return fieldError(f.newPassword, 'A nova senha precisa ter pelo menos 12 caracteres.');
    if (f.newPassword.value !== f.confirmPassword.value)
      return fieldError(f.confirmPassword, 'A confirmação não confere.');
    const btn = f.querySelector('button[type=submit]');
    setBusy(btn, true);
    const res = await api('/api/v1/admin/auth/password', {
      method: 'POST',
      body: {
        currentPassword: f.currentPassword.value,
        newPassword: f.newPassword.value,
        confirmPassword: f.confirmPassword.value,
      },
    });
    setBusy(btn, false);
    if (!res.ok) return toast(res.error, 'err');
    f.reset();
    toast('Senha atualizada.');
  });
}

// ---------------------------------------------------------------------------
// Inicialização
// ---------------------------------------------------------------------------
async function init() {
  $('#menu-btn').addEventListener('click', () =>
    $('#sidebar').classList.contains('is-open') ? closeMenu() : openMenu(),
  );
  $('#scrim').addEventListener('click', closeMenu);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu();
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-close-drawer]')) drawer.close();
  });
  $('#drawer').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) drawer.close();
  });
  $('#logout-btn').addEventListener('click', async () => {
    await api('/api/v1/admin/auth/logout', { method: 'POST' });
    window.location.replace('/admin/login/');
  });

  const me = await loadSession();
  if (!me) return;
  if (!allowedViews().some((v) => v.perm)) {
    $('#view').innerHTML =
      `<div class="panel">${stateBox('info', 'Acesso restrito', 'Seu perfil não tem permissão para o painel administrativo.')}</div>`;
    return;
  }
  buildNav();
  window.addEventListener('hashchange', navigate);
  await navigate();
  startPaidAlerts();
  if (
    can('orders:read:awaiting-shipping') &&
    currentViewId() !== 'overview' &&
    currentViewId() !== 'shipping'
  ) {
    const r = await api('/api/v1/admin/orders/awaiting-shipping');
    if (r.ok) {
      navCounts.shipping = r.data.items.length;
      buildNav();
    }
  }
}

// ---------------------------------------------------------------------------
// Alerta de pedido novo pago (som, aviso na tela e notificação do navegador)
// ---------------------------------------------------------------------------
const PAID_SEEN_KEY = 'myller_admin_paid_seen';

function paidBeep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    [0, 0.25].forEach((at) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + at);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.2);
      osc.start(ctx.currentTime + at);
      osc.stop(ctx.currentTime + at + 0.22);
    });
  } catch {
    // Sem som disponível: o aviso na tela continua.
  }
}

function refreshTitle() {
  const base = document.title.replace(/^\(\d+\) /, '');
  document.title = `${unseenPaid ? `(${unseenPaid}) ` : ''}${base}`;
}

async function checkPaidOrders() {
  const since = window.localStorage.getItem(PAID_SEEN_KEY);
  const r = await api(
    `/api/v1/admin/orders/paid-feed${since ? `?since=${encodeURIComponent(since)}` : ''}`,
  );
  if (!r.ok) return;
  const { now, items, toHandle } = r.data;
  window.localStorage.setItem(PAID_SEEN_KEY, now);
  if (navCounts.orders !== toHandle) {
    navCounts.orders = toHandle;
    buildNav();
  }
  // Na primeira vez neste computador só marca o ponto de partida (sem alertar pedidos antigos).
  if (!since || !items.length) return;
  if (currentViewId() !== 'orders') unseenPaid += items.length;
  refreshTitle();
  const o = items[0];
  const msg =
    items.length === 1
      ? `Novo pedido pago: ${o.code} · ${o.customerName} · ${money(o.totalCents)}${o.deliveryMethod === 'PICKUP' ? ' · retirada na loja' : ''}`
      : `${items.length} novos pedidos pagos. O último: ${o.code} · ${money(o.totalCents)}`;
  toast(msg, 'ok', 20000);
  paidBeep();
  await systemNotify('MYLLER · novo pedido pago', msg);
  if (currentViewId() === 'orders' || currentViewId() === 'overview') navigate();
}

let alertsWorker = null;

// No Android a notificação só pode sair pelo service worker (new Notification dá erro).
async function systemNotify(title, body) {
  if (!('Notification' in window) || window.Notification.permission !== 'granted') return false;
  try {
    if ('serviceWorker' in window.navigator) {
      alertsWorker = alertsWorker || window.navigator.serviceWorker.register('/admin/alerts-sw.js');
      await alertsWorker;
      const reg = await window.navigator.serviceWorker.ready;
      await reg.showNotification(title, { body, tag: 'myller-paid', renotify: true });
      return true;
    }
    const n = new window.Notification(title, { body, tag: 'myller-paid' });
    n.onclick = () => {
      window.focus();
      location.hash = '#/orders';
      n.close();
    };
    return true;
  } catch {
    alertsWorker = null;
    return false; // O aviso na tela e o som continuam.
  }
}

const ALERT_LABELS = {
  default: 'Ativar alertas de pedido',
  granted: 'Alertas ligados',
  denied: 'Alertas bloqueados',
  unsupported: 'Alertas só nesta tela',
};

function alertState() {
  return 'Notification' in window ? window.Notification.permission : 'unsupported';
}

function drawNotifyButton() {
  const btn = $('#notify-btn');
  if (!btn) return;
  const state = alertState();
  btn.dataset.state = state;
  btn.innerHTML = `${icon('bell')}<span>${esc(ALERT_LABELS[state])}</span>`;
}

async function onNotifyClick() {
  const before = alertState();
  if (before === 'default') await window.Notification.requestPermission();
  drawNotifyButton();
  const state = alertState();
  if (state === 'granted') {
    paidBeep();
    const shown = await systemNotify('MYLLER', 'Alertas ligados. Avisamos quando um pedido for pago.');
    toast(
      shown
        ? 'Alertas ligados. Enviamos um aviso de teste: deixe o painel aberto para receber.'
        : 'Este navegador não mostrou o aviso do sistema. O alerta continua aparecendo no painel.',
      shown ? 'ok' : 'warn',
    );
  } else if (state === 'denied') {
    toast(
      'O navegador bloqueou os alertas. Toque no cadeado ao lado do endereço e permita Notificações.',
      'warn',
      10000,
    );
  } else if (state === 'unsupported') {
    toast(
      'Este navegador não envia notificações. Com o painel aberto, o aviso e o som aparecem aqui.',
      'info',
      10000,
    );
  } else {
    toast('Alertas ainda desligados. Toque de novo e escolha Permitir.', 'info');
  }
}

function notifyButton() {
  const logout = $('#logout-btn');
  if (!logout || $('#notify-btn')) return;
  const btn = document.createElement('button');
  btn.className = 'nav-item';
  btn.id = 'notify-btn';
  btn.type = 'button';
  btn.addEventListener('click', onNotifyClick);
  logout.before(btn);
  drawNotifyButton();
}

function startPaidAlerts() {
  if (!can('orders:read')) return;
  notifyButton();
  checkPaidOrders();
  window.setInterval(() => {
    if (!document.hidden) checkPaidOrders();
  }, 45000);
  // Aba em segundo plano: confere com menos frequência e logo ao voltar.
  window.setInterval(() => {
    if (document.hidden) checkPaidOrders();
  }, 120000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkPaidOrders();
  });
}

init();
