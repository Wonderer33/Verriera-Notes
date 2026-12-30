import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './appearance.css';
import App from './App';
import { watchErrors } from './lib/report';

watchErrors();
import { teachSpelling } from './lib/spelling';

teachSpelling();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

if ('serviceWorker' in navigator && window.isSecureContext) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    // Only auto-reload when the user explicitly asked to apply a waiting update.
    if ((window as any).__verrieraApplyUpdate === true) {
      reloading = true;
      window.location.reload();
    }
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      const announceWaiting = (worker: ServiceWorker | null) => {
        if (!worker || !navigator.serviceWorker.controller) return;
        window.dispatchEvent(new CustomEvent('verriera:sw-update-ready', { detail: { worker } }));
      };
      if (reg.waiting) announceWaiting(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        if (!next) return;
        next.addEventListener('statechange', () => {
          if (next.state === 'installed') announceWaiting(next);
        });
      });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && navigator.onLine) {
          void reg.update().catch(() => {});
        }
      });
    }).catch(() => {});
  });
}
