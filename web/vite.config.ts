import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

function fromRoot(path: string): string {
  return fileURLToPath(new URL(path, import.meta.url));
}

/** En développement, sert la page du lecteur à la même adresse que le serveur Elzevir. */
const readerPage: Plugin = {
  name: 'elzevir-reader-page',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (/^\/books\/\d+\/read\/?(\?|$)/.test(req.url ?? '')) req.url = '/reader.html';
      next();
    });
  },
};

/** Met l'icône dans la page du lecteur, dont la politique de sécurité n'autorise que les images `data:` et `blob:`. */
const readerIcon: Plugin = {
  name: 'elzevir-reader-icon',
  transformIndexHtml(html) {
    const icon = readFileSync(fromRoot('./public/icon.svg')).toString('base64');
    return html.replace('href="data:,"', `type="image/svg+xml" href="data:image/svg+xml;base64,${icon}"`);
  },
};

/** Un par choix de thème, voir `src/theme.ts`. */
const MANIFESTS = ['manifest.webmanifest', 'manifest-dark.webmanifest', 'manifest-system.webmanifest'];

/**
 * Écrit `sw.js`, avec la liste des fichiers à garder pour ouvrir l'application sans réseau. Son contenu change avec eux : c'est ce qui
 * dit au navigateur de prendre la nouvelle version.
 */
const offlineWorker: Plugin = {
  name: 'elzevir-offline-worker',
  apply: 'build',
  writeBundle: {
    order: 'post',
    sequential: true,
    handler({ dir }) {
      const built = readdirSync(`${dir}/assets`).filter((name) => /\.(js|css|woff2)$/.test(name)).sort();
      const assets = [...['icon.svg', 'icon-192.png', ...MANIFESTS, 'theme-init.js'].map((name) => `/${name}`), ...built.map((name) => `/assets/${name}`)];
      const source = readFileSync(fromRoot('./src/offline/worker.js'), 'utf8');
      const hash = createHash('sha256').update(source).update(JSON.stringify(assets));
      for (const name of ['index.html', 'reader.html', 'theme-init.js', ...MANIFESTS]) hash.update(readFileSync(`${dir}/${name}`));
      const version = hash.digest('hex').slice(0, 16);
      writeFileSync(`${dir}/sw.js`, source.replace("shell-__VERSION__'", `shell-${version}'`).replace('= __ASSETS__;', `= ${JSON.stringify(assets)};`));
    },
  },
};

export default defineConfig({
  plugins: [react(), readerPage, readerIcon, offlineWorker],
  resolve: {
    alias: { '@foliate': fromRoot('./vendor/foliate-js') },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Vite intégrerait les petites polices en « data: », que la politique de sécurité du contenu refuse.
    assetsInlineLimit: 0,
    rollupOptions: {
      // Le lecteur est une page à part : l'application ne charge jamais son code, et sa politique de sécurité est propre.
      input: { index: fromRoot('./index.html'), reader: fromRoot('./reader.html') },
    },
  },
});
