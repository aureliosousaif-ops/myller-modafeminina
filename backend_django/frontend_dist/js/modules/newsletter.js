const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function initNewsletter({
  form,
  input,
  message,
  endpoint,
  createWhatsAppLink,
  request = fetch,
  openWindow = window.open.bind(window),
}) {
  const show = (text, type) => {
    message.className = `nl__msg${type ? ` is-${type}` : ''}`;
    message.innerHTML =
      type === 'success'
        ? '<svg class="ico" aria-hidden="true"><use href="#i-check"/></svg><span></span>'
        : '<span></span>';
    message.querySelector('span').textContent = text;
  };

  async function submit(event) {
    event.preventDefault();
    const email = input.value.trim().toLowerCase();
    input.removeAttribute('aria-invalid');
    if (!EMAIL_PATTERN.test(email)) {
      input.setAttribute('aria-invalid', 'true');
      show('Digite um e-mail válido, como nome@email.com.', 'error');
      input.focus();
      return;
    }

    try {
      if (endpoint) {
        const response = await request(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        });
        if (!response.ok) throw new Error('newsletter request failed');
        show('Cadastro confirmado! Você vai receber nossas novidades em primeira mão.', 'success');
      } else {
        const messageText = `Olá! Quero receber novidades da MYLLER. Meu e-mail é ${email}.`;
        if (!openWindow(createWhatsAppLink(messageText), '_blank', 'noopener,noreferrer')) {
          throw new Error('newsletter WhatsApp window blocked');
        }
        show('Abrimos o WhatsApp para confirmar seu cadastro.', 'success');
      }
      form.reset();
    } catch {
      show(
        'Não foi possível concluir agora. Tente novamente ou fale conosco pelo WhatsApp.',
        'error',
      );
    }
  }

  form.addEventListener('submit', submit);
  input.addEventListener('input', () => input.removeAttribute('aria-invalid'));
  return () => form.removeEventListener('submit', submit);
}
