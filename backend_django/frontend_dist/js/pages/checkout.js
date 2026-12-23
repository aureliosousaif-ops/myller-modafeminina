import { fetchCatalog } from '../modules/catalog-api.js?v=7f89536cdc';
import { sizeText } from '../modules/catalog.js?v=8cf8d0588b';

const CART_KEY = 'myller_cart_v1';
let currentOrder = null;
// Nome, foto e preço de referência vêm do catálogo da API; o total final é sempre do servidor.
let catalogById = new Map();
const API = '';

function $(id) { return document.getElementById(id); }
function esc(v) { return String(v ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;"); }
function money(cents) { return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((Number(cents)||0)/100); }

function readCart() {
  try {
    const raw = localStorage.getItem(CART_KEY);
    const items = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(items)) return [];
    return items.filter((i) => i && typeof i.id === 'string' && typeof i.size === 'string' && Number.isInteger(i.qty) && i.qty > 0)
      .map((i) => ({ id: i.id, size: i.size, qty: Math.min(99, i.qty) }));
  } catch { return []; }
}

function clearCart() {
  try { localStorage.removeItem(CART_KEY); } catch { /* ignore */ }
}

function cartToOrderItems(cart) {
  return cart.map((i) => ({ externalKey: i.id, size: i.size, quantity: i.qty }));
}

async function api(path, options = {}) {
  const res = await fetch(API + path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => null);
  return { res, data };
}

function showNotice(msg, type='') {
  const el = $('checkout-notice');
  el.className = 'checkout-notice ' + (type || '');
  el.textContent = msg;
  el.style.display = msg ? 'block' : 'none';
  if (msg && type === 'error') el.scrollIntoView({ block: 'center' }); // o botão fica longe do aviso
}

/* ---------- Etapas: dados, pagamento, confirmado (uma tela por vez) ---------- */
const STEPS = { form: 'checkout-form', pay: 'pay-step', done: 'done-step' };
const STEP_TITLE = { form: 'form-title', pay: 'pay-title', done: 'done-title' };

function setStep(step) {
  if (document.body.dataset.step === step) return;
  document.body.dataset.step = step;
  const order = Object.keys(STEPS);
  order.forEach((k) => { $(STEPS[k]).hidden = k !== step; });
  $('ck-steps').querySelectorAll('li').forEach((li) => {
    const current = li.dataset.step === step;
    li.classList.toggle('is-done', order.indexOf(li.dataset.step) < order.indexOf(step) || (current && step === 'done'));
    if (current) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  $(STEP_TITLE[step]).focus({ preventScroll: true });
  globalThis.scrollTo(0, 0);
}

function getFormData() {
  const form = $('checkout-form');
  const fd = new globalThis.FormData(form);
  return {
    customer: {
      fullName: String(fd.get('fullName') || '').trim(),
      email: String(fd.get('email') || '').trim(),
      phone: String(fd.get('phone') || '').trim(),
    },
    shippingAddress: {
      cep: String(fd.get('cep') || '').trim(),
      street: String(fd.get('street') || '').trim(),
      number: String(fd.get('number') || '').trim(),
      complement: String(fd.get('complement') || '').trim(),
      district: String(fd.get('district') || '').trim(),
      city: String(fd.get('city') || '').trim(),
      state: String(fd.get('state') || '').trim().toUpperCase(),
    },
    paymentMethodPreference: String(fd.get('paymentMethodPreference') || 'PIX'),
  };
}

/* ---------- Retirada na loja física (sem frete) ---------- */
let pickupInfo = null; // { address, hours, notes } quando a loja oferece retirada

function isPickup() {
  return !!pickupInfo && document.querySelector('input[name="deliveryMethod"]:checked')?.value === 'PICKUP';
}

function applyDeliveryMethod() {
  const pickup = isPickup();
  const block = $('ship-block');
  block.hidden = pickup;
  // Campos escondidos ficam desligados: não são exigidos nem enviados.
  block.querySelectorAll('input, select, button').forEach((el) => { el.disabled = pickup; });
  const info = $('pickup-info');
  info.hidden = !pickup;
  if (pickup) {
    info.innerHTML = `<strong>Retire na loja</strong><span>${esc(pickupInfo.address)}</span>`
      + (pickupInfo.hours ? `<span>Horário: ${esc(pickupInfo.hours)}</span>` : '')
      + (pickupInfo.notes ? `<small class="checkout-muted">${esc(pickupInfo.notes)}</small>` : '')
      + '<small class="checkout-muted">Avisamos pelo WhatsApp quando a peça estiver separada. Leve o código do pedido.</small>';
  } else if (!shippingQuote) {
    fetchShippingQuote(); // voltou para a entrega: calcula o frete do CEP já digitado
  }
  renderAsideTotals();
}

async function setupDelivery() {
  let data = null;
  try {
    ({ data } = await api('/api/v1/checkout/config'));
  } catch {
    data = null;
  }
  const p = data?.data?.pickup;
  if (!p?.available) return;
  pickupInfo = { address: p.address || '', hours: p.hours || '', notes: p.notes || '' };
  $('delivery-choice').hidden = false;
  document.querySelectorAll('input[name="deliveryMethod"]').forEach((r) => r.addEventListener('change', applyDeliveryMethod));
  applyDeliveryMethod();
}

function renderCart() {
  const cart = readCart();
  const summary = $('cart-summary');
  if (!cart.length) {
    summary.innerHTML = '<p class="checkout-muted">Sua sacola está vazia. <a href="/">Voltar para a loja</a>.</p>';
    renderAsideTotals();
    return cart;
  }
  summary.innerHTML = cart.map((i) => {
    const p = catalogById.get(i.id);
    const thumb = p?.image ? `<img src="${esc(p.image)}" alt="" width="48" height="64" loading="lazy" decoding="async" class="cart-line__img">` : '<span class="cart-line__img"></span>';
    const price = p ? money(Math.round(p.pricePix * 100) * i.qty) : '';
    return `
    <div class="cart-line">${thumb}
      <div><strong>${esc(p?.name || i.id)}</strong><small>${esc(sizeText(i.size))}, ${i.qty} ${i.qty === 1 ? 'peça' : 'peças'}</small></div>
      <div class="cart-line__price">${price}</div>
    </div>`;
  }).join('');
  renderAsideTotals();
  return cart;
}

const LOGIN_URL = '/conta/login/?next=' + encodeURIComponent('/checkout/');
let account = null;
let appliedCoupon = null; // { code, discountCents, subtotalCents }

function goToLogin() { globalThis.location.replace(LOGIN_URL); }

async function requireAccount() {
  const { res, data } = await api('/api/v1/store/auth/me');
  if (!res.ok || !data?.success) { goToLogin(); return null; }
  return data.data.customer;
}

function fillFromAccount(customer) {
  const form = $('checkout-form');
  const set = (name, value) => { const el = form.elements.namedItem(name); if (el && !el.value && value) el.value = value; };
  set('fullName', customer.fullName);
  set('phone', customer.phone);
  const email = form.elements.namedItem('email');
  if (email) email.value = customer.email || '';
  $('checkout-account').hidden = false;
  // A loja já conhece a cliente: mostra os dados prontos e só abre os campos se faltar algo ou ela quiser mudar.
  const value = (name) => form.elements.namedItem(name)?.value.trim() || '';
  const known = !!value('fullName') && !!value('phone');
  $('contact-view').hidden = !known;
  $('contact-fields').hidden = known;
  $('contact-name').textContent = value('fullName');
  $('contact-phone').textContent = formatPhone(value('phone'));
  $('contact-email').textContent = value('email');
}

function formatPhone(value) {
  const d = value.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  return /^\d{10,11}$/.test(d) ? `(${d.slice(0, 2)}) ${d.slice(2, -4)}-${d.slice(-4)}` : value;
}

function openContactFields() {
  $('contact-view').hidden = true;
  $('contact-fields').hidden = false;
}

/* ---------- Erros embaixo de cada campo ---------- */
const FIELD_ERRORS = {
  fullName: 'Digite o seu nome completo.',
  phone: 'Digite o telefone com DDD.',
  cep: 'Digite o CEP com 8 números.',
  street: 'Digite o nome da rua.',
  number: 'Digite o número.',
  district: 'Digite o bairro.',
  city: 'Digite a cidade.',
  state: 'Use a sigla do estado, como TO.',
};

function setFieldError(el, message) {
  const label = el.closest('label');
  let note = label.querySelector('.ck-err');
  if (!message) {
    el.removeAttribute('aria-invalid');
    note?.remove();
    return;
  }
  el.setAttribute('aria-invalid', 'true');
  if (!note) {
    note = document.createElement('small');
    note.className = 'ck-err';
    el.after(note);
  }
  note.textContent = message;
}

function validateForm() {
  let first = null;
  // CEP preenchido pelo navegador pode não avisar a página: garante o endereço à vista.
  if ($('checkout-form').elements.namedItem('cep').value.replace(/\D/g, '').length === 8) showAddressFields();
  Object.entries(FIELD_ERRORS).forEach(([name, message]) => {
    const el = $('checkout-form').elements.namedItem(name);
    // Campo de endereço ainda escondido: o que falta é o CEP.
    const waiting = !!el.closest('#address-fields[hidden]');
    const bad = el.willValidate && !waiting && (!el.checkValidity() || !el.value.trim());
    setFieldError(el, bad ? message : '');
    if (bad && !first) first = el;
  });
  if (!first) return true;
  if (first.closest('#contact-fields')) openContactFields();
  first.focus({ preventScroll: true });
  first.closest('label').scrollIntoView({ block: 'center' });
  return false;
}

function setupForm() {
  $('contact-edit').addEventListener('click', () => {
    openContactFields();
    $('checkout-form').elements.namedItem('fullName').focus();
  });
  $('checkout-form').addEventListener('input', (e) => { if (e.target.matches('[aria-invalid]')) setFieldError(e.target, ''); });
  $('summary-toggle').addEventListener('click', () => {
    const open = $('ck-summary').classList.toggle('is-open');
    $('summary-toggle').setAttribute('aria-expanded', String(open));
    $('summary-toggle').textContent = open ? 'Fechar' : 'Ver tudo';
  });
}

/* ---------- Endereço: CEP automático e endereços salvos ---------- */
const ADDRESS_FIELDS = ['cep', 'street', 'number', 'complement', 'district', 'city', 'state'];
let lastCepLookup = '';

function formatCep(value) {
  const d = String(value || '').replace(/\D/g, '').slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

function setCepStatus(text, type = '') {
  const el = $('cep-status');
  if (!el) return;
  el.textContent = text;
  el.className = 'checkout-muted' + (type ? ' checkout-cep--' + type : '');
}

async function lookupCep(digits) {
  if (digits === lastCepLookup) return;
  lastCepLookup = digits;
  const form = $('checkout-form');
  setCepStatus('Buscando endereço…');
  let res;
  let data;
  try {
    ({ res, data } = await api(`/api/v1/public/cep/${digits}`));
  } catch {
    res = { ok: false, status: 0 };
  }
  if (digits !== lastCepLookup) return; // a cliente já digitou outro CEP
  if (res.ok && data?.success) {
    const a = data.data.address;
    ['street', 'district', 'city', 'state'].forEach((name) => {
      const el = form.elements.namedItem(name);
      if (!el || !a[name]) return;
      el.value = a[name];
      setFieldError(el, '');
    });
    setCepStatus(`${a.city}/${a.state}. ${a.street ? 'Confira a rua e digite o número.' : 'Digite a rua e o número.'}`, 'ok');
    const number = form.elements.namedItem(a.street ? 'number' : 'street');
    if (number && !number.value) number.focus();
  } else if (res.status === 404 || res.status === 400) {
    setCepStatus(data?.error?.message || 'CEP não encontrado. Confira os números.', 'error');
  } else {
    setCepStatus('Não foi possível consultar o CEP agora. Preencha o endereço manualmente.', 'warn');
  }
}

function showAddressFields() { $('address-fields').hidden = false; }

function setupCep() {
  const input = $('checkout-form').elements.namedItem('cep');
  if (!input) return;
  // O navegador pode devolver o formulário já preenchido ao recarregar a página.
  if (input.value.replace(/\D/g, '').length === 8) { showAddressFields(); fetchShippingQuote(); }
  input.addEventListener('input', () => {
    input.value = formatCep(input.value);
    const digits = input.value.replace(/\D/g, '');
    if (digits.length === 8) {
      showAddressFields();
      lookupCep(digits);
      fetchShippingQuote();
    } else {
      lastCepLookup = '';
      if (shippingQuote || shippingChoice) clearShippingQuote();
    }
  });
  const state = $('checkout-form').elements.namedItem('state');
  state?.addEventListener('input', () => { state.value = state.value.replace(/[^a-z]/gi, '').toUpperCase(); });
}

function fillAddress(a) {
  const form = $('checkout-form');
  ADDRESS_FIELDS.forEach((name) => {
    const el = form.elements.namedItem(name);
    if (!el) return;
    el.value = name === 'cep' ? formatCep(a[name]) : a[name] || '';
    setFieldError(el, '');
  });
  showAddressFields();
  lastCepLookup = String(a.cep || '').replace(/\D/g, '');
  setCepStatus('Endereço salvo preenchido. Confira antes de finalizar.', 'ok');
  fetchShippingQuote();
}

async function loadSavedAddresses() {
  const { res, data } = await api('/api/v1/store/me/addresses').catch(() => ({ res: { ok: false } }));
  if (!res.ok || !data?.success) return;
  const items = (data.data.items || []).filter((a) => a.cep && a.street);
  if (!items.length) return;
  const select = $('saved-address');
  items.forEach((a) => {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = `${a.label || 'Endereço'}: ${a.street}, ${a.number || 's/n'}, ${a.city || ''}/${a.state || ''}`;
    select.appendChild(opt);
  });
  $('saved-address-wrap').hidden = false;
  select.addEventListener('change', () => {
    const a = items.find((x) => x.id === select.value);
    if (a) fillAddress(a);
  });
  const form = $('checkout-form');
  const empty = ADDRESS_FIELDS.every((n) => !form.elements.namedItem(n)?.value);
  const preferred = items.find((a) => a.isDefault) || items[0];
  if (empty && preferred) {
    select.value = preferred.id;
    fillAddress(preferred);
  }
}

/* ---------- Frete: cotação no servidor (SuperFrete) ---------- */
let shippingQuote = null; // { quoteId, options, partial, manualFallback }
let shippingChoice = null; // chave da opção escolhida
let shippingSort = 'price';
let quoteSeq = 0;
let quoting = false; // cotação em andamento: ainda não dá para fechar o pedido

/* Um destaque por opção: preço e prazo valem mais que o equilíbrio. */
function tagText(tags = []) {
  const cheap = tags.includes('cheapest');
  const fast = tags.includes('fastest');
  if (cheap && fast) return 'Mais barato e mais rápido';
  if (cheap) return 'Mais barato';
  if (fast) return 'Mais rápido';
  return tags.includes('best_value') ? 'Bom preço e bom prazo' : '';
}

function setShippingStatus(text, type = '') {
  const el = $('shipping-status');
  el.textContent = text;
  el.className = 'checkout-muted' + (type ? ' checkout-cep--' + type : '');
}

function chosenOption() {
  return shippingQuote?.options?.find((o) => o.key === shippingChoice) || null;
}

function deadlineText(d) {
  if (!d || (!d.min && !d.max)) return 'Prazo informado pela transportadora';
  const lo = d.min || d.max;
  const hi = d.max || d.min;
  const unit = hi === 1 ? 'dia' : 'dias';
  return lo === hi ? `Prazo estimado: ${hi} ${unit}` : `Prazo estimado: ${lo} a ${hi} ${unit}`;
}

function sortedOptions() {
  const opts = [...(shippingQuote?.options || [])];
  const days = (o) => o.deliveryDays?.max || o.deliveryDays?.min || 99;
  if (shippingSort === 'days') return opts.sort((a, b) => days(a) - days(b) || a.priceCents - b.priceCents);
  if (shippingSort === 'balance') {
    const prices = opts.map((o) => o.priceCents);
    const ds = opts.map(days);
    const spread = (v, vs) => (Math.max(...vs) === Math.min(...vs) ? 0 : (v - Math.min(...vs)) / (Math.max(...vs) - Math.min(...vs)));
    const score = (o) => spread(o.priceCents, prices) + spread(days(o), ds);
    return opts.sort((a, b) => score(a) - score(b) || a.priceCents - b.priceCents);
  }
  return opts.sort((a, b) => a.priceCents - b.priceCents || days(a) - days(b));
}

function renderShippingOptions() {
  const box = $('shipping-options');
  const list = $('shipping-options-list');
  const opts = sortedOptions();
  $('shipping-refresh').hidden = false;
  if (!opts.length) {
    box.hidden = true;
    $('shipping-sort').hidden = true;
    setShippingStatus('Não encontramos opções de entrega automáticas para este CEP agora. Você pode continuar: a loja calcula o frete e informa o valor antes do pagamento.', 'warn');
    renderAsideTotals();
    return;
  }
  list.innerHTML = opts.map((o) => {
    const tag = opts.length > 1 ? tagText(o.tags) : '';
    const notes = (o.notes || []).map((n) => `<small class="checkout-muted">${esc(n)}</small>`).join('');
    return `<label class="ck-option">
      <input type="radio" name="shippingOption" value="${esc(o.key)}" ${o.key === shippingChoice ? 'checked' : ''} />
      <span class="ck-option__text">
        <strong>${esc(o.carrier)} ${esc(o.service)}</strong>
        <span>${esc(deadlineText(o.deliveryDays))}</span>${notes}
      </span>
      <span class="ck-option__price">${esc(money(o.priceCents))}${tag ? `<small>${esc(tag)}</small>` : ''}</span>
    </label>`;
  }).join('');
  box.hidden = false;
  $('shipping-sort').hidden = opts.length < 4; // com poucas opções, ordenar só atrapalha
  const partial = shippingQuote.partial ? ' Uma das cotações não respondeu agora; mostramos as opções disponíveis.' : '';
  setShippingStatus(`${opts.length === 1 ? 'Uma opção de entrega para o seu CEP.' : 'A mais barata já vem marcada. Você pode trocar.'}${partial}`);
  list.querySelectorAll('input[name="shippingOption"]').forEach((r) => r.addEventListener('change', () => {
    shippingChoice = r.value;
    renderAsideTotals();
  }));
  renderAsideTotals();
}

function clearShippingQuote(message = 'Informe o CEP para ver as opções de entrega.') {
  quoteSeq += 1;
  quoting = false;
  shippingQuote = null;
  shippingChoice = null;
  $('shipping-options').hidden = true;
  $('shipping-sort').hidden = true;
  $('shipping-refresh').hidden = true;
  $('shipping-sec').hidden = true; // volta quando houver CEP
  setShippingStatus(message);
  renderAsideTotals();
}

async function fetchShippingQuote() {
  const cart = readCart();
  const digits = String($('checkout-form').elements.namedItem('cep')?.value || '').replace(/\D/g, '');
  if (!cart.length || digits.length !== 8) return;
  const seq = ++quoteSeq;
  quoting = true;
  shippingQuote = null;
  shippingChoice = null;
  $('shipping-options').hidden = true;
  $('shipping-sec').hidden = false;
  setShippingStatus('Calculando o frete…');
  let res;
  let data;
  try {
    ({ res, data } = await api('/api/v1/checkout/shipping-quotes', {
      method: 'POST',
      body: JSON.stringify({ cep: digits, items: cartToOrderItems(cart) }),
    }));
  } catch {
    res = { ok: false, status: 0 };
  }
  if (seq !== quoteSeq) return;
  quoting = false;
  if (res.status === 401) { goToLogin(); return; }
  if (res.ok && data?.success) {
    shippingQuote = data.data;
    shippingChoice = [...(shippingQuote.options || [])].sort((a, b) => a.priceCents - b.priceCents)[0]?.key || null;
    renderShippingOptions();
    return;
  }
  $('shipping-refresh').hidden = false;
  renderAsideTotals();
  if (data?.data?.manualFallback) {
    setShippingStatus(`${data.error?.message || 'O frete será calculado pela loja.'} Você pode continuar normalmente.`, 'warn');
  } else {
    setShippingStatus(data?.error?.message || 'Não foi possível calcular o frete agora. Tente de novo em instantes.', 'error');
  }
}

function setupShipping() {
  setupDelivery();
  $('shipping-refresh').addEventListener('click', () => fetchShippingQuote());
  const buttons = document.querySelectorAll('#shipping-sort [data-sort]');
  buttons.forEach((b) => b.addEventListener('click', () => {
    shippingSort = b.dataset.sort;
    buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderShippingOptions();
  }));
}

function setCouponStatus(text, type = '') {
  const el = $('coupon-status');
  el.textContent = text;
  el.className = 'checkout-coupon__status' + (type ? ' is-' + type : '');
}

function showCouponApplied() {
  const applied = !!appliedCoupon;
  $('coupon-code').readOnly = applied;
  $('coupon-apply').hidden = applied;
  $('coupon-remove').hidden = !applied;
  if (applied) setCouponStatus(`Cupom ${appliedCoupon.code} aplicado: −${money(appliedCoupon.discountCents)} nas peças.`, 'ok');
  renderAsideTotals();
}

async function applyCoupon() {
  const code = $('coupon-code').value.trim().toUpperCase();
  if (!code) { setCouponStatus('Digite o código do cupom.', 'error'); return; }
  const cart = readCart();
  if (!cart.length) { setCouponStatus('Sua sacola está vazia.', 'error'); return; }
  $('coupon-apply').disabled = true;
  setCouponStatus('Conferindo cupom…');
  const { res, data } = await api('/api/v1/checkout/coupon', { method: 'POST', body: JSON.stringify({ code, items: cartToOrderItems(cart) }) });
  $('coupon-apply').disabled = false;
  if (res.status === 401) { goToLogin(); return; }
  if (!res.ok || !data?.success) { appliedCoupon = null; setCouponStatus(data?.error?.message || 'Não foi possível aplicar o cupom.', 'error'); return; }
  appliedCoupon = data.data;
  $('coupon-code').value = appliedCoupon.code;
  showCouponApplied();
}

function removeCoupon() {
  appliedCoupon = null;
  $('coupon-code').value = '';
  showCouponApplied();
  setCouponStatus('');
  $('coupon-code').focus();
}

/* Soma das peças pelo catálogo; null enquanto falta o preço de alguma. */
function cartSubtotalCents() {
  const cart = readCart();
  if (!cart.length) return null;
  let sum = 0;
  for (const i of cart) {
    const p = catalogById.get(i.id);
    if (!p) return null;
    sum += Math.round(p.pricePix * 100) * i.qty;
  }
  return sum;
}

/* Depois de criado, valem os números do pedido; antes, é a prévia com catálogo, cupom e frete escolhido. */
function summaryNumbers() {
  if (currentOrder) {
    return {
      subtotal: currentOrder.subtotalCents ?? null,
      discount: currentOrder.discountCents || 0,
      shipping: currentOrder.shippingCents ?? null,
      total: currentOrder.totalCents ?? null,
    };
  }
  const subtotal = appliedCoupon?.subtotalCents ?? cartSubtotalCents();
  const discount = appliedCoupon?.discountCents || 0;
  const shipping = isPickup() ? 0 : chosenOption()?.priceCents ?? null;
  return { subtotal, discount, shipping, total: subtotal === null ? null : subtotal - discount + (shipping ?? 0) };
}

function renderAsideTotals() {
  const { subtotal, discount, shipping, total } = summaryNumbers();
  const row = (label, value, cls = '') => `<p${cls ? ` class="${cls}"` : ''}><span>${esc(label)}</span><span>${esc(value)}</span></p>`;
  const label = shipping === null ? 'Total sem o frete' : 'Total';
  $('submit-total-label').textContent = label;
  $('submit-total').textContent = total === null ? '…' : money(total);
  if (subtotal === null) { $('aside-totals').innerHTML = ''; return; }
  const service = chosenOption()?.service;
  $('aside-totals').innerHTML = row('Peças', money(subtotal))
    + (discount ? row(appliedCoupon ? `Cupom ${appliedCoupon.code}` : 'Cupom', `−${money(discount)}`, 'is-discount') : '')
    + (isPickup() ? row('Retirada na loja', 'Sem frete')
      : row(service ? `Frete (${service})` : 'Frete', shipping === null ? 'A calcular' : money(shipping)))
    + (total === null ? '' : row(label, money(total), 'is-total'));
}

let currentPayment = null;
let pollTimer = null;
let orderPollTimer = null;

function makeIdempotencyKey(prefix) {
  const c = globalThis.crypto;
  const rand = (c && c.randomUUID) ? c.randomUUID() : (Date.now() + '-' + Math.random().toString(16).slice(2));
  return `${prefix}-${rand}`;
}

const ORDER_STATUS_TEXT = {
  AWAITING_SHIPPING: 'Aguardando frete',
  PENDING: 'Aguardando pagamento',
  PAID: 'Pago',
  PAYMENT_REVIEW: 'Pagamento em conferência pela loja',
  CANCELED: 'Cancelado',
};

/* Só aparece quando ainda não dá para pagar: frete a definir, conferência ou pedido cancelado. */
function showOrderStatus(order) {
  renderAsideTotals();
  const panel = $('order-status-panel');
  panel.hidden = !!order.canPay || ['PENDING', 'PAID'].includes(order.status);
  if (panel.hidden) return;
  const waiting = order.status === 'AWAITING_SHIPPING';
  $('order-status-content').innerHTML = `
    <h2>${esc(waiting ? 'Pedido recebido. Falta definir o frete' : ORDER_STATUS_TEXT[order.status] || order.status || 'Pedido recebido')}</h2>
    ${waiting ? '<p>A loja vai calcular o frete para o seu endereço. O pagamento é liberado aqui assim que o valor for definido.</p>' : ''}
    <p class="checkout-muted">Pedido ${esc(order.code || order.id)}. Você também acompanha em <a href="/conta/pedidos/">Meus pedidos</a>.</p>
  `;
}

async function pollOrderUntilPayable(orderId) {
  if (orderPollTimer) clearInterval(orderPollTimer);
  const tick = async () => {
    const { res, data } = await api(`/api/v1/checkout/orders/${encodeURIComponent(orderId)}`);
    if (!res.ok || !data?.success) return;
    currentOrder = data.data.order;
    showOrderStatus(currentOrder);
    if (currentOrder.canPay) {
      clearInterval(orderPollTimer);
      orderPollTimer = null;
      await preparePayment();
    }
  };
  await tick();
  if (!currentOrder?.canPay) orderPollTimer = setInterval(tick, 5000);
}

const ORDER_KEY = 'myller_checkout_order_idem';

/* A mesma chave evita pedido em dobro; se a cliente mudou a escolha, o servidor troca o pedido não pago. */
function sendOrder(body) {
  const idempotencyKey = globalThis.sessionStorage.getItem(ORDER_KEY) || makeIdempotencyKey('order');
  globalThis.sessionStorage.setItem(ORDER_KEY, idempotencyKey);
  return api('/api/v1/checkout/orders', { method: 'POST', body: JSON.stringify({ ...body, idempotencyKey }) });
}

async function createOrder() {
  const cart = readCart();
  if (!cart.length) { showNotice('Sua sacola está vazia.', 'error'); return; }
  if (!validateForm()) return;
  if (!isPickup() && quoting) {
    setShippingStatus('Ainda estamos calculando o frete. Espere um instante e toque de novo.', 'warn');
    $('shipping-sec').scrollIntoView({ block: 'center' });
    return;
  }
  const payload = getFormData();

  showNotice('');
  $('create-order-btn').disabled = true;
  if (!isPickup() && shippingQuote?.options?.length && !shippingChoice) {
    $('create-order-btn').disabled = false;
    showNotice('Escolha uma opção de frete para continuar.', 'error');
    $('shipping-options-list').querySelector('input')?.focus();
    return;
  }
  $('create-order-btn').textContent = 'Criando pedido…';
  const body = { ...payload, items: cartToOrderItems(cart) };
  if (appliedCoupon) body.couponCode = appliedCoupon.code;
  if (isPickup()) {
    body.deliveryMethod = 'PICKUP';
    delete body.shippingAddress;
  } else if (shippingChoice && shippingQuote) {
    body.shippingQuoteId = shippingQuote.quoteId;
    body.shippingOptionKey = shippingChoice;
  }
  let { res, data } = await sendOrder(body);
  if (data?.error?.code === 'IDEMPOTENCY_CONFLICT') {
    // A chave guardada nesta aba é de um pedido já encerrado: começa outro.
    globalThis.sessionStorage.removeItem(ORDER_KEY);
    ({ res, data } = await sendOrder(body));
  }
  $('create-order-btn').disabled = false;
  $('create-order-btn').textContent = 'Ir para o pagamento';
  if (res.status === 401) { goToLogin(); return; }
  if (!res.ok || !data?.success) {
    if (String(data?.error?.code || '').startsWith('COUPON_')) {
      appliedCoupon = null;
      showCouponApplied();
      setCouponStatus(data.error.message, 'error');
      $('coupon-box').open = true;
    }
    if (/^(QUOTE_|OPTION_)/.test(String(data?.error?.code || ''))) fetchShippingQuote();
    if (data?.error?.code === 'PICKUP_UNAVAILABLE') {
      pickupInfo = null;
      $('delivery-choice').hidden = true;
      applyDeliveryMethod();
    }
    showNotice((data && data.error && data.error.message) || 'Não foi possível criar o pedido.', 'error');
    return;
  }
  currentOrder = data.data.order;
  // Use a new order idempotency key next time only after successful completion/reset.
  setStep('pay');
  showOrderStatus({ ...currentOrder, canPay: currentOrder.status !== 'AWAITING_SHIPPING' && currentOrder.totalCents !== null });
  await pollOrderUntilPayable(currentOrder.id);
}

async function preparePayment() {
  if (!currentOrder) return;
  const { res, data } = await api(`/api/v1/checkout/orders/${encodeURIComponent(currentOrder.id)}/payment-options`);
  if (!res.ok || !data?.success) return; // provavelmente ainda sem frete definido
  const pix = data.data.options.pix;
  if (!pix?.available) {
    showNotice(`Pagamento indisponível no momento. ${pix?.reason || ''}`, 'error');
    return;
  }
  $('payment-panel').hidden = false;
  $('payment-amount').textContent = money(pix.totalCents);
  $('payment-amount-label').textContent = `Pedido ${currentOrder.code || currentOrder.id}`;
  showPayForm(data.data.providers?.[0]);
}

/* ---------- Pix pelo Mercado Pago ---------- */
let payKey = ''; // uma chave por tentativa; repetir o clique reaproveita a mesma

const PAY_STATUS_TEXT = {
  PENDING: 'Aguardando pagamento',
  PAID: 'Pagamento confirmado',
  FAILED: 'Pagamento recusado',
  CANCELED: 'Cobrança cancelada',
  EXPIRED: 'Pix expirado',
  REFUNDED: 'Pagamento devolvido',
};

function showPayForm(provider) {
  $('pay-off').hidden = !!provider?.available;
  $('pay-form').hidden = !provider?.available;
  $('pay-test').hidden = provider?.environment !== 'sandbox';
}

function setPayBusy(busy) {
  $('pay-btn').disabled = busy;
  $('pay-btn').textContent = busy ? 'Gerando Pix…' : 'Gerar Pix';
}

async function generatePix() {
  if (!currentOrder || currentPayment?.status === 'PENDING') return;
  const documentInput = $('pay-document');
  const doc = documentInput.value.trim();
  if (doc.replace(/[^0-9A-Za-z]/g, '').length < 11) {
    showPayError('Informe o CPF ou CNPJ de quem vai pagar.');
    documentInput.focus();
    return;
  }
  showPayError('');
  setPayBusy(true);
  payKey ||= makeIdempotencyKey('pay');
  let result;
  try {
    result = await api(`/api/v1/checkout/orders/${encodeURIComponent(currentOrder.id)}/payments`, {
      method: 'POST',
      body: JSON.stringify({ method: 'PIX', idempotencyKey: payKey, payerDocument: doc }),
    });
  } catch {
    setPayBusy(false);
    showPayError('Sem conexão com a loja. Tente de novo: nenhuma cobrança será repetida.');
    return;
  }
  setPayBusy(false);
  const { res, data } = result;
  if (res.status === 401) { goToLogin(); return; }
  if (!res.ok || !data?.success) {
    const code = data?.error?.code;
    if (['PAYMENT_PROVIDER_REJECTED', 'PAYMENT_CLOSED', 'PAYMENT_PROVIDER_UNAVAILABLE', 'ALREADY_PAID'].includes(code)) payKey = '';
    if (code === 'ALREADY_PAID') { await pollOrderUntilPaid(data?.data?.paymentId); return; }
    showPayError(data?.error?.message || 'Não foi possível gerar o Pix.');
    return;
  }
  showPayment(data.data.payment);
  globalThis.scrollTo(0, 0); // o código fica no topo da etapa
  startPaymentPolling(data.data.payment.id);
}

async function pollOrderUntilPaid(paymentId) {
  if (paymentId || currentPayment?.id) { await startPaymentPolling(paymentId || currentPayment.id); return; }
  showNotice('Este pedido já foi pago. Acompanhe em Minha conta › Pedidos.', 'success');
}

function showPayError(message) {
  $('pay-error').textContent = message;
}

function showPayment(payment) {
  const before = currentPayment?.status;
  currentPayment = payment;
  const open = payment.status === 'PENDING';
  $('pix-result').hidden = false;
  $('pix-provider').textContent = `Processado por ${payment.providerName}${payment.environment === 'sandbox' ? ' (ambiente de teste)' : ''}. A confirmação é automática: esta página atualiza sozinha depois do pagamento.`;
  $('pix-code').hidden = !open;
  $('pix-status').textContent = PAY_STATUS_TEXT[payment.status] || payment.status;
  $('pix-status').dataset.status = payment.status;
  if (open) {
    const wrap = $('pix-qr-wrap');
    if (payment.qrCodeBase64) {
      const img = document.createElement('img');
      img.alt = `QR Code do Pix, ${payment.providerName}`;
      img.src = `data:image/png;base64,${payment.qrCodeBase64}`;
      wrap.replaceChildren(img);
    } else {
      wrap.innerHTML = '<p class="checkout-muted">QR Code indisponível. Use o copia e cola.</p>';
    }
    $('pix-copy').value = payment.qrCode || '';
  }
  updatePixTimer(open ? payment.expiresAt : null);
  $('pix-bar').hidden = !open;
  $('pix-ended').hidden = open;
  $('pix-ended').textContent = open ? '' : 'Não pague o código anterior. Você pode gerar um novo Pix abaixo.';
  $('pix-provider').hidden = !open;
  $('pay-form').hidden = open; // sem Pix válido, o formulário volta para gerar outro
  if (!open) payKey = '';
  if (before === payment.status) return;
  if (!open) refreshOrder();
  if (payment.status === 'PAID') {
    showDone(payment);
    // O carrinho só é limpo depois da confirmação do servidor.
    clearCart();
    globalThis.sessionStorage.removeItem(ORDER_KEY);
  }
}

function showDone(payment) {
  showNotice('');
  $('done-order').textContent = `Pedido ${currentOrder.code || currentOrder.id}, no valor de ${money(payment.amountCents ?? currentOrder.totalCents)}`;
  $('done-next').textContent = isPickup()
    ? 'Avisamos pelo WhatsApp quando a peça estiver separada. Leve o código do pedido na retirada.'
    : 'Agora a loja separa as suas peças. O andamento e o rastreio ficam em Meus pedidos.';
  setStep('done');
}

async function refreshOrder() {
  const { res, data } = await api(`/api/v1/checkout/orders/${encodeURIComponent(currentOrder.id)}`);
  if (!res.ok || !data?.success) return;
  currentOrder = data.data.order;
  showOrderStatus(currentOrder);
}

const PIX_SECONDS = 30 * 60; // prazo do Pix e da reserva; só para desenhar a barra
let pixTimer = null;
function updatePixTimer(expiresAt) {
  clearInterval(pixTimer);
  const el = $('pix-timer');
  const bar = $('pix-bar').firstElementChild;
  el.textContent = '';
  if (!expiresAt) return;
  const end = new Date(expiresAt).getTime();
  const tick = () => {
    const s = Math.floor((end - Date.now()) / 1000);
    if (s <= 0) {
      clearInterval(pixTimer);
      bar.style.transform = 'scaleX(0)';
      el.textContent = 'O prazo deste Pix acabou. Não pague este código: gere um novo.';
      return;
    }
    bar.style.transform = `scaleX(${Math.min(1, s / PIX_SECONDS)})`;
    el.textContent = `Pague em até ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  tick();
  pixTimer = setInterval(tick, 1000);
}

async function startPaymentPolling(paymentId) {
  clearInterval(pollTimer);
  const tick = async () => {
    let result;
    try {
      result = await api(`/api/v1/checkout/payments/${encodeURIComponent(paymentId)}/status`);
    } catch { return; } // sem conexão: tenta de novo no próximo ciclo
    const p = result.data?.data?.payment;
    if (!result.res.ok || !p || (currentPayment?.id && currentPayment.id !== paymentId)) return;
    if (p.status !== 'PENDING') clearInterval(pollTimer);
    if (currentPayment?.id !== p.id || currentPayment.status !== p.status) showPayment(p);
  };
  pollTimer = setInterval(tick, 5000);
  await tick();
}

function setupCopy() {
  let back = null;
  $('copy-pix-btn').addEventListener('click', async () => {
    const field = $('pix-copy');
    if (!field.value) return;
    let ok = true;
    try { await globalThis.navigator.clipboard.writeText(field.value); }
    catch { field.select(); ok = document.execCommand('copy'); }
    $('copy-pix-text').textContent = ok ? 'Código copiado' : 'Segure o código acima para copiar';
    $('copy-pix-btn').querySelector('use').setAttribute('href', ok ? '#i-check' : '#i-copy');
    clearTimeout(back);
    back = setTimeout(() => {
      $('copy-pix-text').textContent = 'Copiar código Pix';
      $('copy-pix-btn').querySelector('use').setAttribute('href', '#i-copy');
    }, 4000);
  });
}

async function init() {
  account = await requireAccount();
  if (!account) return;
  fillFromAccount(account);
  setupForm();
  setupCep();
  setupShipping();
  loadSavedAddresses();
  $('coupon-apply').addEventListener('click', applyCoupon);
  $('coupon-remove').addEventListener('click', removeCoupon);
  $('coupon-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!appliedCoupon) applyCoupon(); } });
  $('checkout-logout').addEventListener('click', async () => {
    await api('/api/v1/store/auth/logout', { method: 'POST', body: '{}' });
    goToLogin();
  });
  renderCart();
  fetchCatalog()
    .then(({ products }) => { catalogById = new Map(products.map((p) => [p.id, p])); renderCart(); })
    .catch(() => { /* sem catálogo: mantém o código do produto; o servidor valida o pedido */ });
  setupCopy();
  $('pay-form').addEventListener('submit', (e) => { e.preventDefault(); generatePix(); });
  $('checkout-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await createOrder();
  });
  // Só libera o envio com o script pronto: sem ele, o formulário nativo poria os dados na URL.
  $('create-order-btn').disabled = false;
}

init();
