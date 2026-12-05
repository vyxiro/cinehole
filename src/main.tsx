import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/index.css';
import { initLocalWasmEngine } from './lib/wasmEngine';

// Warm local WebAssembly worker engine immediately off the main UI thread
void initLocalWasmEngine();

// Register lightweight PWA shell Service Worker (never intercepts /api/*)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
