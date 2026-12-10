import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initAntiInspect } from './utils/antiInspect';

initAntiInspect();

createRoot(document.getElementById('root')!).render(<App />);
