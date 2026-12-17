const form = document.getElementById('login-form');
const email = document.getElementById('email');
const password = document.getElementById('password');
const errorEl = document.getElementById('login-error');
const submit = document.getElementById('login-submit');

function setError(msg) { errorEl.textContent = msg || ''; }
function setLoading(loading) {
  submit.disabled = loading;
  submit.textContent = loading ? 'Entrando...' : 'Entrar';
}

async function checkSession() {
  try {
    const res = await fetch('/api/v1/admin/auth/me', { credentials: 'include' });
    if (res.ok) {
      window.location.replace('/admin/');
    }
  } catch {
    // ignore - show login
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  setError('');
  const emailValue = email.value.trim();
  const passwordValue = password.value;
  if (!emailValue || !passwordValue) {
    setError('Informe e-mail e senha.');
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue)) {
    setError('Informe um e-mail válido.');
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
      const msg = data?.error?.message || 'Não foi possível entrar. Verifique os dados.';
      setError(msg);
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
