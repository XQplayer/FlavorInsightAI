import { validateDiagramSpec } from '../diagramSpec.js';
import { generateMermaid } from '../generators.js';

export const STUDIO_STORAGE_KEY = 'flavorinsight.diagramStudio.documents.v1';
const MAX_DOCUMENTS = 40;

export function readStudioDocuments(storage = localStorage) {
  let parsed;
  try { parsed = JSON.parse(storage.getItem(STUDIO_STORAGE_KEY) || '[]'); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, MAX_DOCUMENTS).flatMap(item => {
    try {
      if (!item || typeof item.id !== 'string' || item.id.length > 100 || typeof item.source !== 'string' || item.source.length > 50_000) return [];
      const spec = validateDiagramSpec(item.spec);
      const sourceSynced = item.sourceSynced === true && item.source === generateMermaid(spec);
      return [{ id: item.id, spec, source: item.source, sourceSynced, updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : 0 }];
    } catch { return []; }
  }).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function saveStudioDocument(storage, documents, present, existingId) {
  const spec = validateDiagramSpec(present.spec);
  if (typeof present.source !== 'string' || present.source.length > 50_000) throw new Error('Diagram source exceeds storage limit');
  const id = existingId || crypto.randomUUID();
  const saved = { id, spec, source: present.source, sourceSynced: present.sourceSynced === true && present.source === generateMermaid(spec), updatedAt: Date.now() };
  const next = [saved, ...documents.filter(item => item.id !== id)].slice(0, MAX_DOCUMENTS);
  storage.setItem(STUDIO_STORAGE_KEY, JSON.stringify(next));
  return { saved, documents: next };
}
