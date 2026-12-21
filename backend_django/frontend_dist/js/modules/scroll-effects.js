import { contentReady } from './site-content.js?v=fad6b678d7';

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function createProgressBar() {
  const wrapper = document.createElement('div');
  wrapper.className = 'reading-progress';
  wrapper.setAttribute('aria-hidden', 'true');
  wrapper.innerHTML = '<div class="reading-progress__bar"></div>';
  document.body.prepend(wrapper);
  return wrapper.querySelector('.reading-progress__bar');
}

function enhanceText(element) {
  const text = element.textContent.trim().replace(/\s+/g, ' ');
  if (!text || element.dataset.progressiveReady) return;
  const screenReader = document.createElement('span');
  screenReader.className = 'sr-only';
  screenReader.textContent = text;
  const visual = document.createElement('span');
  visual.className = 'progressive-visual';
  visual.setAttribute('aria-hidden', 'true');
  text.split(' ').forEach((word, index, words) => {
    const span = document.createElement('span');
    span.className = 'progressive-visual__word';
    span.textContent = word;
    visual.append(span);
    if (index < words.length - 1) visual.append(document.createTextNode(' '));
  });
  element.replaceChildren(screenReader, visual);
  element.dataset.progressiveReady = 'true';
  return visual;
}

function updateProgress(bar, entries) {
  const viewport = window.innerHeight;
  const depth = reduceMotion.matches
    ? 0
    : clamp(window.scrollY / Math.max(viewport * 1.2, 1), 0, 1);
  document.documentElement.style.setProperty('--scroll-depth', depth.toFixed(3));
  entries.forEach((visual) => {
    const rect = visual.parentElement.getBoundingClientRect();
    const start = viewport * 0.9;
    const end = viewport * 0.28;
    const amount = reduceMotion.matches ? 1 : clamp((start - rect.top) / (start - end), 0, 1);
    const words = [...visual.querySelectorAll('.progressive-visual__word')];
    const visibleCount = Math.ceil(amount * words.length);
    words.forEach((word, index) => word.classList.toggle('is-on', index < visibleCount));
  });
  if (bar)
    bar.style.transform = `scaleX(${document.documentElement.scrollHeight <= viewport ? 1 : window.scrollY / (document.documentElement.scrollHeight - viewport)})`;
}

// Os textos do CMS entram antes de quebrar as frases em palavras.
let visuals = [];
const progressBar = createProgressBar();
let ticking = false;

function refresh() {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => {
    ticking = false;
    updateProgress(progressBar, visuals);
  });
}

refresh();
window.addEventListener('scroll', refresh, { passive: true });
window.addEventListener('resize', refresh, { passive: true });
reduceMotion.addEventListener?.('change', refresh);

contentReady.finally(() => {
  visuals = [
    ...document.querySelectorAll('#sobre .about__text > p:not(.eyebrow), .nl__lead, .section-sub'),
  ]
    .map(enhanceText)
    .filter(Boolean);
  refresh();
});
