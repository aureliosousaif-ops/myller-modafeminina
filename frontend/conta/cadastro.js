import { $, api, getCurrentCustomer, getNextFromUrl, setMsg } from './shared.js';

const form = $('registerForm');
const submitBtn = $('submitBtn');
const next = getNextFromUrl();

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function localPasswordIssue(password) {
  if (password.length < 12) return 'A senha deve ter pelo menos 12 caracteres.';
  if (
    !/[A-Z]/.test(password) ||
    !/[a-z]/.test(password) ||
    !/[0-9]/.test(password) ||
    !/[^A-Za-z0-9]/.test(password)
  ) {
    return 'A senha deve conter letra maiúscula, minúscula, número e símbolo.';
  }
  return null;
}

function wireToggle(btnId, inputId) {
  const btn = $(btnId);
  const input = $(inputId);
  btn.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.textContent = show ? 'Ocultar' : 'Mostrar';
    btn.setAttribute('aria-pressed', String(show));
  });
}
wireToggle('togglePassword', 'password');
wireToggle('toggleConfirm', 'confirmPassword');

async function boot() {
  const customer = await getCurrentCustomer();
  if (customer) window.location.replace(next);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setMsg('msg', '');

  const fullName = $('fullName').value.trim();
  const email = $('email').value.trim();
  const phone = $('phone').value.trim();
  const password = $('password').value;
  const confirmPassword = $('confirmPassword').value;

  if (fullName.length < 2) {
    setMsg('msg', 'Informe seu nome completo.');
    $('fullName').focus();
    return;
  }
  if (!isValidEmail(email)) {
    setMsg('msg', 'Informe um e-mail válido.');
    $('email').focus();
    return;
  }
  if (phone.length < 8) {
    setMsg('msg', 'Informe um telefone válido.');
    $('phone').focus();
    return;
  }
  const passIssue = localPasswordIssue(password);
  if (passIssue) {
    setMsg('msg', passIssue);
    $('password').focus();
    return;
  }
  if (password !== confirmPassword) {
    setMsg('msg', 'A confirmação de senha não confere.');
    $('confirmPassword').focus();
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Criando conta...';
  try {
    const { res, data } = await api('/api/v1/customer/auth/register', {
      method: 'POST',
      body: JSON.stringify({ fullName, email, phone, password, confirmPassword }),
    });
    if (!res.ok) {
      setMsg('msg', data?.error?.message || 'Não foi possível criar a conta.');
      return;
    }
    setMsg('msg', 'Conta criada com sucesso. Redirecionando...', true);
    window.location.href = next;
  } catch {
    setMsg('msg', 'Não foi possível criar a conta. Tente novamente.');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Criar conta';
  }
});

// Preserve next for login link
const loginLink = document.getElementById('goLogin');
if (loginLink) {
  const params = new URLSearchParams(window.location.search);
  const n = params.get('next');
  if (n) loginLink.href = `./login.html?next=${encodeURIComponent(n)}`;
}

boot();
