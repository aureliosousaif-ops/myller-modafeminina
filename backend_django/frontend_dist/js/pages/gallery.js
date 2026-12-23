/* Vídeos da MYLLER: um por tela, de rolar. Só o vídeo que está na tela é carregado. */
const TIKTOK_ORIGIN = 'https://www.tiktok.com';
const INSTAGRAM_SCRIPT = 'https://www.instagram.com/embed.js';
const SETTLE_MS = 180; // quem rola depressa não carrega os vídeos do caminho
const WAIT_MS = 12000; // sem resposta nesse tempo, oferece a publicação original
const START_MS = 2500; // player pronto que não começou sozinho: mostra o botão de tocar

const $ = (id) => document.getElementById(id);
const feed = $('gv-feed');
const nav = $('gv-nav');
const calm = globalThis.matchMedia('(prefers-reduced-motion: reduce)');

let videos = [];
let active = null; // { video, slide }
let sound = false; // começa sem som; a escolha vale para os próximos vídeos
let soundRetry = false;
let userPaused = false;
let resume = false;
let settleTimer = 0;
let waitTimer = 0;

function esc(v) {
  return String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
function money(cents) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((Number(cents) || 0) / 100);
}
const icon = (name, cls = 'ico') => `<svg class="${cls}" aria-hidden="true"><use href="#${name}" /></svg>`;
const slides = () => [...feed.querySelectorAll('.gv-slide')];
const part = (slide, name) => slide.querySelector(`.gv-${name}`);

/* ---------- Montagem ---------- */
function slideHtml(v, i) {
  const p = v.product;
  return `<section class="gv-slide" data-id="${esc(v.id)}" data-kind="${v.platform === 'TIKTOK' ? 'full' : 'card'}" data-state="idle" aria-label="${esc(v.title)}">
    <div class="gv-stage"><div class="gv-screen">
      ${p?.imageUrl ? `<img class="gv-cover" src="${esc(p.imageUrl)}" alt="" loading="${i < 2 ? 'eager' : 'lazy'}" decoding="async" />` : ''}
      <div class="gv-media"></div>
      <button type="button" class="gv-tap" aria-label="Tocar o vídeo"><span class="gv-play">${icon('i-sun', 'gv-play__sun')}${icon('i-play', 'gv-play__go')}</span></button>
      <button type="button" class="gv-sound">${icon('i-muted', 'ico gv-sound__off')}${icon('i-sound', 'ico gv-sound__on')}<span>Ativar som</span></button>
    </div></div>
    <div class="gv-info">
      <h2>${esc(v.title)}</h2>
      ${p ? `<p class="gv-price">${money(p.pricePixCents)} no Pix</p>` : ''}
      ${v.description ? `<p class="gv-text">${esc(v.description)}</p>` : ''}
      ${p ? `<a class="btn gv-shop" href="/?peca=${encodeURIComponent(p.externalKey)}">Ver vestido na loja</a>` : ''}
    </div>
  </section>`;
}

const noticeHtml = (title, text, action) =>
  `<section class="gv-slide gv-end">${icon('i-sun', 'gv-end__sun')}<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="gv-end__actions">${action}</div></section>`;
const SHOP_LINK = '<a class="btn gv-shop" href="/">Ir para a loja</a>';

function render() {
  const title = '<h1 class="sr-only">Vídeos dos vestidos da MYLLER</h1>';
  feed.innerHTML = title + (videos.length
    ? videos.map(slideHtml).join('') + noticeHtml('Você viu todos os vídeos', 'Gostou de algum? Ele está esperando por você na loja.', `${SHOP_LINK}<button type="button" class="btn gv-quiet" data-first>Ver de novo</button>`)
    : noticeHtml('Os primeiros vídeos estão chegando', 'Enquanto isso, veja os vestidos na loja.', SHOP_LINK));
  feed.setAttribute('aria-busy', 'false');
  nav.hidden = !videos.length;
  // Foto que não abre: fica o tecido desenhado por baixo.
  feed.querySelectorAll('.gv-cover').forEach((img) => img.addEventListener('error', () => img.remove(), { once: true }));
}

/* ---------- Vídeo da tela ---------- */
function setState(slide, state) {
  slide.dataset.state = state;
  part(slide, 'tap').setAttribute('aria-label', state === 'playing' ? 'Pausar o vídeo' : 'Tocar o vídeo');
}

function showSound() {
  feed.dataset.sound = sound ? 'on' : 'off';
  if (active) part(active.slide, 'sound').setAttribute('aria-label', sound ? 'Tirar o som' : 'Ativar som');
}

function stop() {
  clearTimeout(waitTimer);
  if (!active) return;
  part(active.slide, 'media').replaceChildren(); // tirar o player da página também para o som
  setState(active.slide, 'idle');
  active = null;
}

function fail(text, retry = false) {
  const { video, slide } = active;
  clearTimeout(waitTimer);
  setState(slide, 'failed');
  part(slide, 'media').innerHTML = `<div class="gv-fallback" role="alert"><p>${esc(text)}</p>
    ${retry ? '<button type="button" class="btn gv-quiet" data-replay>Tentar de novo</button>' : ''}
    <a class="btn gv-shop" href="${esc(video.url)}" target="_blank" rel="noopener noreferrer">Ver publicação original</a></div>`;
}

function start(video, slide) {
  active = { video, slide };
  userPaused = false;
  soundRetry = true;
  setState(slide, 'loading');
  showSound();
  const mine = active;
  waitTimer = setTimeout(() => {
    if (mine === active) fail('O vídeo não abriu. A internet pode estar lenta, ou a publicação foi removida ou é privada.', true);
  }, WAIT_MS);
  if (video.platform === 'TIKTOK') mountTikTok(video, slide);
  else mountInstagram(mine);
}

/* TikTok: player oficial sem os controles dele; a página manda tocar, pausar e o som
   (developers.tiktok.com/doc/embed-player). */
function mountTikTok(video, slide) {
  const frame = document.createElement('iframe');
  frame.className = 'gv-frame';
  frame.title = video.title;
  frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  frame.allowFullscreen = true;
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  frame.src = `${TIKTOK_ORIGIN}/player/v1/${encodeURIComponent(video.externalId)}?autoplay=${calm.matches ? 0 : 1}&controls=0&loop=1&rel=0`;
  part(slide, 'media').append(frame);
}

function send(type) {
  const frame = active && part(active.slide, 'frame');
  frame?.contentWindow.postMessage({ type, value: undefined, 'x-tiktok-player': true }, TIKTOK_ORIGIN);
}

globalThis.addEventListener('message', (e) => {
  const frame = active && part(active.slide, 'frame');
  if (!frame || e.origin !== TIKTOK_ORIGIN || e.source !== frame.contentWindow) return;
  let msg = e.data;
  if (typeof msg === 'string') {
    try { msg = JSON.parse(msg); } catch { return; }
  }
  if (!msg?.['x-tiktok-player']) return;
  const { slide } = active;
  const mine = active;

  if (msg.type === 'onPlayerReady') {
    clearTimeout(waitTimer);
    send(sound ? 'unMute' : 'mute');
    waitTimer = setTimeout(() => {
      if (mine === active && slide.dataset.state === 'loading') setState(slide, 'paused');
    }, START_MS);
  } else if (msg.type === 'onStateChange' && msg.value === 1) {
    clearTimeout(waitTimer);
    setState(slide, 'playing');
  } else if (msg.type === 'onStateChange' && msg.value === 2) {
    // Alguns celulares pausam quando o som liga sem um toque no vídeo: segue sem som.
    if (sound && !userPaused && !document.hidden && slide.dataset.state === 'loading') {
      sound = false;
      showSound();
      send('mute');
      send('play');
      return;
    }
    setState(slide, 'paused');
  } else if (msg.type === 'onMute' && msg.value === true && sound) {
    if (soundRetry) {
      soundRetry = false;
      send('unMute');
    } else {
      sound = false;
      showSound();
    }
  } else if (msg.type === 'onPlayerError') {
    const code = Number(msg.value?.errorCode);
    // 3002 = o navegador bloqueou o início automático. 1xxx = não existe ou é privado. O resto é do momento.
    if (code === 3002) setState(slide, 'paused');
    else if (code < 2000) fail('Este vídeo não está mais disponível. Ele pode ter sido removido ou ser privado.');
    else fail('O vídeo não abriu agora. Tente de novo em alguns minutos.', true);
  }
});

/* Instagram: o Reel só toca com o cartão oficial, que pede um toque da cliente. */
let instagramScript = null;
function loadInstagram() {
  instagramScript ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = INSTAGRAM_SCRIPT;
    s.async = true;
    s.onload = resolve;
    s.onerror = () => { instagramScript = null; s.remove(); reject(new Error('embed.js')); };
    document.head.append(s);
  });
  return instagramScript;
}

/** O cartão aparece inteiro (sem cortar nada): ele é reduzido até caber na tela. */
function fitCard(box) {
  const room = box.parentElement;
  if (!room || !box.offsetHeight) return;
  box.style.transform = `scale(${Math.min(room.clientWidth / box.offsetWidth, room.clientHeight / box.offsetHeight, 1)})`;
}
const cardSizes = new globalThis.ResizeObserver(() => {
  const box = active && part(active.slide, 'insta');
  if (box) fitCard(box);
});

async function mountInstagram(mine) {
  const box = document.createElement('div');
  box.className = 'gv-insta';
  const quote = document.createElement('blockquote');
  quote.className = 'instagram-media';
  quote.dataset.instgrmPermalink = mine.video.url;
  quote.dataset.instgrmVersion = '14';
  box.append(quote);
  const media = part(mine.slide, 'media');
  media.append(box);
  cardSizes.disconnect();
  cardSizes.observe(box);
  cardSizes.observe(media);
  try {
    await loadInstagram();
  } catch {
    if (mine === active) fail('O vídeo não abriu neste navegador. Pode ser um bloqueador de anúncios.', true);
    return;
  }
  if (mine !== active) return;
  // O script oficial troca o bloco pelo cartão e marca o quadro quando ele aparece.
  const watcher = new globalThis.MutationObserver(() => {
    if (!box.querySelector('iframe.instagram-media-rendered')) return;
    watcher.disconnect();
    if (mine !== active) return;
    clearTimeout(waitTimer);
    setState(mine.slide, 'playing');
  });
  watcher.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  globalThis.instgrm?.Embeds?.process();
}

/* ---------- Rolagem ---------- */
const position = () => Math.round(feed.scrollTop / (feed.clientHeight || 1));

function goTo(index, behavior = calm.matches ? 'instant' : 'smooth') {
  slides()[index]?.scrollIntoView({ behavior, block: 'start' });
}

function show(slide) {
  if (active?.slide === slide) return;
  stop();
  const list = slides();
  const at = list.indexOf(slide);
  $('gv-prev').disabled = at <= 0;
  $('gv-next').disabled = at >= list.length - 1;
  const video = videos.find((v) => v.id === slide.dataset.id);
  // O endereço acompanha o vídeo: dá para compartilhar e voltar da loja no mesmo lugar.
  globalThis.history.replaceState(null, '', video && at > 0 ? `?video=${encodeURIComponent(video.id)}` : globalThis.location.pathname);
  // Leitor de tela: avisa qual vídeo está na tela.
  $('gv-now').textContent = video ? `${video.title}, vídeo ${at + 1} de ${videos.length}` : '';
  if (video) start(video, slide);
}

const inView = new globalThis.IntersectionObserver((entries) => {
  const entry = entries.find((e) => e.intersectionRatio >= 0.6);
  if (!entry) return;
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => show(entry.target), SETTLE_MS);
}, { root: feed, threshold: 0.6 });

$('gv-prev').addEventListener('click', () => goTo(position() - 1));
$('gv-next').addEventListener('click', () => goTo(position() + 1));
document.addEventListener('keydown', (e) => {
  const delta = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1 }[e.key];
  if (!delta || nav.hidden || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();
  goTo(position() + delta);
});

feed.addEventListener('click', (e) => {
  if (e.target.closest('[data-first]')) goTo(0);
  if (e.target.closest('[data-reload]')) load();
  if (!active?.slide.contains(e.target)) return; // botão de um vídeo que ainda não é o da tela
  if (e.target.closest('.gv-tap')) {
    userPaused = active.slide.dataset.state === 'playing';
    send(userPaused ? 'pause' : 'play');
  } else if (e.target.closest('.gv-sound')) {
    sound = !sound;
    soundRetry = false;
    showSound();
    send(sound ? 'unMute' : 'mute');
  } else if (e.target.closest('[data-replay]')) {
    const { video, slide } = active;
    stop();
    start(video, slide);
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    resume = active?.slide.dataset.state === 'playing';
    if (resume) send('pause');
  } else if (resume) {
    send('play');
  }
});

async function load() {
  inView.disconnect();
  try {
    const res = await fetch('/api/v1/public/gallery');
    const body = await res.json();
    if (!res.ok || !body?.success) throw new Error('gallery');
    videos = body.data.items.filter((v) => /^https:\/\//.test(v.url));
  } catch {
    nav.hidden = true;
    feed.setAttribute('aria-busy', 'false');
    feed.innerHTML = noticeHtml('Não foi possível carregar os vídeos', 'Confira sua internet e tente de novo.', '<button type="button" class="btn gv-shop" data-reload>Tentar de novo</button>');
    return;
  }
  render();
  const wanted = new globalThis.URLSearchParams(globalThis.location.search).get('video');
  const at = videos.findIndex((v) => v.id === wanted);
  if (at > 0) goTo(at, 'instant');
  slides().forEach((slide) => inView.observe(slide));
}

showSound();
load();
