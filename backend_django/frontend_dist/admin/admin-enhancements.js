(() => {
  const byId = (id) => document.getElementById(id);
  const fmtMoney = (cents) => (Number(cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const fmtDate = (v) => (v ? new Date(v).toLocaleString('pt-BR') : '—');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));

  async function api(url, opts = {}) {
    const res = await fetch(url, { credentials: 'include', headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }, ...opts });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  async function loadPayments() {
    const list = byId('payments-list');
    if (!list) return;
    list.textContent = 'Carregando...';
    const status = byId('payments-status')?.value || '';
    const method = byId('payments-method')?.value || '';
    const q = byId('payments-q')?.value?.trim() || '';
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (method) params.set('method', method);
    if (q) params.set('q', q);
    const { res, data } = await api('/api/v1/admin/payments?' + params.toString());
    if (!res.ok || !data?.success) {
      list.innerHTML = '<div class="empty-state">Não foi possível carregar pagamentos.</div>';
      return;
    }
    const items = data.data.items || [];
    if (!items.length) { list.innerHTML = '<div class="empty-state">Nenhum pagamento encontrado.</div>'; return; }
    list.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Data</th><th>Pedido</th><th>Cliente</th><th>Método</th><th>Status</th><th>Valor</th><th>Expira</th><th>Ação</th></tr></thead><tbody>
      ${items.map((p) => `<tr>
        <td>${esc(fmtDate(p.createdAt))}</td>
        <td>${esc(p.order?.code || '—')}</td>
        <td>${esc(p.order?.customer?.fullName || '—')}</td>
        <td>${esc(p.method)}</td>
        <td>${esc(p.status)}</td>
        <td>${esc(fmtMoney(p.amountCents))}</td>
        <td>${esc(fmtDate(p.expiresAt))}</td>
        <td><button class="btn-ghost" type="button" data-payment-id="${esc(p.id)}">Ver</button></td>
      </tr>`).join('')}
    </tbody></table></div>`;
    list.querySelectorAll('[data-payment-id]').forEach((btn) => btn.addEventListener('click', () => loadPaymentDetail(btn.getAttribute('data-payment-id'))));
  }

  async function loadPaymentDetail(id) {
    const box = byId('payment-detail');
    if (!box || !id) return;
    box.innerHTML = '<div class="loading-state">Carregando detalhe...</div>';
    const { res, data } = await api('/api/v1/admin/payments/' + encodeURIComponent(id));
    if (!res.ok || !data?.success) { box.innerHTML = '<div class="empty-state">Falha ao carregar detalhe.</div>'; return; }
    const p = data.data.payment;
    box.innerHTML = `<div class="panel"><div class="panel-head"><h2>Detalhe do pagamento</h2></div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;">
        <div><strong>Pedido</strong><div>${esc(p.order?.code || '—')}</div></div>
        <div><strong>Status</strong><div>${esc(p.status)}</div></div>
        <div><strong>Método</strong><div>${esc(p.method)}</div></div>
        <div><strong>Valor</strong><div>${esc(fmtMoney(p.amountCents))}</div></div>
        <div><strong>Gerado em</strong><div>${esc(fmtDate(p.generatedAt))}</div></div>
        <div><strong>Expira em</strong><div>${esc(fmtDate(p.expiresAt))}</div></div>
        <div><strong>Pago em</strong><div>${esc(fmtDate(p.paidAt))}</div></div>
        <div><strong>ID externo (mascarado)</strong><div>${esc(p.externalIdMasked || '—')}</div></div>
        <div><strong>Status provedor</strong><div>${esc(p.metadata?.mpStatus || '—')}</div></div>
        <div><strong>Revisão</strong><div>${esc(p.metadata?.review || '—')}</div></div>
      </div></div>`;
  }

  async function loadProfile() {
    const { res, data } = await api('/api/v1/admin/auth/me');
    if (!res.ok || !data?.success) return;
    const a = data.data.admin;
    if (byId('profile-name')) byId('profile-name').value = a.name || '';
    if (byId('profile-email')) byId('profile-email').value = a.email || '';
    if (byId('admin-name')) byId('admin-name').textContent = a.name || '—';
    if (byId('admin-email')) byId('admin-email').textContent = a.email || '';
    if (byId('admin-role')) byId('admin-role').textContent = a.role || '—';
  }

  async function saveProfile(e) {
    e.preventDefault();
    const msg = byId('profile-msg');
    if (msg) msg.textContent = 'Salvando...';
    const body = { name: byId('profile-name')?.value?.trim(), email: byId('profile-email')?.value?.trim() };
    const { res, data } = await api('/api/v1/admin/auth/profile', { method: 'PATCH', body: JSON.stringify(body) });
    if (!res.ok || !data?.success) { if (msg) msg.textContent = data?.error?.message || 'Erro ao salvar perfil.'; return; }
    if (msg) msg.textContent = 'Perfil atualizado com sucesso.';
    await loadProfile();
  }

  async function savePassword(e) {
    e.preventDefault();
    const msg = byId('password-msg');
    if (msg) msg.textContent = 'Atualizando...';
    const body = {
      currentPassword: byId('password-current')?.value || '',
      newPassword: byId('password-new')?.value || '',
      confirmPassword: byId('password-confirm')?.value || '',
    };
    const { res, data } = await api('/api/v1/admin/auth/password', { method: 'POST', body: JSON.stringify(body) });
    if (!res.ok || !data?.success) { if (msg) msg.textContent = data?.error?.message || 'Erro ao atualizar senha.'; return; }
    if (msg) msg.textContent = 'Senha atualizada com sucesso.';
    ['password-current','password-new','password-confirm'].forEach((id) => { const el = byId(id); if (el) el.value = ''; });
  }

  function wire() {
    byId('refresh-payments')?.addEventListener('click', loadPayments);
    byId('payments-search')?.addEventListener('click', loadPayments);
    byId('profile-form')?.addEventListener('submit', saveProfile);
    byId('password-form')?.addEventListener('submit', savePassword);
    byId('toggle-passwords')?.addEventListener('click', () => {
      ['password-current','password-new','password-confirm'].forEach((id) => {
        const el = byId(id); if (!el) return; el.type = el.type === 'password' ? 'text' : 'password';
      });
    });
    document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = btn.getAttribute('data-view');
        if (view === 'payments') loadPayments();
        if (view === 'profile') loadProfile();
      });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
})();
