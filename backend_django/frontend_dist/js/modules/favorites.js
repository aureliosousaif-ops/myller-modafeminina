/* Favoritos da cliente: ficam na conta (API Django), não no navegador. */

export const FAVORITES_ENDPOINT = '/api/v1/store/me/favorites';

/** Endereço de login que volta para a página atual. */
export function loginUrl(loc = globalThis.location) {
  const next = `${loc?.pathname || '/'}${loc?.search || ''}`;
  return `/conta/login/?next=${encodeURIComponent(next.startsWith('/') ? next : '/')}`;
}

export function createFavorites({ fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  const keys = new Set();
  let logged = false;

  async function load() {
    try {
      const res = await fetchImpl(FAVORITES_ENDPOINT, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      const data = await res.json().catch(() => null);
      logged = res.ok && Boolean(data?.success);
      keys.clear();
      if (logged) (data.data?.keys || []).forEach((k) => keys.add(String(k)));
    } catch {
      logged = false;
      keys.clear();
    }
    return logged;
  }

  /** Liga/desliga. Retorna { ok, favorite, needLogin, message }. */
  async function toggle(id) {
    const key = String(id);
    if (!logged) return { ok: false, needLogin: true };
    const want = !keys.has(key);
    if (want) keys.add(key);
    else keys.delete(key);
    try {
      const res = await fetchImpl(`${FAVORITES_ENDPOINT}/${encodeURIComponent(key)}`, {
        method: want ? 'PUT' : 'DELETE',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        logged = false;
        keys.delete(key);
        return { ok: false, needLogin: true };
      }
      if (!res.ok || !data?.success) throw new Error(data?.error?.message || 'FAVORITE_FAILED');
      return { ok: true, favorite: want };
    } catch (err) {
      if (want) keys.delete(key);
      else keys.add(key);
      const message =
        err instanceof Error && !(err instanceof TypeError) && !err.message.startsWith('FAVORITE')
          ? err.message
          : '';
      return {
        ok: false,
        favorite: !want,
        message: message || 'Não foi possível salvar o favorito.',
      };
    }
  }

  return Object.freeze({
    load,
    toggle,
    has: (id) => keys.has(String(id)),
    get keys() {
      return [...keys];
    },
    get logged() {
      return logged;
    },
  });
}

/** Marca todos os botões de coração da página conforme a lista. */
export function paintFavoriteButtons(favorites, root = globalThis.document) {
  root?.querySelectorAll('[data-fav]').forEach((btn) => {
    const on = favorites.has(btn.dataset.fav);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const name = btn.dataset.favName || 'esta peça';
    btn.setAttribute('aria-label', on ? `Remover ${name} dos favoritos` : `Favoritar ${name}`);
  });
}
