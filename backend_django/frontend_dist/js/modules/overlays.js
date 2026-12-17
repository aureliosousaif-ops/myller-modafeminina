const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

export function createOverlayController({ document, window, menuButton, menuLayer }) {
  const layerStack = [];
  const backgroundNodes = Array.from(document.querySelectorAll('body > *:not(.layer):not(script)'));
  let lockCount = 0;
  let pendingFocusTimer = null;

  function syncBackgroundInert() {
    const active = layerStack[layerStack.length - 1] || null;
    backgroundNodes.forEach((node) => node.toggleAttribute('inert', Boolean(active)));
    document
      .querySelectorAll('.layer')
      .forEach((layer) => layer.toggleAttribute('inert', layer !== active));
  }

  syncBackgroundInert();

  function lockScroll() {
    if (lockCount++ === 0) {
      const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
      document.documentElement.style.setProperty('--sbw', `${scrollbarWidth}px`);
      document.documentElement.classList.add('is-locked');
    }
  }

  function unlockScroll() {
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount === 0) document.documentElement.classList.remove('is-locked');
  }

  function syncExpanded() {
    menuButton.setAttribute('aria-expanded', String(menuLayer.classList.contains('is-open')));
  }

  function openLayer(layer, focusSelector) {
    if (layer.classList.contains('is-open')) return;
    layer._returnFocus = document.activeElement;
    layer.classList.add('is-open');
    layer.setAttribute('aria-hidden', 'false');
    layerStack.push(layer);
    syncBackgroundInert();
    lockScroll();
    syncExpanded();
    const target =
      (focusSelector && layer.querySelector(focusSelector)) ||
      layer.querySelector('[data-close]:not(.layer__scrim)') ||
      layer.querySelector(FOCUSABLE);
    clearTimeout(pendingFocusTimer);
    pendingFocusTimer = setTimeout(() => {
      pendingFocusTimer = null;
      if (layer.classList.contains('is-open') && target) target.focus({ preventScroll: true });
    }, 50);
  }

  function closeLayer(layer) {
    if (!layer?.classList.contains('is-open')) return;
    clearTimeout(pendingFocusTimer);
    pendingFocusTimer = null;
    layer.classList.remove('is-open');
    layer.setAttribute('aria-hidden', 'true');
    const index = layerStack.indexOf(layer);
    if (index > -1) layerStack.splice(index, 1);
    syncBackgroundInert();
    unlockScroll();
    syncExpanded();
    const returnFocus = layer._returnFocus;
    if (returnFocus && document.contains(returnFocus) && returnFocus.focus) {
      returnFocus.focus({ preventScroll: true });
    }
  }

  function closeAllLayers() {
    layerStack.slice().forEach(closeLayer);
  }

  function focusables(root) {
    return Array.from(root.querySelectorAll(FOCUSABLE)).filter(
      (element) => element.getClientRects().length > 0,
    );
  }

  document.addEventListener('keydown', (event) => {
    const top = layerStack[layerStack.length - 1];
    if (!top) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeLayer(top);
      return;
    }
    if (event.key !== 'Tab') return;
    const focusableElements = focusables(top);
    if (!focusableElements.length) {
      event.preventDefault();
      return;
    }
    const first = focusableElements[0];
    const last = focusableElements[focusableElements.length - 1];
    if (!top.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  document.addEventListener('click', (event) => {
    const target = event.target instanceof window.Element ? event.target : null;
    const closeButton = target?.closest('[data-close]');
    const layer = closeButton?.closest('.layer');
    if (layer) closeLayer(layer);
  });

  return { openLayer, closeLayer, closeAllLayers };
}
