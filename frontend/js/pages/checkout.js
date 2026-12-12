const CART_KEY = 'myller_cart_v1';
const API = '';

function $(id) {
  return document.getElementById(id);
}
function esc(v) {
  return String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
function money(cents) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    (Number(cents) || 0) / 100,
  );
}

function readCart() {
  try {
    const raw = localStorage.getItem(CART_KEY);
    const items = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(items)) return [];
    return items
      .filter(
        (i) =>
          i &&
          typeof i.id === 'string' &&
          typeof i.size === 'string' &&
          Number.isInteger(i.qty) &&
          i.qty > 0,
      )
      .map((i) => ({ id: i.id, size: i.size, qty: Math.min(99, i.qty) }));
  } catch {
    return [];
  }
}

function clearCart() {
  try {
    localStorage.removeItem(CART_KEY);
  } catch {
    /* ignore */
  }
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

function showNotice(msg, type = '') {
  const el = $('checkout-notice');
  el.className = 'checkout-notice ' + (type || '');
  el.textContent = msg;
  el.style.display = msg ? 'block' : 'none';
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
      state: String(fd.get('state') || '')
        .trim()
        .toUpperCase(),
    },
    paymentMethodPreference: String(fd.get('paymentMethodPreference') || 'PIX'),
  };
}

function renderCart() {
  const cart = readCart();
  const summary = $('cart-summary');
  const aside = $('aside-summary');
  if (!cart.length) {
    summary.innerHTML =
      '<p class="checkout-muted">Sua sacola está vazia. <a href="/">Voltar para a loja</a>.</p>';
    aside.innerHTML = '<p class="checkout-muted">Nenhum item.</p>';
    return cart;
  }
  summary.innerHTML = cart
    .map(
      (i) => `
    <div class="cart-line">
      <div><strong>${esc(i.id)}</strong><small>Tamanho: ${esc(i.size)} • Qtd: ${i.qty}</small></div>
      <div></div>
    </div>`,
    )
    .join('');
  aside.innerHTML = `<p class="checkout-muted">${cart.length} item(ns) na sacola. Os valores finais são calculados pelo servidor no momento do pedido/pagamento.</p>`;
  return cart;
}

let currentOrder = null;
let currentPayment = null;
let currentOrderAccessToken = null;
let pollTimer = null;
let orderPollTimer = null;
let brickRendered = false;

function saveOrderAccessToken(orderId, token) {
  if (!orderId || !token) return;
  currentOrderAccessToken = token;
  try {
    globalThis.sessionStorage.setItem('myller_order_token_' + orderId, token);
  } catch {
    /* ignore */
  }
}
function loadOrderAccessToken(orderId) {
  if (currentOrderAccessToken) return currentOrderAccessToken;
  try {
    const t = globalThis.sessionStorage.getItem('myller_order_token_' + orderId);
    if (t) {
      currentOrderAccessToken = t;
      return t;
    }
  } catch {
    /* ignore */
  }
  return null;
}
function orderHeaders(orderId) {
  const token = loadOrderAccessToken(orderId);
  return token ? { 'x-order-access-token': token } : {};
}

function makeIdempotencyKey(prefix) {
  const c = globalThis.crypto;
  const rand =
    c && c.randomUUID ? c.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2);
  return `${prefix}-${rand}`;
}

function showOrderStatus(order) {
  const panel = $('order-status-panel');
  const content = $('order-status-content');
  panel.style.display = 'block';
  const canPay = !!order.canPay;
  content.innerHTML = `
    <p><strong>Código:</strong> ${esc(order.code || order.id)}</p>
    <p><strong>Status do pedido:</strong> ${esc(order.status || '-')}</p>
    <p><strong>Status do pagamento:</strong> ${esc(order.paymentStatus || '-')}</p>
    <p><strong>Subtotal:</strong> ${order.subtotalCents != null ? esc(money(order.subtotalCents)) : '-'}</p>
    <p><strong>Frete:</strong> ${order.shippingCents != null ? esc(money(order.shippingCents)) : 'Aguardando cotação'}</p>
    <p><strong>Total:</strong> ${order.totalCents != null ? esc(money(order.totalCents)) : 'Aguardando cálculo'}</p>
    <p>${canPay ? '<span style="color:#1f5f37;font-weight:600;">Frete definido. Pagamento liberado.</span>' : '<span style="color:#7a5b00;font-weight:600;">Aguardando cotação de frete pelo administrador. O pagamento ficará disponível depois disso.</span>'}</p>
  `;
}

async function pollOrderUntilPayable(orderId) {
  if (orderPollTimer) clearInterval(orderPollTimer);
  const tick = async () => {
    const { res, data } = await api(`/api/v1/checkout/orders/${encodeURIComponent(orderId)}`, {
      headers: orderHeaders(orderId),
    });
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
  orderPollTimer = setInterval(tick, 5000);
}

async function createOrder() {
  const cart = readCart();
  if (!cart.length) {
    showNotice('Sua sacola está vazia.', 'error');
    return;
  }
  const form = $('checkout-form');
  if (!form.reportValidity()) return;
  const payload = getFormData();
  const idempotencyKey =
    globalThis.sessionStorage.getItem('myller_checkout_order_idem') || makeIdempotencyKey('order');
  globalThis.sessionStorage.setItem('myller_checkout_order_idem', idempotencyKey);

  showNotice('Criando pedido...', '');
  $('create-order-btn').disabled = true;
  const { res, data } = await api('/api/v1/checkout/orders', {
    method: 'POST',
    body: JSON.stringify({ ...payload, items: cartToOrderItems(cart), idempotencyKey }),
  });
  $('create-order-btn').disabled = false;
  if (!res.ok || !data?.success) {
    showNotice(
      (data && data.error && data.error.message) || 'Não foi possível criar o pedido.',
      'error',
    );
    return;
  }
  currentOrder = data.data.order;
  if (data.data.orderAccessToken) saveOrderAccessToken(currentOrder.id, data.data.orderAccessToken);
  // Use a new order idempotency key next time only after successful completion/reset.
  showNotice('Pedido criado. ' + (data.data.message || ''), 'success');
  showOrderStatus({
    ...currentOrder,
    canPay: currentOrder.status !== 'AWAITING_SHIPPING' && currentOrder.totalCents !== null,
  });
  await pollOrderUntilPayable(currentOrder.id);
}

async function preparePayment() {
  if (!currentOrder) return;
  const { res, data } = await api(
    `/api/v1/checkout/orders/${encodeURIComponent(currentOrder.id)}/payment-options`,
    { headers: orderHeaders(currentOrder.id) },
  );
  if (!res.ok || !data?.success) {
    // likely awaiting shipping
    return;
  }
  const options = data.data.options;
  const pref = getFormData().paymentMethodPreference;
  const chosen = pref === 'CARD' ? options.card : options.pix;
  if (!chosen || !chosen.available) {
    const other = pref === 'CARD' ? options.pix : options.card;
    if (other && other.available) {
      showNotice(
        `Método selecionado indisponível. Motivo: ${chosen?.reason || 'indisponível'}. Você pode criar um novo pedido com outro método.`,
        'error',
      );
    } else {
      showNotice(`Nenhum método disponível no momento. ${chosen?.reason || ''}`, 'error');
    }
    return;
  }

  $('payment-panel').style.display = 'block';
  const cardReason = !options.card?.available
    ? options.card?.reason || 'Preço de cartão não cadastrado para um ou mais itens.'
    : '';
  const note = !options.card?.available ? ` Cartão indisponível: ${cardReason}` : '';
  $('payment-amount-label').textContent =
    `Total a pagar (${pref}): ${money(chosen.totalCents)} (subtotal ${money(chosen.subtotalCents)} + frete ${money(data.data.shippingCents)}).${note}`;
  await renderBrick(chosen.totalCents, {
    pix: !!options.pix?.available,
    card: !!options.card?.available,
  });
}

async function renderBrick(amountCents, optionsAvailable) {
  if (brickRendered) return;
  const cfgRes = await api('/api/v1/checkout/config');
  const cfg = cfgRes.data?.data;
  if (!cfgRes.res.ok || !cfg?.publicKey || !cfg?.enabled) {
    showNotice(
      'Pagamento indisponível: configure as credenciais de Sandbox do Mercado Pago (MP_PUBLIC_KEY/MP_ACCESS_TOKEN/MP_ENVIRONMENT).',
      'error',
    );
    return;
  }
  if (typeof window.MercadoPago === 'undefined') {
    showNotice('SDK do Mercado Pago não carregou. Verifique sua conexão.', 'error');
    return;
  }

  const mp = new window.MercadoPago(cfg.publicKey, { locale: 'pt-BR' });
  const bricksBuilder = mp.bricks();
  const amount = Number((amountCents / 100).toFixed(2));

  const paymentMethods = { maxInstallments: 12 };
  if (optionsAvailable?.pix) paymentMethods.bankTransfer = 'all';
  if (optionsAvailable?.card) {
    paymentMethods.creditCard = 'all';
    paymentMethods.debitCard = 'all';
  }
  if (!optionsAvailable?.pix && !optionsAvailable?.card) {
    paymentMethods.bankTransfer = 'all';
  }
  const settings = {
    initialization: {
      amount,
      payer: { email: getFormData().customer.email },
    },
    customization: {
      visual: { style: { theme: 'default' } },
      paymentMethods,
    },
    callbacks: {
      onReady: () => {},
      onSubmit: async ({ selectedPaymentMethod, formData }) => {
        try {
          const method =
            selectedPaymentMethod === 'bank_transfer' ||
            selectedPaymentMethod === 'pix' ||
            formData?.payment_method_id === 'pix'
              ? 'PIX'
              : 'CARD';
          // Enforce method matches order pricing method
          if (currentOrder && currentOrder.paymentMethod && method !== currentOrder.paymentMethod) {
            showNotice(
              `Este pedido foi criado para ${currentOrder.paymentMethod}. Gere um novo pedido para pagar com ${method}.`,
              'error',
            );
            return;
          }
          const idempotencyKey = makeIdempotencyKey('pay');
          // idempotency key kept per attempt; retries should reuse the same key.
          const body = {
            method,
            idempotencyKey,
            payerEmail: formData?.payer?.email || getFormData().customer.email,
            token: formData?.token,
            paymentMethodId: formData?.payment_method_id,
            installments: formData?.installments,
            issuerId: formData?.issuer_id,
            payerIdentification: formData?.payer?.identification,
          };
          const { res, data } = await api(
            `/api/v1/checkout/orders/${encodeURIComponent(currentOrder.id)}/payments`,
            {
              method: 'POST',
              headers: orderHeaders(currentOrder.id),
              body: JSON.stringify(body),
            },
          );
          if (!res.ok || !data?.success) {
            showNotice(
              (data && data.error && data.error.message) || 'Não foi possível criar o pagamento.',
              'error',
            );
            return;
          }
          currentPayment = data.data.payment;
          handlePaymentCreated(currentPayment, method);
        } catch {
          showNotice(
            'Erro ao processar pagamento. Verifique o status antes de tentar novamente.',
            'error',
          );
        }
      },
      onError: () => {
        showNotice('Erro no componente de pagamento. Tente novamente.', 'error');
      },
    },
  };

  await bricksBuilder.create('payment', 'paymentBrick_container', settings);
  brickRendered = true;
}

function handlePaymentCreated(payment, method) {
  if (method === 'PIX') {
    showPixResult(payment);
  } else {
    $('pix-result').style.display = 'none';
    showNotice(
      `Pagamento enviado. Status atual: ${payment.status}. A confirmação final será atualizada pelo servidor.`,
      payment.status === 'PAID' ? 'success' : '',
    );
  }
  startPaymentPolling(payment.id);
}

function showPixResult(payment) {
  const wrap = $('pix-result');
  wrap.style.display = 'block';
  const qrWrap = $('pix-qr-wrap');
  qrWrap.innerHTML = '';
  if (payment.qrCodeBase64) {
    const img = document.createElement('img');
    img.alt = 'QR Code Pix';
    img.src = `data:image/png;base64,${payment.qrCodeBase64}`;
    qrWrap.appendChild(img);
  } else {
    qrWrap.innerHTML = '<p class="checkout-muted">QR Code não disponível. Use o copia e cola.</p>';
  }
  $('pix-copy').value = payment.qrCode || '';
  updatePixTimer(payment.expiresAt);
  $('pix-status').textContent = `Status: ${payment.status}`;
}

function updatePixTimer(expiresAt) {
  const el = $('pix-timer');
  if (!expiresAt) {
    el.textContent = '';
    return;
  }
  const end = new Date(expiresAt).getTime();
  const tick = () => {
    const ms = end - Date.now();
    if (ms <= 0) {
      el.textContent =
        'Reserva interna expirada (10 minutos). Se o Pix ainda for pago, o pedido poderá ir para revisão.';
      return;
    }
    const s = Math.floor(ms / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    el.textContent = `Reserva interna expira em ${mm}:${ss}`;
  };
  tick();
  setInterval(tick, 1000);
}

async function startPaymentPolling(paymentId) {
  if (pollTimer) clearInterval(pollTimer);
  const tick = async () => {
    const { res, data } = await api(
      `/api/v1/checkout/payments/${encodeURIComponent(paymentId)}/status`,
      { headers: orderHeaders(currentOrder?.id) },
    );
    if (!res.ok || !data?.success) return;
    const p = data.data.payment;
    currentPayment = p;
    const statusEl = $('pix-status');
    if (statusEl) statusEl.textContent = `Status: ${p.status}`;
    if (p.status === 'PAID') {
      clearInterval(pollTimer);
      pollTimer = null;
      showNotice('Pagamento confirmado pelo servidor. Pedido aprovado.', 'success');
      // Clear cart only after backend-confirmed paid status.
      clearCart();
      globalThis.sessionStorage.removeItem('myller_checkout_order_idem');
    }
    if (['FAILED', 'CANCELED', 'EXPIRED', 'REFUNDED'].includes(p.status)) {
      clearInterval(pollTimer);
      pollTimer = null;
      showNotice(`Pagamento não concluído (${p.status}). Seu carrinho foi mantido.`, 'error');
    }
  };
  await tick();
  pollTimer = setInterval(tick, 5000);
}

function setupCopy() {
  $('copy-pix-btn').addEventListener('click', async () => {
    const text = $('pix-copy').value;
    if (!text) return;
    try {
      await globalThis.navigator.clipboard.writeText(text);
      showNotice('Código Pix copiado.', 'success');
    } catch {
      $('pix-copy').select();
      document.execCommand('copy');
      showNotice('Código Pix copiado.', 'success');
    }
  });
}

function init() {
  renderCart();
  setupCopy();
  $('checkout-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await createOrder();
  });
}

init();
