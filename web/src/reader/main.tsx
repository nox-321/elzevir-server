import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/literata/600.css';
import { startLanguageSync } from '../i18n/language';
import { parseReadPath } from '../routes';
import '../styles.css';
import { startThemeSync } from '../theme';
import './reader.css';
import { ReaderRoot } from './ReaderRoot';
import { installSandboxFilter } from './sandbox';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Élément racine #root introuvable.');
}

startThemeSync();
startLanguageSync();
installSandboxFilter();

createRoot(rootElement).render(
  <StrictMode>
    <ReaderRoot bookId={parseReadPath(window.location.pathname)} />
  </StrictMode>,
);
