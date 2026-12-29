import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/literata/600.css';
import { App } from './App';
import { startInstall } from './install/install';
import { startLanguageSync } from './i18n/language';
import './styles.css';
import { startThemeSync } from './theme';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Élément racine #root introuvable.');
}

startThemeSync();
startLanguageSync();
startInstall();

// Retour depuis le lecteur : le navigateur peut ressortir la page telle quelle, avec l'ancienne progression.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) window.location.reload();
});

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
