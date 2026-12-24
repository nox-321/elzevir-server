import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { RequestHandler } from 'express';

/**
 * Politique de sécurité de la page du lecteur, plus stricte que celle du reste de l'application.
 *
 * Un EPUB est du HTML non fiable, affiché dans des cadres `blob:` qui héritent de cette politique. Seuls les scripts
 * portant le `nonce` de la réponse s'exécutent : ni script en ligne, ni `blob:`, ni même un fichier de l'application
 * (`'self'` n'y figure pas) ne peut être lancé par un livre. Les images et les cadres sont limités à ce que le lecteur
 * extrait de l'EPUB, donc un livre ne déclenche aucune requête, vers l'extérieur comme vers l'application.
 */
export function readerPolicy(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline' blob:",
    'img-src blob: data:',
    "font-src 'self' blob: data:",
    'media-src blob: data:',
    "connect-src 'self'",
    'frame-src blob:',
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Pose le `nonce` sur les scripts de la page et sur leurs préchargements. */
export function withNonce(html: string, nonce: string): string {
  return html.replace(/<(script|link)(?=[\s>])/g, `<$1 nonce="${nonce}"`);
}

/** Sert `reader.html`, page distincte de l'application : sa politique ne s'applique qu'au lecteur. */
export function createReaderPage(webDir: string): RequestHandler {
  const file = path.join(webDir, 'reader.html');
  return async (_req, res) => {
    const nonce = randomBytes(18).toString('base64');
    const html = withNonce(await readFile(file, 'utf8'), nonce);
    res.setHeader('Content-Security-Policy', readerPolicy(nonce));
    // Un `nonce` ne sert qu'une fois.
    res.setHeader('Cache-Control', 'no-store');
    // Un nom de domaine cité par un livre ne doit pas être résolu d'avance.
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.type('html').send(html);
  };
}
