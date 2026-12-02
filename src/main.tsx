import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import TacticsApp from './ui/TacticsApp';

// 默认挂载新的战术推演板；旧原型保留在 ?legacy=1。
const legacy = new URLSearchParams(window.location.search).get('legacy') === '1';
const Root = legacy ? App : TacticsApp;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
