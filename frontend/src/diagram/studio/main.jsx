import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import DiagramStudio from './DiagramStudio.jsx';

createRoot(document.getElementById('root')).render(<StrictMode><DiagramStudio /></StrictMode>);
