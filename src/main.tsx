import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/base.css';
import './tableStyles.css';
import { isNativeShell } from './platform';
import { handleBootOAuthCallback } from './oauthPkce';
import { hydrateSecureStore, SECURE_STORAGE_KEYS } from './secureStore';

handleBootOAuthCallback();

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const root = document.documentElement;
  window.addEventListener('pointerdown', () => {
    root.removeAttribute('data-kbd-focus');
  }, true);
  window.addEventListener('keydown', (event) => {
    if (
      event.key === 'Tab'
      || event.key === 'ArrowUp'
      || event.key === 'ArrowDown'
      || event.key === 'ArrowLeft'
      || event.key === 'ArrowRight'
      || event.key === 'Home'
      || event.key === 'End'
    ) {
      root.setAttribute('data-kbd-focus', 'true');
    }
  }, true);
}

if (import.meta.env.PROD && 'serviceWorker' in navigator && !isNativeShell() && window.location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    const swUrl = `${import.meta.env.BASE_URL}sw.js`;
    void navigator.serviceWorker.register(swUrl).catch(() => {});
  });
}

const isQuickCaptureWindow =
  typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get('window') === 'quick-capture';

async function bootstrap() {
  if (isQuickCaptureWindow) {
    const { QuickCaptureApp } = await import('./desktop/quickCapture/QuickCaptureApp');
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <React.StrictMode>
        <QuickCaptureApp />
      </React.StrictMode>,
    );
    return;
  }
  // Native Keystore-backed secrets must hydrate before cloud config loaders run.
  await Promise.race([
    hydrateSecureStore(SECURE_STORAGE_KEYS).catch(() => {}),
    new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
  ]);
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void bootstrap();
