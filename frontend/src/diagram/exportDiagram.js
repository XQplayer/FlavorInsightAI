import { exportSvgElementAsPng } from '../spectra/svgPngExport.js';
import { sanitizeSvg } from './renderEngine.js';

function safeSvg(svgElement) {
  if (!svgElement || svgElement.namespaceURI !== 'http://www.w3.org/2000/svg' || svgElement.localName !== 'svg') throw new Error('SVG element is required');
  return sanitizeSvg(new XMLSerializer().serializeToString(svgElement));
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  try { const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
}

export function exportDiagramSvg(svgElement, filename = 'diagram.svg') {
  const svg = safeSvg(svgElement);
  downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), filename);
  return { filename, mimeType: 'image/svg+xml' };
}

export function exportDiagramPng(svgElement, filename = 'diagram.png', options = {}) {
  const svg = new DOMParser().parseFromString(safeSvg(svgElement), 'image/svg+xml').documentElement;
  return exportSvgElementAsPng(svg, { filename, background: options.background || '#ffffff', scale: options.scale ?? 2 });
}
