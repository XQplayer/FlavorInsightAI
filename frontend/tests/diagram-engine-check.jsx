import React, { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import MermaidDiagram from '../src/diagram/MermaidDiagram.jsx';
import { generateMermaid } from '../src/diagram/generators.js';

const makeSpec = (title, theme) => ({ schemaVersion: 1, revision: 0, diagramType: 'flowchart', title, direction: 'LR', theme, styles: {}, metadata: { fixture: true }, groups: [], nodes: [{ id: 'A', label: '酒醅样品', status: 'complete' }, { id: 'B', label: title, status: 'running' }], edges: [{ id: 'e1', from: 'A', to: 'B', label: '分析' }] });
export function App() {
  const [label, setLabel] = useState('细菌分析');
  const [showDark, setShowDark] = useState(true);
  useEffect(() => { const timer = setTimeout(() => setLabel('真菌分析'), 200); return () => clearTimeout(timer); }, []);
  return <main style={{ maxWidth: 900, margin: 'auto' }}>
    <h1>Mermaid engine browser check</h1>
    <button onClick={() => setLabel('真菌分析')}>Update</button>
    <button onClick={() => setShowDark(value => !value)}>Toggle dark instance</button>
    <MermaidDiagram title="Light diagram" source={generateMermaid(makeSpec(label, 'light'))} />
    {showDark && <MermaidDiagram title="Dark diagram" theme="dark" source={generateMermaid(makeSpec('理化检测', 'dark'))} />}
    <MermaidDiagram title="Invalid diagram" source={'flowchart LR\n A -->'} />
    <MermaidDiagram title="Empty diagram" source="" />
  </main>;
}
createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
