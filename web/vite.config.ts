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

export default defineConfig({
  plugins: [react(), readerPage],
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
