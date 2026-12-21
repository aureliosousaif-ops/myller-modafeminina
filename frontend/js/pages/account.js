const API = '';

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => null);
  return { res, data };
}

function showMsg(id, text, ok = false) {
  const el = document.getElementById(id);
  if (!el) return;
  el.style.display = text ? 'block' : 'none';
  el.style.background = ok ? 'rgba(40,92,128,.18)' : 'rgba(180,60,60,.15)';
  el.style.border = '1px solid ' + (ok ? 'rgba(168,213,234,.25)' : 'rgba(255,120,120,.25)');
  el.style.color = '#DCE8EF';
  el.style.padding = '10px 12px';
  el.style.borderRadius = '10px';
  el.style.margin = '10px 0';
  el.textContent = text || '';
}

function togglePass(btnId, inputId) {
  const btn = document.getElementById(btnId);
  const inp = document.getElementById(inputId);
  if (!btn || !inp) return;
  btn.addEventListener('click', () => {
    inp.type = inp.type === 'password' ? 'text' : 'password';
    const shown = inp.type !== 'password';
    btn.textContent = shown ? 'Ocultar' : 'Mostrar';
    btn.setAttribute('aria-pressed', String(shown));
  });
}

// Destino depois de entrar: só caminhos deste site (evita redirecionar para fora).
function safeNext(fallback = '/conta/') {
  const raw = new globalThis.URLSearchParams(globalThis.location.search).get('next') || '';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return fallback;
  return raw;
}

// Leva o ?next= junto quando a cliente troca entre Entrar e Criar conta.
function keepNextOnLinks() {
  const raw = new globalThis.URLSearchParams(globalThis.location.search).get('next');
  if (!raw) return;
  const next = safeNext('');
  if (!next) return;
  document.querySelectorAll('a[data-keep-next]').forEach((a) => {
    const url = new globalThis.URL(a.getAttribute('href'), globalThis.location.origin);
    url.searchParams.set('next', next);
    a.setAttribute('href', url.pathname + url.search);
  });
}

function setBusy(btn, busy, label) {
  if (!btn) return;
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.disabled = busy;
  btn.textContent = busy ? label : btn.dataset.label;
}

function leadForNext(next) {
  const lead = document.getElementById('loginLead');
  if (lead && next.startsWith('/checkout')) lead.textContent = 'Entre ou crie sua conta para finalizar a compra.';
}

async function requireCustomer(redirect = '/conta/login/') {
  const { res, data } = await api('/api/v1/store/auth/me');
  if (!res.ok || !data?.success) {
    window.location.replace(redirect);
    return null;
  }
  return data.data.customer;
}

function fmtMoney(c) {
  return (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
function fmtDate(v) {
  if (!v) return '-';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString('pt-BR');
}

async function initLogin() {
  const form = document.getElementById('loginForm');
  if (!form) return;
  togglePass('togglePass', 'password');
  keepNextOnLinks();
  const next = safeNext();
  leadForNext(next);
  const me = await api('/api/v1/store/auth/me');
  if (me.res.ok && me.data?.success) { location.replace(next); return; }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showMsg('msg', '');
    const email = document.getElementById('email').value.trim();
    const password = document.getElementById('password').value;
    if (!email || !password) { showMsg('msg', 'Informe e-mail e senha.'); return; }
    const submit = document.getElementById('loginSubmit');
    setBusy(submit, true, 'Entrando…');
    const { res, data } = await api('/api/v1/store/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    if (!res.ok || !data?.success) { setBusy(submit, false); showMsg('msg', data?.error?.message || 'Não foi possível entrar.'); return; }
    location.replace(next);
  });
}

async function initRegister() {
  const form = document.getElementById('registerForm');
  if (!form) return;
  togglePass('togglePass', 'password');
  togglePass('togglePass2', 'confirmPassword');
  keepNextOnLinks();
  const next = safeNext();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    showMsg('msg', '');
    const fullName = document.getElementById('fullName').value.trim();
    const email = document.getElementById('email').value.trim();
    const password = document.getElementById('password').value;
    const confirmPassword = document.getElementById('confirmPassword').value;
    if (password !== confirmPassword) { showMsg('msg', 'A confirmação de senha não confere.'); return; }
    if (!fullName || !email) { showMsg('msg', 'Informe nome e e-mail.'); return; }
    if (password.length < 8) { showMsg('msg', 'A senha deve ter no mínimo 8 caracteres.'); return; }
    const submit = document.getElementById('registerSubmit');
    setBusy(submit, true, 'Criando conta…');
    const { res, data } = await api('/api/v1/store/auth/register', { method: 'POST', body: JSON.stringify({ fullName, email, password, confirmPassword }) });
    if (!res.ok || !data?.success) { setBusy(submit, false); showMsg('msg', data?.error?.message || 'Não foi possível criar a conta.'); return; }
    showMsg('msg', 'Conta criada com sucesso. Redirecionando…', true);
    setTimeout(() => location.replace(next), 700);
  });
}

async function initProfile() {
  const wrap = document.getElementById('profileWrap');
  if (!wrap) return;
  const customer = await requireCustomer();
  if (!customer) return;
  document.getElementById('fullName').value = customer.fullName || '';
  document.getElementById('email').value = customer.email || '';
  document.getElementById('phone').value = customer.phone || '';
  const first = String(customer.fullName || '').trim().split(/\s+/)[0] || 'Cliente';
  document.getElementById('helloName').textContent = `Olá, ${first}`;
  document.getElementById('avatar').textContent = initials(customer.fullName || customer.email);
  document.getElementById('heroEmail').textContent = customer.email || '';
  const since = customer.createdAt ? new Date(customer.createdAt) : null;
  if (since && !Number.isNaN(since.getTime())) {
    document.getElementById('heroSince').textContent = `Cliente desde ${since.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}`;
  }
  wrap.setAttribute('aria-busy', 'false');
  loadProfileSummary();
  togglePass('toggleCur', 'currentPassword');
  togglePass('toggleNew', 'newPassword');
  togglePass('toggleNew2', 'confirmNewPassword');

  document.getElementById('profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showMsg('msg', '');
    const body = { fullName: document.getElementById('fullName').value.trim(), email: document.getElementById('email').value.trim(), phone: document.getElementById('phone').value.trim() };
    const { res, data } = await api('/api/v1/store/auth/profile', { method: 'PATCH', body: JSON.stringify(body) });
    showMsg('msg', res.ok && data?.success ? 'Dados atualizados.' : (data?.error?.message || 'Erro ao salvar.'), !!(res.ok && data?.success));
  });

  document.getElementById('passwordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showMsg('msgPass', '');
    const body = { currentPassword: document.getElementById('currentPassword').value, newPassword: document.getElementById('newPassword').value, confirmPassword: document.getElementById('confirmNewPassword').value };
    const { res, data } = await api('/api/v1/store/auth/password', { method: 'POST', body: JSON.stringify(body) });
    showMsg('msgPass', res.ok && data?.success ? 'Senha alterada.' : (data?.error?.message || 'Erro ao alterar senha.'), !!(res.ok && data?.success));
    if (res.ok && data?.success) e.target.reset();
  });

  document.getElementById('logoutBtn')?.addEventListener('click', async () => {
    await api('/api/v1/store/auth/logout', { method: 'POST', body: '{}' });
    location.replace('/');
  });
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'M';
  const a = parts[0][0] || '';
  const b = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (a + b).toUpperCase();
}

// Situação do pedido para a cliente: igual aos atalhos das grandes lojas.
const ORDER_GROUPS = {
  pagar: { label: 'A pagar', status: ['AWAITING_SHIPPING', 'PENDING', 'DRAFT', 'PAYMENT_REVIEW'] },
  preparo: { label: 'Em preparação', status: ['PAID', 'CONFIRMED', 'PICKING'] },
  enviado: { label: 'A caminho', status: ['SHIPPED'] },
  entregue: { label: 'Entregues', status: ['DELIVERED'] },
  cancelado: { label: 'Cancelados', status: ['CANCELED'] },
};

function orderGroup(order) {
  return Object.keys(ORDER_GROUPS).find((k) => ORDER_GROUPS[k].status.includes(order.status)) || '';
}

function thumbsHtml(preview) {
  return (preview || []).slice(0, 3).map((it) => (it.imageUrl
    ? `<img src="${esc(it.imageUrl)}" alt="" loading="lazy" />`
    : '<span aria-hidden="true"></span>')).join('');
}

async function loadProfileSummary() {
  const [orders, favs, addrs] = await Promise.all([
    api('/api/v1/store/me/orders'),
    api('/api/v1/store/me/favorites'),
    api('/api/v1/store/me/addresses'),
  ]);
  const list = orders.res.ok && orders.data?.success ? orders.data.data.items || [] : [];
  const counts = {};
  list.forEach((o) => { const g = orderGroup(o); counts[g] = (counts[g] || 0) + 1; });
  document.querySelectorAll('[data-count]').forEach((a) => {
    const n = counts[a.dataset.count] || 0;
    const badge = a.querySelector('.order-shortcuts__badge');
    badge.hidden = !n;
    badge.textContent = n > 99 ? '99+' : String(n);
    a.setAttribute('aria-label', `${ORDER_GROUPS[a.dataset.count].label}: ${n} ${n === 1 ? 'pedido' : 'pedidos'}`);
  });
  const last = list[0];
  const box = document.getElementById('lastOrder');
  if (last) {
    const total = last.totalCents == null ? 'Aguardando frete' : fmtMoney(last.totalCents);
    const qty = Number(last.itemsCount) || 0;
    box.innerHTML = `<div class="last-order__thumbs">${thumbsHtml(last.preview)}</div>`
      + `<div class="last-order__body"><small class="last-order__label">Último pedido</small><strong>${esc(last.code || '')}</strong>`
      + `<span>${esc(new Date(last.createdAt).toLocaleDateString('pt-BR'))} · ${qty} ${qty === 1 ? 'peça' : 'peças'} · ${esc(total)}</span>`
      + `<span class="last-order__status">${esc(last.statusLabel || last.status)}</span></div>`
      + '<a class="profile-more" href="/conta/pedidos/">Acompanhar <span aria-hidden="true">›</span></a>';
    box.hidden = false;
  } else {
    box.innerHTML = '<div class="last-order__body"><span>Você ainda não fez pedidos.</span></div><a class="profile-more" href="/">Ver a loja <span aria-hidden="true">›</span></a>';
    box.hidden = false;
  }
  const favN = favs.res.ok && favs.data?.success ? (favs.data.data.keys || []).length : null;
  if (favN !== null) document.getElementById('favCount').textContent = favN ? `${favN} ${favN === 1 ? 'peça salva' : 'peças salvas'}` : 'Nenhuma peça salva ainda';
  const addrN = addrs.res.ok && addrs.data?.success ? (addrs.data.data.items || []).length : null;
  if (addrN !== null) document.getElementById('addrCount').textContent = addrN ? `${addrN} ${addrN === 1 ? 'endereço' : 'endereços'}` : 'Nenhum endereço salvo';
}

function orderFiltersHtml(items, active) {
  const tabs = [['', 'Todos', items.length], ...Object.entries(ORDER_GROUPS).map(([k, g]) => [k, g.label, items.filter((o) => orderGroup(o) === k).length])];
  return `<nav class="order-filters" aria-label="Filtrar pedidos">${tabs
    .filter(([k, , n]) => !k || n || k === active)
    .map(([k, label, n]) => `<a href="/conta/pedidos/${k ? `?filtro=${k}` : ''}"${k === active ? ' aria-current="true"' : ''}>${esc(label)} (${n})</a>`)
    .join('')}</nav>`;
}

const PAY_LABELS = { PENDING: 'Aguardando pagamento', PAID: 'Pago', FAILED: 'Pagamento não aprovado', EXPIRED: 'PIX expirado', REFUNDED: 'Estornado', CANCELED: 'Pagamento cancelado' };

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function fmtDay(iso) {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR');
}

function deliveryHtml(dl) {
  if (dl?.pickup) {
    const p = dl.pickup;
    const rows = [`<div><dt>Retirada na loja</dt><dd>${esc(p.address)}</dd></div>`];
    if (p.hours) rows.push(`<div><dt>Horário</dt><dd>${esc(p.hours)}</dd></div>`);
    if (p.notes) rows.push(`<div><dt>Observação</dt><dd>${esc(p.notes)}</dd></div>`);
    if (dl.statusLabel) rows.push(`<div><dt>Situação</dt><dd>${esc(dl.statusLabel)}</dd></div>`);
    if (dl.deliveredAt) rows.push(`<div><dt>Retirado em</dt><dd>${esc(fmtDate(dl.deliveredAt))}</dd></div>`);
    return `<h3 style="margin:18px 0 0;font-size:1rem">Retirada</h3><dl class="order-delivery">${rows.join('')}</dl>`;
  }
  if (!dl || (!dl.carrierLabel && !dl.trackingCode && !(dl.events || []).length && !dl.service)) return '';
  const rows = [];
  if (dl.carrierLabel) rows.push(`<div><dt>Transportadora</dt><dd>${esc(dl.carrierLabel)}${dl.service ? ` · ${esc(dl.service)}` : ''}</dd></div>`);
  if (dl.trackingCode) {
    const link = dl.trackingPage ? ` <a href="${esc(dl.trackingPage)}" target="_blank" rel="noopener noreferrer" style="color:#A8D5EA">Rastrear no site da transportadora</a>` : '';
    rows.push(`<div><dt>Código de rastreio</dt><dd><code>${esc(dl.trackingCode)}</code>${link}</dd></div>`);
  }
  if (dl.statusLabel) rows.push(`<div><dt>Situação</dt><dd>${esc(dl.statusLabel)}</dd></div>`);
  if (dl.postedAt) rows.push(`<div><dt>Postado em</dt><dd>${esc(fmtDate(dl.postedAt))}</dd></div>`);
  if (dl.deliveredAt) rows.push(`<div><dt>Entregue em</dt><dd>${esc(fmtDate(dl.deliveredAt))}</dd></div>`);
  else if (dl.estimatedDeliveryDate) rows.push(`<div><dt>Previsão de entrega</dt><dd>${esc(fmtDay(dl.estimatedDeliveryDate))}${dl.late ? ' <span class="order-late">(prazo passou; estamos acompanhando)</span>' : ''}</dd></div>`);
  else if (dl.deliveryDays && (dl.deliveryDays.min || dl.deliveryDays.max)) {
    const lo = dl.deliveryDays.min || dl.deliveryDays.max;
    const hi = dl.deliveryDays.max || dl.deliveryDays.min;
    rows.push(`<div><dt>Prazo estimado</dt><dd>${lo === hi ? `${hi}` : `${lo} a ${hi}`} dias após a postagem</dd></div>`);
  }
  if (dl.lastUpdate) rows.push(`<div><dt>Última atualização</dt><dd>${esc(fmtDate(dl.lastUpdate))}</dd></div>`);
  const events = (dl.events || []).length
    ? `<h3 style="margin:18px 0 0;font-size:1rem">Movimentações da entrega</h3><ol class="order-timeline">${dl.events.map((e) => `<li class="${e.status === 'DELIVERED' ? 'ok' : e.status === 'DELIVERY_FAILED' || e.status === 'RETURNED' ? 'warn' : ''}"><time datetime="${esc(e.at)}">${esc(fmtDate(e.at))}${e.location ? ` · ${esc(e.location)}` : ''}</time>${esc(e.label)}${e.description ? `<span class="order-event-note">${esc(e.description)}</span>` : ''}</li>`).join('')}</ol>`
    : '';
  return `<h3 style="margin:18px 0 0;font-size:1rem">Entrega</h3>${rows.length ? `<dl class="order-delivery">${rows.join('')}</dl>` : ''}${events}`;
}

function orderTrackingHtml(ord) {
  const prog = ord.progress || { steps: [], current: -1 };
  let steps;
  if (prog.canceled) steps = '<p class="order-canceled">Pedido cancelado</p>';
  else {
    const note = prog.awaitingPayment ? '<p class="order-waiting">O acompanhamento começa quando o pagamento for aprovado.</p>' : '';
    steps = `${note}<ol class="order-steps" aria-label="Andamento do pedido">${(prog.steps || []).map((label, i) => {
      const cls = i < prog.current ? 'is-done' : i === prog.current ? 'is-now' : '';
      const sr = i < prog.current ? ' (concluído)' : i === prog.current ? ' (etapa atual)' : '';
      return `<li class="${cls}"${i === prog.current ? ' aria-current="step"' : ''}>${esc(label)}<span class="sr-only">${sr}</span></li>`;
    }).join('')}</ol>`;
  }
  const timeline = (ord.timeline || []).length
    ? `<h3 style="margin:18px 0 0;font-size:1rem">Histórico do pedido</h3><ol class="order-timeline">${ord.timeline.map((e) => `<li class="${esc(e.tone || '')}"><time datetime="${esc(e.at)}">${esc(fmtDate(e.at))}</time>${esc(e.label)}</li>`).join('')}</ol>`
    : '';
  const items = (ord.items || []).map((it) => `<div>${esc(it.productName || 'Produto')} (${esc(it.size || '-')}) x${Number(it.quantity) || 0} — ${fmtMoney(it.lineTotalCents)}</div>`).join('');
  const discount = ord.discountCents ? ` · Desconto: −${fmtMoney(ord.discountCents)}` : '';
  const shipping = ord.shippingCents === null || ord.shippingCents === undefined ? 'a calcular' : fmtMoney(ord.shippingCents);
  return `${steps}${deliveryHtml(ord.delivery)}${timeline}<h3 style="margin:18px 0 0;font-size:1rem">Itens</h3><div class="order-items">${items}</div><p class="checkout-muted" style="margin:10px 0 0">Subtotal: ${fmtMoney(ord.subtotalCents)} · Frete: ${shipping}${discount}</p>`;
}

async function initOrders() {
  const list = document.getElementById('ordersList');
  if (!list) return;
  const customer = await requireCustomer('/conta/login/?next=%2Fconta%2Fpedidos%2F');
  if (!customer) return;
  const { res, data } = await api('/api/v1/store/me/orders');
  if (!res.ok || !data?.success) { list.innerHTML = '<p class="checkout-muted">Não foi possível carregar seus pedidos.</p>'; return; }
  const all = data.data.items || [];
  if (!all.length) { list.innerHTML = '<p class="acc-empty">Você ainda não tem pedidos. <a href="/" style="color:#A8D5EA">Ver a loja</a></p>'; return; }
  const wanted = new globalThis.URLSearchParams(globalThis.location.search).get('filtro') || '';
  const active = ORDER_GROUPS[wanted] ? wanted : '';
  const items = active ? all.filter((o) => orderGroup(o) === active) : all;
  const empty = items.length ? '' : `<p class="acc-empty">Nenhum pedido em “${esc(ORDER_GROUPS[active].label)}”.</p>`;
  list.innerHTML = orderFiltersHtml(all, active) + empty + items.map((o) => {
    const total = o.totalCents === null || o.totalCents === undefined ? 'Aguardando frete' : fmtMoney(o.totalCents);
    const pay = o.status === 'CANCELED' ? '' : ` · ${esc(PAY_LABELS[o.paymentStatus] || o.paymentStatus || '')}`;
    return `<article class="account-card"><div class="order-head"><div class="last-order__thumbs">${thumbsHtml(o.preview)}</div><div style="flex:1;min-width:170px"><strong>Pedido ${esc(o.code || String(o.id).slice(0, 8))}</strong><div class="checkout-muted">${esc(fmtDate(o.createdAt))}</div></div><div style="text-align:right"><strong>${esc(total)}</strong><div><span class="order-status">${esc(o.statusLabel || o.status)}</span><span class="checkout-muted">${pay}</span></div></div></div><details style="margin-top:10px"><summary style="cursor:pointer;color:#A8D5EA">Acompanhar pedido</summary><div data-order-detail="${esc(o.id)}" style="margin-top:10px">Carregando…</div></details></article>`;
  }).join('');
  list.querySelectorAll('details').forEach((d) => {
    d.addEventListener('toggle', async () => {
      if (!d.open) return;
      const box = d.querySelector('[data-order-detail]');
      const id = box?.dataset.orderDetail;
      if (!id || box.dataset.loaded) return;
      const r = await api(`/api/v1/store/me/orders/${encodeURIComponent(id)}`);
      if (!r.res.ok || !r.data?.success) { box.textContent = 'Não foi possível carregar o pedido.'; return; }
      box.dataset.loaded = '1';
      box.innerHTML = orderTrackingHtml(r.data.data.order);
    });
  });
}

async function initAddresses() {
  const wrap = document.getElementById('addressesWrap');
  if (!wrap) return;
  const customer = await requireCustomer();
  if (!customer) return;
  const list = document.getElementById('addressList');
  async function load() {
    const { res, data } = await api('/api/v1/store/me/addresses');
    if (!res.ok || !data?.success) { list.innerHTML = '<p class="checkout-muted">Erro ao carregar endereços.</p>'; return; }
    const items = data.data.items || [];
    list.innerHTML = items.length ? items.map((a) => `<article class="account-card"><div style="display:flex;justify-content:space-between;gap:10px"><div><strong>${a.label || 'Endereço'}</strong> ${a.isDefault ? '<span style="color:#D5B85A">(padrão)</span>' : ''}<div class="checkout-muted">${a.street || ''}, ${a.number || ''} ${a.complement || ''}<br>${a.district || ''} - ${a.city || ''}/${a.state || ''} • CEP ${a.cep || ''}</div></div><div style="display:flex;gap:8px;align-items:flex-start"><button class="btn btn--ghost" data-del-address="${a.id}">Excluir</button></div></div></article>`).join('') : '<p class="checkout-muted">Nenhum endereço cadastrado.</p>';
    list.querySelectorAll('[data-del-address]').forEach((btn) => btn.addEventListener('click', async () => {
      if (!confirm('Excluir este endereço?')) return;
      const r = await api(`/api/v1/store/me/addresses/${btn.dataset.delAddress}`, { method: 'DELETE' });
      if (!r.res.ok || !r.data?.success) { showMsg('msgAddr', r.data?.error?.message || 'Erro ao excluir.'); return; }
      load();
    }));
  }
  document.getElementById('addressForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showMsg('msgAddr', '');
    const body = {
      label: document.getElementById('label').value,
      recipientName: document.getElementById('recipientName').value,
      phone: document.getElementById('addrPhone').value,
      cep: document.getElementById('cep').value,
      street: document.getElementById('street').value,
      number: document.getElementById('number').value,
      complement: document.getElementById('complement').value,
      district: document.getElementById('district').value,
      city: document.getElementById('city').value,
      state: document.getElementById('state').value,
      isDefault: document.getElementById('isDefault').checked,
    };
    const { res, data } = await api('/api/v1/store/me/addresses', { method: 'POST', body: JSON.stringify(body) });
    if (!res.ok || !data?.success) { showMsg('msgAddr', data?.error?.message || 'Erro ao salvar endereço.'); return; }
    e.target.reset();
    showMsg('msgAddr', 'Endereço salvo.', true);
    load();
  });
  load();
}

document.addEventListener('DOMContentLoaded', () => {
  initLogin();
  initRegister();
  initProfile();
  initOrders();
  initAddresses();
});
