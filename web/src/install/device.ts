/** Appareil et navigateur, d'après ce qu'ils disent d'eux-mêmes. Fonctions pures. */
export interface Device {
  system: 'android' | 'iphone' | 'ipad' | 'other';
  /** Navigateur intégré d'une autre application : rien ne peut s'installer depuis là. */
  isEmbedded: boolean;
  /** Où Safari range « Partager » ; `null` pour un autre navigateur, où l'on ne sait pas. */
  shareButton: 'top-right' | 'bottom-right' | 'bottom' | null;
}

/** Applications qui se nomment dans leur navigateur intégré. */
const KNOWN_APPS = /\b(FBAN|FBAV|FB_IAB|Instagram|Line\/|MicroMessenger|Snapchat|LinkedInApp|WhatsApp|Twitter for iPhone)/;
const OTHER_IOS_BROWSERS = /\b(CriOS|FxiOS|EdgiOS|OPiOS|OPT|GSA|DuckDuckGo|Brave|YaBrowser)\b/;

export function detectDevice({ userAgent, maxTouchPoints }: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>): Device {
  if (/Android/.test(userAgent)) {
    return { system: 'android', isEmbedded: /;\s*wv\)/.test(userAgent) || KNOWN_APPS.test(userAgent), shareButton: null };
  }
  // Un iPad se présente comme un Mac, qui n'a pas d'écran tactile.
  const system = /iPhone|iPod/.test(userAgent) ? 'iphone' : /iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1) ? 'ipad' : 'other';
  if (system === 'other') return { system, isEmbedded: false, shareButton: null };
  // Tous les vrais navigateurs d'iOS se disent « Safari » ; une vue web ne le fait pas.
  const isEmbedded = KNOWN_APPS.test(userAgent) || !/\bSafari\//.test(userAgent);
  const version = Number(/\bVersion\/(\d+)/.exec(userAgent)?.[1] ?? 0);
  const isSafari = !isEmbedded && version > 0 && !OTHER_IOS_BROWSERS.test(userAgent);
  return { system, isEmbedded, shareButton: !isSafari ? null : system === 'ipad' ? 'top-right' : version >= 26 ? 'bottom-right' : 'bottom' };
}

export const isApple = ({ system }: Device): boolean => system === 'iphone' || system === 'ipad';

const HIDDEN_MS = 30 * 24 * 60 * 60 * 1000;

interface BannerContext {
  device: Device;
  /** Page ouverte dans l'application installée. */
  isStandalone: boolean;
  /** Application déjà installée sur cet appareil, depuis ce navigateur. */
  isInstalled: boolean;
  isSecure: boolean;
  /** Date du « × », en millisecondes. */
  hiddenAt: number | null;
  now: number;
}

/** Bandeau de la bibliothèque : proposer d'installer, demander d'ouvrir Safari, ou rien. */
export function bannerFor({ device, isStandalone, isInstalled, isSecure, hiddenAt, now }: BannerContext): 'install' | 'open-safari' | null {
  if (device.system === 'other' || isStandalone || isInstalled || !isSecure) return null;
  if (device.isEmbedded) return isApple(device) ? 'open-safari' : null;
  // Une date à venir ne vaut rien : l'horloge a changé.
  if (hiddenAt !== null && hiddenAt <= now && now - hiddenAt < HIDDEN_MS) return null;
  return 'install';
}
