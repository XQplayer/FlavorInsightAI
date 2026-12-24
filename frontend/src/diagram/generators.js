import { DIAGRAM_TYPES, validateDiagramSpec } from './diagramSpec.js';

const clean = value => String(value).replace(/[\r\n]+/g, ' ').replace(/["`<>|{}]/g, ' ').replaceAll('[', ' ').replaceAll(']', ' ').replace(/\s+/g, ' ').trim();
const escapeText = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const quote = value => `"${escapeText(value)}"`;
const heading = spec => `%% ${spec.title}`;
const relation = edge => edge.label ? `-->|${escapeText(edge.label).replace(/\|/g, '#124;')}|` : '-->';

const implementations = Object.freeze({
  flowchart(spec) {
    const lines = [heading(spec), `flowchart ${spec.direction}`];
    for (const group of spec.groups) {
      lines.push(`  subgraph ${group.id}[${quote(group.label)}]`);
      for (const node of spec.nodes.filter(item => item.groupId === group.id)) lines.push(`    ${node.id}[${quote(node.label)}]`);
      lines.push('  end');
    }
    for (const node of spec.nodes.filter(item => !item.groupId)) lines.push(`  ${node.id}[${quote(node.label)}]`);
    for (const edge of spec.edges) lines.push(`  ${edge.from} ${relation(edge)} ${edge.to}`);
    for (const node of spec.nodes.filter(item => item.status)) lines.push(`  class ${node.id} status_${node.status}`);
    for (const [id, fill] of Object.entries(spec.styles)) lines.push(`  style ${id} fill:${fill}`);
    lines.push('  classDef status_pending fill:#e2e8f0,stroke:#64748b,color:#0f172a');
    lines.push('  classDef status_running fill:#dbeafe,stroke:#2563eb,color:#1e3a8a');
    lines.push('  classDef status_complete fill:#dcfce7,stroke:#16a34a,color:#14532d');
    lines.push('  classDef status_failed fill:#fee2e2,stroke:#dc2626,color:#7f1d1d');
    return lines.join('\n');
  },
  sequence(spec) {
    const lines = [heading(spec), 'sequenceDiagram'];
    for (const node of spec.nodes) lines.push(`  participant ${node.id} as ${clean(node.label)}`);
    for (const edge of spec.edges) lines.push(`  ${edge.from}->>${edge.to}: ${clean(edge.label || 'message')}`);
    return lines.join('\n');
  },
  state(spec) {
    const lines = [heading(spec), 'stateDiagram-v2', `  direction ${spec.direction}`];
    for (const node of spec.nodes) lines.push(`  state ${quote(node.label)} as ${node.id}`);
    for (const edge of spec.edges) lines.push(`  ${edge.from} --> ${edge.to}${edge.label ? `: ${clean(edge.label)}` : ''}`);
    return lines.join('\n');
  },
  gantt(spec) {
    const lines = ['gantt', `  title ${clean(spec.title)}`, '  dateFormat YYYY-MM-DD'];
    for (const group of spec.groups) {
      lines.push(`  section ${clean(group.label)}`);
      for (const node of spec.nodes.filter(item => item.groupId === group.id)) lines.push(`  ${clean(node.label)} :${node.id}, ${node.start}, ${node.duration}`);
    }
    for (const node of spec.nodes.filter(item => !item.groupId)) lines.push(`  ${clean(node.label)} :${node.id}, ${node.start}, ${node.duration}`);
    return lines.join('\n');
  },
  mindmap(spec) {
    const lines = [heading(spec), 'mindmap'];
    const children = parentId => spec.nodes.filter(node => node.parentId === parentId);
    const visit = (node, depth) => { lines.push(`${'  '.repeat(depth + 1)}${node.id}[${quote(node.label)}]`); children(node.id).forEach(child => visit(child, depth + 1)); };
    visit(spec.nodes.find(node => !node.parentId), 0);
    return lines.join('\n');
  },
  class(spec) {
    const lines = [heading(spec), 'classDiagram'];
    for (const node of spec.nodes) {
      lines.push(`  class ${node.id}[${quote(node.label)}]`);
      for (const attr of node.attributes || []) lines.push(`  ${node.id} : ${clean(attr)}`);
      for (const method of node.methods || []) lines.push(`  ${node.id} : ${clean(method)}`);
    }
    for (const edge of spec.edges) lines.push(`  ${edge.from} --> ${edge.to}${edge.label ? ` : ${clean(edge.label)}` : ''}`);
    return lines.join('\n');
  },
  er(spec) {
    const lines = [heading(spec), 'erDiagram'];
    for (const node of spec.nodes) lines.push(`  ${node.id}[${quote(node.label)}] {\n${(node.attributes?.length ? node.attributes : ['string id']).map(attribute => `    ${attribute}`).join('\n')}\n  }`);
    for (const edge of spec.edges) lines.push(`  ${edge.from} ||--o{ ${edge.to} : ${quote(edge.label || 'relates')}`);
    return lines.join('\n');
  },
  timeline(spec) {
    const lines = ['timeline', `  title ${clean(spec.title)}`];
    for (const node of spec.nodes) lines.push(`  ${clean(node.period)} : ${clean(node.label)}`);
    return lines.join('\n');
  },
});

export const generators = Object.freeze(Object.fromEntries(DIAGRAM_TYPES.map(type => [type, value => {
  const spec = validateDiagramSpec(value);
  if (spec.diagramType !== type) throw new Error(`diagramType: ${type} generator requires ${type} spec`);
  return implementations[type](spec);
}])));

export function generateMermaid(value) {
  const spec = validateDiagramSpec(value);
  return generators[spec.diagramType](spec);
}
