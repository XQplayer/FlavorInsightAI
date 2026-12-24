import { useEffect, useId, useRef, useState } from 'react';
import { createDiagramRenderer, normalizeRenderError } from './renderEngine.js';
import { exportDiagramPng, exportDiagramSvg } from './exportDiagram.js';
import './MermaidDiagram.css';

export default function MermaidDiagram({ source, theme = 'light', title = 'Diagram', className = '', onError, onRendered }) {
  const reactId = useId().replace(/[^A-Za-z0-9_]/g, '_');
  const sequence = useRef(0);
  const renderer = useRef(null);
  const callbacks = useRef({ onError, onRendered });
  const svgHost = useRef(null);
  const drag = useRef(null);
  const [result, setResult] = useState({ phase: 'loading', svg: '', error: null });
  const [zoom, setZoom] = useState(1);
  const [retry, setRetry] = useState(0);
  const [exportError, setExportError] = useState('');

  useEffect(() => { callbacks.current = { onError, onRendered }; }, [onError, onRendered]);

  useEffect(() => {
    let active = true;
    const current = ++sequence.current;
    queueMicrotask(() => { if (active && sequence.current === current) { setResult({ phase: 'loading', svg: '', error: null }); setExportError(''); } });
    (async () => {
      try {
        let selected = renderer.current;
        if (!selected || selected.theme !== theme) {
          const api = await createDiagramRenderer(theme);
          if (!active || sequence.current !== current) return;
          selected = { theme, api };
          renderer.current = selected;
        }
        const rendered = await selected.api.render(`diagram_${reactId}_${current}`, source);
        if (!active || sequence.current !== current) return;
        setResult({ phase: 'ready', svg: rendered.svg, width: rendered.width, error: null });
        callbacks.current.onRendered?.(rendered);
      } catch (error) {
        if (!active || sequence.current !== current) return;
        const diagnostic = normalizeRenderError(error);
        setResult({ phase: diagnostic.code === 'EMPTY' ? 'empty' : 'error', svg: '', error: diagnostic });
        callbacks.current.onError?.(diagnostic);
      }
    })();
    return () => { active = false; sequence.current += 1; };
  }, [source, theme, retry, reactId]);

  const svgElement = () => svgHost.current?.querySelector('svg');
  const fitCanvas = () => {
    const viewport = svgHost.current?.parentElement;
    if (!viewport || !result.width) return;
    setZoom(Math.max(.25, Math.min(1, Math.floor(((viewport.clientWidth - 40) / result.width) * 100) / 100)));
  };
  const handlePng = async () => { try { setExportError(''); await exportDiagramPng(svgElement(), 'diagram.png', { background: theme === 'dark' ? '#111827' : '#ffffff' }); } catch (error) { setExportError(error.message); } };
  const startDrag = event => {
    if (event.button !== 0 || result.phase !== 'ready') return;
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = event => {
    if (!drag.current || drag.current.pointerId !== event.pointerId) return;
    event.currentTarget.scrollLeft = drag.current.left - (event.clientX - drag.current.x);
    event.currentTarget.scrollTop = drag.current.top - (event.clientY - drag.current.y);
  };
  const diagnostic = result.error;
  return (
    <section className={`mermaid-diagram mermaid-diagram--${theme} ${className}`} aria-label={title}>
      <div className="mermaid-diagram__toolbar" role="toolbar" aria-label="Diagram controls">
        <button type="button" onClick={() => setZoom(value => Math.max(.25, Math.round((value - .25) * 100) / 100))} disabled={result.phase !== 'ready'} aria-label="Zoom out">−</button>
        <output aria-label="Zoom level">{Math.round(zoom * 100)}%</output>
        <button type="button" onClick={() => setZoom(value => Math.min(4, Math.round((value + .25) * 100) / 100))} disabled={result.phase !== 'ready'} aria-label="Zoom in">+</button>
        <button type="button" onClick={fitCanvas} disabled={result.phase !== 'ready'}>Fit</button>
        <button type="button" onClick={() => setRetry(value => value + 1)}>Rerender</button>
        <button type="button" onClick={() => exportDiagramSvg(svgElement())} disabled={result.phase !== 'ready'}>SVG</button>
        <button type="button" onClick={handlePng} disabled={result.phase !== 'ready'}>PNG</button>
      </div>
      <div className="mermaid-diagram__viewport" role="region" aria-label={`${title} canvas`} tabIndex={0} onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        {result.phase === 'loading' && <p role="status">Rendering diagram…</p>}
        {result.phase === 'empty' && <p role="status">No diagram source provided.</p>}
        {result.phase === 'error' && <p role="alert">{diagnostic.code}: {diagnostic.message}{diagnostic.line ? ` (line ${diagnostic.line}${diagnostic.column ? `, column ${diagnostic.column}` : ''})` : ''}</p>}
        {result.phase === 'ready' && <div ref={svgHost} className="mermaid-diagram__graphic" style={{ width: `${result.width * zoom}px` }} dangerouslySetInnerHTML={{ __html: result.svg }} />}
      </div>
      {exportError && <p role="alert">Export failed: {exportError}</p>}
    </section>
  );
}
