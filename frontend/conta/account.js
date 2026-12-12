import { $, api, escapeHtml, getCurrentCustomer, setMsg } from './shared.js';

function showProfile(customer) {
  $('loadingState').classList.add('hidden');
  $('profileView').classList.remove('hidden');
  $('logoutBtn').classList.remove('hidden');
  $('profileEmail').textContent = customer.email || '';
  $('profileName').value = customer.fullName || '';
  $('profilePhone').value = customer.phone || '';
}

async function loadOrders() {
  const { res, data } = await api('/api/v1/customer/orders');
  if (!res.ok) {
    $('ordersWrap').innerHTML = '<p class="msg err">Não foi possível carregar seus pedidos.</p>';
    return;
  }
  const items = data?.data?.items || [];
  if (!items.length) {
    $('ordersWrap').innerHTML =
      '<p class="muted">Você ainda não possui pedidos vinculados à conta.</p>';
    return;
  }
  $('ordersWrap').innerHTML =
    '<table><thead><tr><th>Código</th><th>Status</th><th>Pagamento</th><th>Total</th><th>Data</th></tr></thead><tbody>' +
    items
      .map(
        (o) =>
          `<tr><td>${escapeHtml(o.code)}</td><td>${escapeHtml(o.status)}</td><td>${escapeHtml(o.paymentStatus)}</td><td>${o.totalCents == null ? 'A calcular' : 'R$ ' + (o.totalCents / 100).toFixed(2).replace('.', ',')}</td><td>${new Date(o.createdAt).toLocaleString('pt-BR')}</td></tr>`,
      )
      .join('') +
    '</tbody></table>';
}

async function loadAddresses() {
  const wrap = $('addressesWrap');
  if (!wrap) return;
  const { res, data } = await api('/api/v1/customer/addresses');
  if (!res.ok) {
    wrap.innerHTML = '<p class="msg err">Não foi possível carregar seus endereços.</p>';
    return;
  }
  const items = data?.data?.items || [];
  if (!items.length) {
    wrap.innerHTML = '<p class="muted">Nenhum endereço salvo.</p>';
    return;
  }
  wrap.innerHTML = items
    .map(
      (a) =>
        `<div style="padding:10px 0;border-bottom:1px solid #e8ecef;"><strong>${escapeHtml(a.label || 'Endereço')}</strong>${a.isDefault ? ' <span class="pill">Padrão</span>' : ''}<div class="muted">${escapeHtml(a.street)}, ${escapeHtml(a.number)} ${escapeHtml(a.complement || '')} - ${escapeHtml(a.district)} - ${escapeHtml(a.city)}/${escapeHtml(a.state)} - CEP ${escapeHtml(a.cep)}</div><div class="row" style="margin-top:8px;"><button class="btn ghost" data-del-addr="${escapeHtml(a.id)}" type="button">Remover</button></div></div>`,
    )
    .join('');
  wrap.querySelectorAll('[data-del-addr]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-addr');
      if (!id) return;
      await api('/api/v1/customer/addresses/' + encodeURIComponent(id), { method: 'DELETE' });
      await loadAddresses();
    }),
  );
}

async function boot() {
  const customer = await getCurrentCustomer();
  if (!customer) {
    window.location.replace('./login.html?next=./');
    return;
  }
  showProfile(customer);
  await Promise.all([loadOrders(), loadAddresses()]);
}

$('profileForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  setMsg('profileMsg', '');
  const btn = $('saveProfileBtn');
  btn.disabled = true;
  try {
    const body = { fullName: $('profileName').value.trim(), phone: $('profilePhone').value.trim() };
    const { res, data } = await api('/api/v1/customer/profile', {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      setMsg('profileMsg', data?.error?.message || 'Não foi possível salvar.');
      return;
    }
    setMsg('profileMsg', 'Dados atualizados.', true);
    $('profileEmail').textContent = data.data.customer.email || '';
  } finally {
    btn.disabled = false;
  }
});

$('passwordForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  setMsg('passwordMsg', '');
  const btn = $('savePassBtn');
  btn.disabled = true;
  try {
    const body = {
      currentPassword: $('curPass').value,
      newPassword: $('newPass').value,
      confirmNewPassword: $('newPass2').value,
    };
    const { res, data } = await api('/api/v1/customer/profile/change-password', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      setMsg('passwordMsg', data?.error?.message || 'Não foi possível alterar a senha.');
      return;
    }
    $('curPass').value = '';
    $('newPass').value = '';
    $('newPass2').value = '';
    setMsg('passwordMsg', 'Senha alterada com sucesso.', true);
  } finally {
    btn.disabled = false;
  }
});

const addressForm = $('addressForm');
if (addressForm) {
  addressForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setMsg('addressMsg', '');
    const body = {
      label: $('addrLabel').value.trim(),
      cep: $('addrCep').value.trim(),
      street: $('addrStreet').value.trim(),
      number: $('addrNumber').value.trim(),
      complement: $('addrComplement').value.trim(),
      district: $('addrDistrict').value.trim(),
      city: $('addrCity').value.trim(),
      state: $('addrState').value.trim().toUpperCase(),
    };
    const { res, data } = await api('/api/v1/customer/addresses', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      setMsg('addressMsg', data?.error?.message || 'Não foi possível salvar o endereço.');
      return;
    }
    addressForm.reset();
    setMsg('addressMsg', 'Endereço salvo.', true);
    await loadAddresses();
  });
}

$('logoutBtn').addEventListener('click', async () => {
  await api('/api/v1/customer/auth/logout', { method: 'POST' });
  window.location.href = './login.html';
});

boot();
