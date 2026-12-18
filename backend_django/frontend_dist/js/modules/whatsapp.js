import { CONFIG } from '../config.js?v=b0f1048ea4';

export const waLink = (text) =>
  'https://wa.me/' + CONFIG.whatsapp + '?text=' + encodeURIComponent(text);
