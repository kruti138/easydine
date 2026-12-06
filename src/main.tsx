import {Suspense} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <Suspense fallback={<div role="status" className="min-h-screen bg-[#09090b] flex items-center justify-center text-zinc-400 text-sm">Loading…</div>}>
    <App />
  </Suspense>
);
