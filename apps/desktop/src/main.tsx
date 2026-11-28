import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { applyTheme, useSettings } from './stores/settings';

const media = window.matchMedia('(prefers-color-scheme: dark)');
const sync = () => applyTheme(useSettings.getState().theme);
sync();
media.addEventListener('change', sync);

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
