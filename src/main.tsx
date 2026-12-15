import {Suspense} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <Suspense fallback={<div role="status" className="min-h-screen bg-[#FFF9F3] flex items-center justify-center text-[#686B78] text-sm font-medium">Loading…</div>}>
    <App />
  </Suspense>
);
