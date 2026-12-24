const MAX_DSL_LENGTH = 50_000;
const SVG_NS = 'http://www.w3.org/2000/svg';
const SAFE_TAGS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'defs', 'marker', 'clipPath', 'linearGradient', 'radialGradient', 'stop', 'title', 'desc']);
const SAFE_ATTRS = new Set(['xmlns', 'viewBox', 'width', 'height', 'role', 'aria-roledescription', 'aria-label', 'class', 'style', 'font-family', 'font-size', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-opacity', 'fill-opacity', 'opacity', 'transform', 'd', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'points', 'text-anchor', 'dominant-baseline', 'offset', 'stop-color', 'stop-opacity', 'id', 'marker-start', 'marker-mid', 'marker-end', 'clip-path', 'data-id', 'data-ast', 'data-mermaid-version']);

export function validateDsl(value) {
  if (typeof value !== 'string' || !value.trim()) throw new DiagramRenderError('EMPTY', 'Diagram source is empty');
  if (value.length > MAX_DSL_LENGTH) throw new DiagramRenderError('LIMIT', `Diagram source exceeds ${MAX_DSL_LENGTH} characters`);
  if ([...value].some(char => char.charCodeAt(0) < 32 && char !== '\t' && char !== '\n' && char !== '\r')) throw new DiagramRenderError('INVALID_TEXT', 'Diagram source contains control characters');
  return value;
}

export class DiagramRenderError extends Error {
  constructor(code, message, line, column) { super(message); this.name = 'DiagramRenderError'; this.code = code; this.line = line; this.column = column; }
}

export function normalizeRenderError(error) {
  if (error instanceof DiagramRenderError) return error;
  return new DiagramRenderError(error?.code || 'RENDER', error?.message || 'Diagram rendering failed', error?.line, error?.column);
}

export function sanitizeSvg(svg) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.localName !== 'svg' || root.namespaceURI !== SVG_NS || doc.querySelector('parsererror')) throw new DiagramRenderError('SVG', 'Invalid SVG output');
  for (const element of [root, ...root.querySelectorAll('*')]) {
    if (!SAFE_TAGS.has(element.localName) || element.namespaceURI !== SVG_NS) throw new DiagramRenderError('SVG', `Unsafe SVG element: ${element.localName}`);
    for (const attr of [...element.attributes]) {
      if (!SAFE_ATTRS.has(attr.name) || (attr.namespaceURI && attr.name !== 'xmlns')) { element.removeAttributeNode(attr); continue; }
      if (/(?:url\s*\(\s*['"]?\s*(?!#)|expression\s*\(|@import)/i.test(attr.value)) throw new DiagramRenderError('SVG', 'Unsafe SVG reference');
    }
  }
  return new XMLSerializer().serializeToString(root);
}

export async function createDiagramRenderer(theme = 'light') {
  const { createMermaid } = await import('mermaid');
  const api = createMermaid();
  api.initialize({ startOnLoad: false, securityLevel: 'strict', theme: theme === 'dark' ? 'dark' : 'default', maxTextSize: MAX_DSL_LENGTH, maxEdges: 600, suppressErrorRendering: true });
  return {
    async render(id, source) {
      validateDsl(source);
      try {
        await api.parse(source);
        const result = await api.render(id, source);
        return { ...result, svg: typeof DOMParser === 'undefined' ? result.svg : sanitizeSvg(result.svg) };
      } catch (error) { throw normalizeRenderError(error); }
    },
    async parse(source) { validateDsl(source); try { return await api.parse(source); } catch (error) { throw normalizeRenderError(error); } },
  };
}
