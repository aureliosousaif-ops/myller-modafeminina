const grid = document.getElementById('gallery-grid');
const status = document.getElementById('gallery-status');
const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[char],
  );

function renderMedia(item) {
  const media =
    item.mediaType === 'video'
      ? `<video controls preload="metadata" playsinline aria-label="${escapeHtml(item.altText || item.caption || 'Vídeo MYLLER')}"><source src="${escapeHtml(item.url)}" type="${escapeHtml(item.contentType)}"></video>`
      : `<img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.altText || item.caption || 'Editorial MYLLER')}" loading="lazy">`;
  const product = item.product
    ? `<a class="product-link" href="/?produto=${encodeURIComponent(item.product.key)}">VER PRODUTO</a>`
    : '';
  return `<figure class="gallery-card">${media}<figcaption>${escapeHtml(item.caption || '')}${product}</figcaption></figure>`;
}

try {
  const response = await fetch('/api/v1/gallery?limit=48', {
    headers: { Accept: 'application/json' },
  });
  const payload = await response.json();
  if (!response.ok || !payload?.success) throw new Error('gallery unavailable');
  const items = payload.data.items || [];
  grid.innerHTML = items.map(renderMedia).join('');
  status.textContent = items.length
    ? `${items.length} momentos MYLLER`
    : 'Novas histórias em breve.';
} catch {
  status.textContent = 'Não foi possível carregar a galeria. Tente novamente mais tarde.';
}
