/* Link "Painel administrativo": só aparece quando o servidor confirma a sessão
   administrativa e o acesso ao painel. O bloqueio real de /admin/ é feito no Django. */
(function () {
  const links = document.querySelectorAll('[data-admin-link]');
  if (!links.length) return;
  const show = (visible) => {
    links.forEach((el) => {
      el.hidden = !visible;
      el.setAttribute('aria-hidden', String(!visible));
    });
  };
  show(false);
  fetch('/api/v1/admin/auth/me', { credentials: 'include' })
    .then((res) => res.json().then((data) => ({ res, data })))
    .then(({ res, data }) => {
      const admin = data && data.data && data.data.admin;
      show(Boolean(res.ok && data.success && admin && admin.canAccessAdminPanel === true));
    })
    .catch(() => show(false));
})();
