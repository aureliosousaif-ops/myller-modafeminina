import { $, api, getCurrentCustomer, getNextFromUrl, setMsg } from './shared.js';

const form = $('loginForm');
const submitBtn = $('submitBtn');
const toggle = $('togglePassword');
const password = $('password');
const next = getNextFromUrl();

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

toggle.addEventListener('click', () => {
  const show = password.type === 'password';
  password.type = show ? 'text' : 'password';
  toggle.textContent = show ? 'Ocultar' : 'Mostrar';
  toggle.setAttribute('aria-pressed', String(show));
});

async function boot() {
  const customer = await getCurrentCustomer();
  if (customer) {
    window.location.replace(next);
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setMsg('msg', '');

  const email = $('email').value.trim();
  const pass = password.value;
  if (!email || !isValidEmail(email)) {
    setMsg('msg', 'Informe um e-mail válido.');
    $('email').focus();
    return;
  }
  if (!pass) {
    setMsg('msg', 'Informe sua senha.');
    password.focus();
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Entrando...';
  try {
    const { res, data } = await api('/api/v1/customer/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: pass }),
    });
    if (!res.ok) {
      setMsg('msg', data?.error?.message || 'Não foi possível entrar.');
      return;
    }
    setMsg('msg', 'Login realizado. Redirecionando...', true);
    window.location.href = next;
  } catch {
    setMsg('msg', 'Não foi possível entrar. Tente novamente.');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Entrar';
  }
});

// Preserve next for register link
const reg = document.getElementById('goRegister');
if (reg) {
  const params = new URLSearchParams(window.location.search);
  const n = params.get('next');
  if (n) reg.href = `./cadastro.html?next=${encodeURIComponent(n)}`;
}

boot();
