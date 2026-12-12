import { $, api, setMsg } from './shared.js';

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

$('requestForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  setMsg('reqMsg', '');
  const email = $('reqEmail').value.trim();
  if (!isValidEmail(email)) {
    setMsg('reqMsg', 'Informe um e-mail válido.');
    return;
  }
  const btn = $('reqBtn');
  btn.disabled = true;
  btn.textContent = 'Enviando...';
  try {
    const { res, data } = await api('/api/v1/customer/auth/claim/request', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    if (!res.ok) {
      setMsg('reqMsg', data?.error?.message || 'Não foi possível processar a solicitação.');
      return;
    }
    setMsg(
      'reqMsg',
      data?.data?.message ||
        'Se a conta existir e puder ser ativada, as instruções serão processadas.',
      true,
    );
  } catch {
    setMsg('reqMsg', 'Não foi possível processar a solicitação.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Solicitar';
  }
});

$('confirmForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  setMsg('confMsg', '');
  const email = $('confEmail').value.trim();
  const token = $('confToken').value.trim();
  const password = $('confPass').value;
  const confirmPassword = $('confPass2').value;
  if (!isValidEmail(email)) {
    setMsg('confMsg', 'Informe um e-mail válido.');
    return;
  }
  if (token.length < 16) {
    setMsg('confMsg', 'Informe o token de ativação.');
    return;
  }
  if (password !== confirmPassword) {
    setMsg('confMsg', 'A confirmação de senha não confere.');
    return;
  }
  const btn = $('confBtn');
  btn.disabled = true;
  btn.textContent = 'Ativando...';
  try {
    const { res, data } = await api('/api/v1/customer/auth/claim/confirm', {
      method: 'POST',
      body: JSON.stringify({ email, token, password, confirmPassword }),
    });
    if (!res.ok) {
      setMsg('confMsg', data?.error?.message || 'Não foi possível ativar a conta.');
      return;
    }
    setMsg('confMsg', 'Conta ativada. Redirecionando...', true);
    window.location.href = './';
  } catch {
    setMsg('confMsg', 'Não foi possível ativar a conta.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Ativar conta';
  }
});
