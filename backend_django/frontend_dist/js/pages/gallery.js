/* Vídeos da MYLLER: um por tela, de rolar. Só o vídeo que está na tela é carregado. */
const TIKTOK_ORIGIN = 'https://www.tiktok.com';
const SETTLE_MS = 180; // quem rola depressa não carrega os vídeos do caminho
const WAIT_MS = 12000; // sem resposta nesse tempo, avisa e oferece tentar de novo
const START_MS = 2500; // player pronto que não começou sozinho: mostra o botão de tocar
const HINT_MS = 5000; // tempo do aviso "deslize" no primeiro vídeo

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
let hinted = false;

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
  return `<section class="gv-slide" data-id="${esc(v.id)}" data-state="idle" aria-label="${esc(v.title)}">
    <div class="gv-stage"><div class="gv-screen">
      ${p?.imageUrl ? `<img class="gv-cover" src="${esc(p.imageUrl)}" alt="" loading="${i < 2 ? 'eager' : 'lazy'}" decoding="async" />` : ''}
      <div class="gv-media"></div>
      <button type="button" class="gv-tap" aria-label="Tocar o vídeo"><span class="gv-play">${icon('i-sun', 'gv-play__sun')}${icon('i-play', 'gv-play__go')}</span></button>
      <div class="gv-info">
        <button type="button" class="gv-sound">${icon('i-muted', 'ico gv-sound__off')}${icon('i-sound', 'ico gv-sound__on')}<span>Ativar som</span></button>
        <h2>${esc(v.title)}</h2>
        ${p ? `<p class="gv-price">${money(p.pricePixCents)} no Pix</p>` : ''}
        ${v.description ? `<p class="gv-text">${esc(v.description)}</p>` : ''}
        ${p ? `<a class="btn gv-shop" href="/?peca=${encodeURIComponent(p.externalKey)}">Ver vestido na loja</a>` : ''}
      </div>
      <span class="gv-bar" aria-hidden="true"><i></i></span>
    </div></div>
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

function unmount(slide) {
  part(slide, 'media').replaceChildren(); // tirar o player da página também para o som
  slide.querySelector('.gv-bar i').style.transform = '';
  setState(slide, 'idle');
}

function stop() {
  clearTimeout(waitTimer);
  if (!active) return;
  unmount(active.slide);
  active = null;
}

function fail(text, retry = false) {
  const { slide } = active;
  clearTimeout(waitTimer);
  setState(slide, 'failed');
  part(slide, 'media').innerHTML = `<div class="gv-fallback" role="alert"><p>${esc(text)}</p>
    ${retry ? '<button type="button" class="btn gv-quiet" data-replay>Tentar de novo</button>' : ''}
    <button type="button" class="btn gv-shop" data-skip>Próximo vídeo</button></div>`;
}

function start(video, slide) {
  active = { video, slide };
  userPaused = false;
  soundRetry = true;
  showSound();
  const mine = active;
  if (slide.dataset.state === 'ready') {
    begin(); // já estava aberto, esperando a vez: começa na hora
    return;
  }
  setState(slide, 'loading');
  waitTimer = setTimeout(() => {
    if (mine === active) fail('O vídeo não abriu. A internet pode estar lenta, ou a publicação foi removida ou é privada.', true);
  }, WAIT_MS);
  if (!part(slide, 'frame')) mountPlayer(video, slide);
}

/** Player pronto e na tela: acerta o som e manda tocar. */
function begin() {
  const mine = active;
  send(sound ? 'unMute' : 'mute');
  send(calm.matches ? 'pause' : 'play');
  clearTimeout(waitTimer);
  waitTimer = setTimeout(() => {
    if (mine === active && ['loading', 'ready'].includes(mine.slide.dataset.state)) setState(mine.slide, 'waiting');
  }, calm.matches ? 0 : START_MS);
}

/** Abre o próximo vídeo parado e sem som, para ele começar assim que a cliente deslizar. */
function prepareNext(slide) {
  const next = slide.nextElementSibling;
  const video = videos.find((v) => v.id === next?.dataset.id);
  if (!video || part(next, 'frame') || globalThis.navigator.connection?.saveData) return;
  mountPlayer(video, next);
}

/* TikTok: player oficial sem os controles dele; a página manda tocar, pausar e o som
   (developers.tiktok.com/doc/embed-player). Sempre com autoplay=1: com 0, o player não avisa
   que está pronto nem aceita "play" (visto em 12/2026). Quem deve esperar recebe "pause". */
function mountPlayer(video, slide) {
  const frame = document.createElement('iframe');
  frame.className = 'gv-frame';
  frame.title = video.title;
  frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  frame.allowFullscreen = true;
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  frame.src = `${TIKTOK_ORIGIN}/player/v1/${encodeURIComponent(video.externalId)}?autoplay=1&controls=0&loop=1&rel=0`;
  part(slide, 'media').append(frame);
}

function send(type, slide = active?.slide) {
  const frame = slide && part(slide, 'frame');
  frame?.contentWindow.postMessage({ type, value: undefined, 'x-tiktok-player': true }, TIKTOK_ORIGIN);
}

function progress(slide, time) {
  const bar = slide.querySelector('.gv-bar i');
  const now = time?.duration > 0 ? Math.min(time.currentTime / time.duration, 1) : 0;
  // Quando o vídeo recomeça, a linha volta ao início sem deslizar para trás.
  bar.style.transition = now < Number(bar.dataset.at || 0) ? 'none' : '';
  bar.dataset.at = now;
  bar.style.transform = `scaleX(${now})`;
}

globalThis.addEventListener('message', (e) => {
  if (e.origin !== TIKTOK_ORIGIN) return;
  const slide = slides().find((s) => part(s, 'frame')?.contentWindow === e.source);
  if (!slide) return;
  let msg = e.data;
  if (typeof msg === 'string') {
    try { msg = JSON.parse(msg); } catch { return; }
  }
  if (!msg?.['x-tiktok-player']) return;

  // Próximo vídeo, ainda fora da tela: só fica pronto. Se falhar, abre do zero na vez dele.
  if (slide !== active?.slide) {
    if (msg.type === 'onPlayerReady') {
      send('mute', slide);
      send('pause', slide);
      setState(slide, 'ready');
    } else if (msg.type === 'onPlayerError') unmount(slide);
    return;
  }

  if (msg.type === 'onPlayerReady') {
    begin();
  } else if (msg.type === 'onCurrentTime') {
    progress(slide, msg.value);
  } else if (msg.type === 'onStateChange' && msg.value === 1) {
    clearTimeout(waitTimer);
    setState(slide, 'playing');
    prepareNext(slide);
    hint();
  } else if (msg.type === 'onStateChange' && msg.value === 2) {
    // Alguns celulares pausam quando o som liga sem um toque no vídeo: segue sem som.
    if (sound && !userPaused && !document.hidden && ['loading', 'ready'].includes(slide.dataset.state)) {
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
    if (code === 3002) setState(slide, 'waiting');
    else if (code < 2000) fail('Este vídeo não está mais disponível. Ele pode ter sido removido ou ser privado.');
    else fail('O vídeo não abriu agora. Tente de novo em alguns minutos.', true);
  }
});

/* ---------- Rolagem ---------- */
const position = () => Math.round(feed.scrollTop / (feed.clientHeight || 1));

function goTo(index, behavior = calm.matches ? 'instant' : 'smooth') {
  slides()[index]?.scrollIntoView({ behavior, block: 'start' });
}

/** Só na primeira vez: mostra que dá para deslizar. */
function hint() {
  if (hinted || position() > 0 || videos.length < 2) return;
  hinted = true;
  const tip = $('gv-hint');
  tip.classList.add('is-on');
  setTimeout(() => tip.classList.remove('is-on'), HINT_MS);
}

function show(slide) {
  if (active?.slide === slide) return;
  stop();
  const list = slides();
  const at = list.indexOf(slide);
  if (at > 0) {
    hinted = true;
    $('gv-hint').classList.remove('is-on');
  }
  // Um player aberto que não é o deste vídeo (a cliente voltou ou pulou) sai da página.
  list.forEach((s) => { if (s !== slide && s.querySelector('.gv-frame')) unmount(s); });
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
  settleTimer = setTimeout(() => show(entry.target), entry.target.dataset.state === 'ready' ? 0 : SETTLE_MS);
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
  } else if (e.target.closest('[data-skip]')) {
    goTo(position() + 1);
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
    videos = body.data.items.filter((v) => v.platform === 'TIKTOK');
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
