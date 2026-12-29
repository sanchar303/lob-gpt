/*
 * Lob app configuration. Update these values once after creating your
 * Cloudflare services and GitHub repository.
 *
 * API_BASE: your Worker URL, e.g. https://lob-api.YOUR-SUBDOMAIN.workers.dev
 * WEB_BASE: your Pages URL, e.g. https://lob-gpt.pages.dev
 * APK_URL: public direct APK URL. For the automatic GitHub Release workflow,
 *          use https://github.com/sanchar303/lob-gpt/releases/latest/download/Lob.apk
 */
window.LOB_CONFIG = {
  API_BASE: 'https://lob-api.koirala57111.workers.dev',
  WEB_BASE: 'https://lob-gpt.pages.dev',
  APK_URL: 'https://github.com/sanchar303/lob-gpt/releases/latest/download/Lob.apk',
  ICE_SERVERS: [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:443'] },
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }
  ]
};
