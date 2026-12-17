import { CONFIG } from '../config.js';

export const waLink = (text) =>
  'https://wa.me/' + CONFIG.whatsapp + '?text=' + encodeURIComponent(text);
