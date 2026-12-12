export const API = '';

export function $(id) {
  return document.getElementById(id);
}

export function setMsg(id, text, ok = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = text || '';
  el.className = 'msg ' + (text ? (ok ? 'ok' : 'err') : '');
}

export function escapeHtml(v) {
  return String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export async function api(path, options = {}) {
  const res = await fetch(API + path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => null);
  return { res, data };
}

export async function getCurrentCustomer() {
  const { res, data } = await api('/api/v1/customer/auth/me');
  if (res.ok && data?.data?.customer) return data.data.customer;
  return null;
}

export function safeNext(next) {
  if (!next) return './';
  // only allow local relative paths inside /conta/
  if (next === './' || next === './index.html' || next === 'index.html') return './';
  if (next.startsWith('../')) return next;
  return './';
}

export function getNextFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return safeNext(params.get('next'));
}
