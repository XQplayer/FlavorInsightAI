import { validateDiagramSpec } from '../diagramSpec.js';
import { generateMermaid } from '../generators.js';

export class SourceSyncError extends Error {
  constructor(message) { super(message); this.name = 'SourceSyncError'; this.code = 'UNSUPPORTED_SYNC'; }
}
const decode = text => text.replace(/#124;/g, '|').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const normalize = text => text.replace(/\r\n/g, '\n').trim();

export function parseCanonicalFlowchart(source, previous) {
  const prior = validateDiagramSpec(previous);
  if (prior.diagramType !== 'flowchart') throw new SourceSyncError('This diagram type cannot be synchronized from Mermaid source yet. The original source is retained.');
  const lines = normalize(source).split('\n');
  const titleLine = lines.shift();
  const directionLine = lines.shift();
  if (!titleLine?.startsWith('%% ') || !/^flowchart (LR|RL|TB|BT)$/.test(directionLine || '')) throw new SourceSyncError('Only the generated flowchart format can be synchronized. The edited source is retained.');
  const title = titleLine.slice(3) === prior.title ? prior.title : titleLine.slice(3);
  const nodes = [];
  const edges = [];
  const groups = [];
  const styles = {};
  const statuses = new Map();
  let groupId;
  for (const line of lines) {
    let match;
    if ((match = /^ {2}subgraph ([A-Za-z][A-Za-z0-9_]*)\["(.*)"\]$/.exec(line))) { groupId = match[1]; groups.push({ id: groupId, label: decode(match[2]) }); continue; }
    if (line === '  end' && groupId) { groupId = undefined; continue; }
    if ((match = /^\s+([A-Za-z][A-Za-z0-9_]*)\["(.*)"\]$/.exec(line))) { nodes.push({ id: match[1], label: decode(match[2]), ...(groupId ? { groupId } : {}) }); continue; }
    if ((match = /^ {2}([A-Za-z][A-Za-z0-9_]*) -->(?:\|(.+)\|)? ([A-Za-z][A-Za-z0-9_]*)$/.exec(line))) {
      const old = prior.edges[edges.length];
      edges.push({ id: old?.id || `E${edges.length + 1}`, from: match[1], to: match[3], ...(match[2] ? { label: decode(match[2]) } : {}) });
      continue;
    }
    if ((match = /^ {2}class ([A-Za-z][A-Za-z0-9_]*) status_(pending|running|complete|failed)$/.exec(line))) { statuses.set(match[1], match[2]); continue; }
    if ((match = /^ {2}style ([A-Za-z][A-Za-z0-9_]*) fill:(#[0-9a-fA-F]{6})$/.exec(line))) { styles[match[1]] = match[2]; continue; }
    if (/^ {2}classDef status_(pending|running|complete|failed) /.test(line)) continue;
    throw new SourceSyncError(`Unrecognized Mermaid line: ${line.slice(0, 80)}. The edited source is retained.`);
  }
  for (const node of nodes) if (statuses.has(node.id)) node.status = statuses.get(node.id);
  let candidate;
  try { candidate = validateDiagramSpec({ ...prior, revision: prior.revision + 1, title, direction: directionLine.slice(10), nodes, edges, groups, styles }); }
  catch (error) { throw new SourceSyncError(`${error.message}. The edited source is retained.`); }
  if (normalize(generateMermaid(candidate)) !== normalize(source)) throw new SourceSyncError('This Mermaid syntax is valid but cannot be losslessly mapped to Diagram Spec v1. The edited source is retained.');
  return candidate;
}
