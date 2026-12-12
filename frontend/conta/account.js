const API = '';

function $(id){ return document.getElementById(id); }
function setMsg(id, text, ok=false){ const el=$(id); el.textContent=text||''; el.className='msg ' + (text ? (ok?'ok':'err') : ''); }
function escapeHtml(v){ return String(v ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;"); }

async function api(path, options={}){
  const res = await fetch(API + path, { credentials:'include', headers:{'Content-Type':'application/json', ...(options.headers||{})}, ...options });
  const data = await res.json().catch(()=>null);
  return {res, data};
}

function showProfile(customer){
  $('authView').classList.add('hidden');
  $('profileView').classList.remove('hidden');
  $('logoutBtn').classList.remove('hidden');
  $('profileEmail').textContent = customer.email || '';
  $('profileName').value = customer.fullName || '';
  $('profilePhone').value = customer.phone || '';
}
function showAuth(){
  $('authView').classList.remove('hidden');
  $('profileView').classList.add('hidden');
  $('logoutBtn').classList.add('hidden');
}

async function loadOrders(){
  const {res,data} = await api('/api/v1/customer/orders');
  if(!res.ok){ $('ordersWrap').innerHTML = '<p class="msg err">Não foi possível carregar seus pedidos.</p>'; return; }
  const items = data?.data?.items || [];
  if(!items.length){ $('ordersWrap').innerHTML = '<p class="muted">Você ainda não possui pedidos vinculados à conta.</p>'; return; }
  $('ordersWrap').innerHTML = '<table><thead><tr><th>Código</th><th>Status</th><th>Pagamento</th><th>Total</th><th>Data</th></tr></thead><tbody>' +
    items.map(o=>`<tr><td>${escapeHtml(o.code)}</td><td>${escapeHtml(o.status)}</td><td>${escapeHtml(o.paymentStatus)}</td><td>${o.totalCents==null?'A calcular':('R$ '+(o.totalCents/100).toFixed(2).replace('.',','))}</td><td>${new Date(o.createdAt).toLocaleString('pt-BR')}</td></tr>`).join('') +
    '</tbody></table>';
}

async function boot(){
  const {res,data} = await api('/api/v1/customer/auth/me');
  if(res.ok && data?.data?.customer){ showProfile(data.data.customer); await loadOrders(); }
  else { showAuth(); }
}

$('registerForm').addEventListener('submit', async (e)=>{
  e.preventDefault(); setMsg('registerMsg','');
  const body = { fullName:$('regName').value.trim(), email:$('regEmail').value.trim(), phone:$('regPhone').value.trim(), password:$('regPassword').value, confirmPassword:$('regPassword2').value };
  const {res,data} = await api('/api/v1/customer/auth/register',{method:'POST', body:JSON.stringify(body)});
  if(!res.ok){ setMsg('registerMsg', data?.error?.message || 'Não foi possível criar a conta.'); return; }
  setMsg('registerMsg','Conta criada com sucesso.', true);
  showProfile(data.data.customer); await loadOrders();
});

$('loginForm').addEventListener('submit', async (e)=>{
  e.preventDefault(); setMsg('loginMsg','');
  const body = { email:$('loginEmail').value.trim(), password:$('loginPassword').value };
  const {res,data} = await api('/api/v1/customer/auth/login',{method:'POST', body:JSON.stringify(body)});
  if(!res.ok){ setMsg('loginMsg', data?.error?.message || 'Não foi possível entrar.'); return; }
  showProfile(data.data.customer); await loadOrders();
});

$('profileForm').addEventListener('submit', async (e)=>{
  e.preventDefault(); setMsg('profileMsg','');
  const body = { fullName:$('profileName').value.trim(), phone:$('profilePhone').value.trim() };
  const {res,data} = await api('/api/v1/customer/profile',{method:'PATCH', body:JSON.stringify(body)});
  if(!res.ok){ setMsg('profileMsg', data?.error?.message || 'Não foi possível salvar.'); return; }
  setMsg('profileMsg','Dados atualizados.', true);
  $('profileEmail').textContent = data.data.customer.email || '';
});

$('passwordForm').addEventListener('submit', async (e)=>{
  e.preventDefault(); setMsg('passwordMsg','');
  const body = { currentPassword:$('curPass').value, newPassword:$('newPass').value, confirmNewPassword:$('newPass2').value };
  const {res,data} = await api('/api/v1/customer/profile/change-password',{method:'POST', body:JSON.stringify(body)});
  if(!res.ok){ setMsg('passwordMsg', data?.error?.message || 'Não foi possível alterar a senha.'); return; }
  $('curPass').value=''; $('newPass').value=''; $('newPass2').value='';
  setMsg('passwordMsg','Senha alterada com sucesso.', true);
});

$('logoutBtn').addEventListener('click', async ()=>{
  await api('/api/v1/customer/auth/logout',{method:'POST'});
  showAuth();
  setMsg('loginMsg','Sessão encerrada.', true);
});

boot();
