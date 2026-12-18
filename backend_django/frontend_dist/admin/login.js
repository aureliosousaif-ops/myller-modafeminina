const form = document.getElementById('login-form');
const email = document.getElementById('email');
const password = document.getElementById('password');
const errorEl = document.getElementById('login-error');
const submit = document.getElementById('login-submit');
const pwToggle = document.getElementById('pw-toggle');

function setError(msg) {
  errorEl.textContent = msg || '';
}

function setLoading(loading) {
  submit.disabled = loading;
  submit.classList.toggle('is-busy', loading);
}

pwToggle.addEventListener('click', () => {
  const show = password.type === 'password';
  password.type = show ? 'text' : 'password';
  pwToggle.textContent = show ? 'Ocultar' : 'Mostrar';
  pwToggle.setAttribute('aria-pressed', String(show));
  pwToggle.setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
  password.focus();
});

async function checkSession() {
  try {
    const res = await fetch('/api/v1/admin/auth/me', { credentials: 'include' });
    if (res.ok) window.location.replace('/admin/');
  } catch {
    // sem sessão: mostra o formulário
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('');
  const emailValue = email.value.trim();
  const passwordValue = password.value;
  if (!emailValue || !passwordValue) {
    setError('Informe e-mail e senha.');
    (emailValue ? password : email).focus();
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue)) {
    setError('Informe um e-mail válido.');
    email.focus();
    return;
  }
  setLoading(true);
  try {
    const res = await fetch('/api/v1/admin/auth/login', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: emailValue, password: passwordValue }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      setError(
        res.status === 429
          ? 'Muitas tentativas. Aguarde alguns minutos e tente novamente.'
          : data?.error?.message || 'Não foi possível entrar. Verifique os dados.',
      );
      password.select();
      return;
    }
    window.location.replace('/admin/');
  } catch {
    setError('Falha de conexão. Tente novamente.');
  } finally {
    setLoading(false);
  }
});

checkSession();
