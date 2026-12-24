export const DIAGRAM_TYPES = Object.freeze(['flowchart', 'sequence', 'state', 'gantt', 'mindmap', 'class', 'er', 'timeline']);
export const DIAGRAM_CAPABILITIES = Object.freeze({
  flowchart: { edges: true, groups: true, direction: true, status: true, styles: true },
  sequence: { edges: true },
  state: { edges: true, direction: true },
  gantt: { groups: true, schedule: true },
  mindmap: { hierarchy: true },
  class: { edges: true, attributes: true, methods: true },
  er: { edges: true, attributes: true },
  timeline: { period: true },
});
const STATUSES = new Set(['pending', 'running', 'complete', 'failed']);
const DIRECTIONS = new Set(['LR', 'RL', 'TB', 'BT']);
const ID = /^[A-Za-z][A-Za-z0-9_]*$/;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (path, message) => { throw new Error(`${path}: ${message}`); };
const text = (value, path, max = 300) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || [...value].some(char => char.charCodeAt(0) < 32 && char !== '\t')) fail(path, `expected non-empty text (max ${max})`);
};
const plain = (value, path) => { if (['"', '`', '<', '>', '|', '{', '}', '[', ']'].some(char => value.includes(char)) || /\s{2,}/.test(value)) fail(path, 'punctuation or repeated spaces cannot be represented by this diagram type'); };
const identifier = (value, path) => { if (typeof value !== 'string' || !ID.test(value)) fail(path, 'expected ASCII identifier (letter, digits, underscore)'); };
const unique = (list, path) => {
  const seen = new Set();
  list.forEach((item, index) => { if (!record(item)) fail(`${path}[${index}]`, 'expected object'); identifier(item.id, `${path}[${index}].id`); if (seen.has(item.id)) fail(`${path}[${index}].id`, 'duplicate'); seen.add(item.id); });
  return seen;
};

export function validateDiagramSpec(value) {
  if (!record(value)) fail('spec', 'expected object');
  for (const key of Object.keys(value)) if (!['schemaVersion', 'revision', 'diagramType', 'title', 'direction', 'theme', 'nodes', 'edges', 'groups', 'styles', 'metadata'].includes(key)) fail(`spec.${key}`, 'unsupported field');
  if (value.schemaVersion !== 1) fail('schemaVersion', 'unsupported version');
  if (!Number.isSafeInteger(value.revision) || value.revision < 0) fail('revision', 'expected non-negative integer');
  if (!DIAGRAM_TYPES.includes(value.diagramType)) fail('diagramType', 'unsupported type');
  text(value.title, 'title', 200);
  if (!DIRECTIONS.has(value.direction)) fail('direction', 'unsupported direction');
  if (value.theme !== 'light' && value.theme !== 'dark') fail('theme', 'unsupported theme');
  if (!Array.isArray(value.nodes) || value.nodes.length > 300) fail('nodes', 'expected array of at most 300');
  if (!Array.isArray(value.edges) || value.edges.length > 600) fail('edges', 'expected array of at most 600');
  if (!Array.isArray(value.groups) || value.groups.length > 100) fail('groups', 'expected array of at most 100');
  if (!record(value.styles) || !record(value.metadata)) fail('styles/metadata', 'expected objects');
  const nodes = unique(value.nodes, 'nodes');
  const groups = unique(value.groups, 'groups');
  unique(value.edges, 'edges');
  const caps = DIAGRAM_CAPABILITIES[value.diagramType];
  if (!caps.edges && value.edges.length) fail('edges', `not supported by ${value.diagramType}`);
  if (!caps.groups && value.groups.length) fail('groups', `not supported by ${value.diagramType}`);
  if (!caps.direction && value.direction !== 'TB') fail('direction', `not supported by ${value.diagramType}; use TB`);
  if (!caps.styles && Object.keys(value.styles).length) fail('styles', `not supported by ${value.diagramType}`);
  value.groups.forEach((group, i) => { for (const key of Object.keys(group)) if (!['id', 'label'].includes(key)) fail(`groups[${i}].${key}`, 'unsupported field'); text(group.label, `groups[${i}].label`); });
  if (value.diagramType === 'gantt') value.groups.forEach((group, i) => plain(group.label, `groups[${i}].label`));
  if (['gantt', 'timeline'].includes(value.diagramType)) plain(value.title, 'title');
  value.nodes.forEach((node, i) => {
    text(node.label, `nodes[${i}].label`);
    if (['sequence', 'gantt', 'timeline'].includes(value.diagramType)) plain(node.label, `nodes[${i}].label`);
    for (const key of Object.keys(node)) if (!['id', 'label', 'parentId', 'groupId', 'status', 'start', 'duration', 'period', 'attributes', 'methods'].includes(key)) fail(`nodes[${i}].${key}`, 'unsupported field');
    if (node.parentId !== undefined && !caps.hierarchy) fail(`nodes[${i}].parentId`, `not supported by ${value.diagramType}`);
    if (node.groupId !== undefined && !caps.groups) fail(`nodes[${i}].groupId`, `not supported by ${value.diagramType}`);
    if (node.status !== undefined && !caps.status) fail(`nodes[${i}].status`, `not supported by ${value.diagramType}`);
    if ((node.start !== undefined || node.duration !== undefined) && !caps.schedule) fail(`nodes[${i}].start/duration`, `not supported by ${value.diagramType}`);
    if (node.period !== undefined && !caps.period) fail(`nodes[${i}].period`, `not supported by ${value.diagramType}`);
    if (node.attributes !== undefined && !caps.attributes) fail(`nodes[${i}].attributes`, `not supported by ${value.diagramType}`);
    if (node.methods !== undefined && !caps.methods) fail(`nodes[${i}].methods`, `not supported by ${value.diagramType}`);
    if (node.parentId !== undefined && !nodes.has(node.parentId)) fail(`nodes[${i}].parentId`, 'missing node');
    if (node.groupId !== undefined && !groups.has(node.groupId)) fail(`nodes[${i}].groupId`, 'missing group');
    if (node.status !== undefined && !STATUSES.has(node.status)) fail(`nodes[${i}].status`, 'unsupported status');
    for (const key of ['start', 'duration', 'period']) if (node[key] !== undefined) text(node[key], `nodes[${i}].${key}`, 80);
    for (const key of ['attributes', 'methods']) if (node[key] !== undefined) {
      if (!Array.isArray(node[key]) || node[key].length > 30) fail(`nodes[${i}].${key}`, 'expected array of at most 30');
      node[key].forEach((entry, j) => text(entry, `nodes[${i}].${key}[${j}]`, 100));
    }
    if (value.diagramType === 'er') (node.attributes || []).forEach((entry, j) => { if (!/^[A-Za-z][A-Za-z0-9_]* [A-Za-z][A-Za-z0-9_]*$/.test(entry)) fail(`nodes[${i}].attributes[${j}]`, 'expected type and field name'); });
  });
  value.edges.forEach((edge, i) => {
    for (const key of Object.keys(edge)) if (!['id', 'from', 'to', 'label'].includes(key)) fail(`edges[${i}].${key}`, 'unsupported field');
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) fail(`edges[${i}]`, 'endpoint missing');
    if (edge.label !== undefined) text(edge.label, `edges[${i}].label`, 120);
    if (edge.label !== undefined && ['sequence', 'state', 'class'].includes(value.diagramType)) plain(edge.label, `edges[${i}].label`);
  });
  if (value.diagramType === 'gantt') value.nodes.forEach((node, i) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(node.start || '')) fail(`nodes[${i}].start`, 'expected YYYY-MM-DD');
    const date = new Date(`${node.start}T00:00:00Z`);
    if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== node.start) fail(`nodes[${i}].start`, 'invalid calendar date');
    if (!/^\d+[dwh]$/.test(node.duration || '')) fail(`nodes[${i}].duration`, 'expected e.g. 3d');
  });
  if (value.diagramType === 'mindmap') {
    const byId = new Map(value.nodes.map(node => [node.id, node]));
    value.nodes.forEach(node => { const seen = new Set([node.id]); let cursor = node; while (cursor.parentId) { if (seen.has(cursor.parentId)) fail(`nodes.${node.id}.parentId`, 'cycle'); seen.add(cursor.parentId); cursor = byId.get(cursor.parentId); } });
    if (value.nodes.filter(node => !node.parentId).length !== 1) fail('nodes', 'mindmap needs exactly one root');
  }
  if (value.diagramType === 'timeline') value.nodes.forEach((node, i) => text(node.period, `nodes[${i}].period`, 80));
  if (value.diagramType === 'timeline') value.nodes.forEach((node, i) => plain(node.period, `nodes[${i}].period`));
  for (const [key, val] of Object.entries(value.styles)) {
    identifier(key, `styles.${key}`);
    if (!nodes.has(key) || typeof val !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(val)) fail(`styles.${key}`, 'expected existing node ID and six-digit hex color');
  }
  let metadataJson;
  try { metadataJson = JSON.stringify(value.metadata); } catch { fail('metadata', 'must be JSON serializable'); }
  if (metadataJson.length > 20_000) fail('metadata', 'exceeds 20000 characters');
  return structuredClone(value);
}

export function patchDiagramSpec(spec, patch) {
  const next = validateDiagramSpec(spec);
  if (!record(patch)) fail('patch', 'expected object');
  const nodeOp = patch.op?.endsWith('Node');
  const edgeOp = patch.op?.endsWith('Edge');
  if (!nodeOp && !edgeOp) fail('patch.op', 'unsupported operation');
  const list = nodeOp ? next.nodes : next.edges;
  if (patch.op.startsWith('add')) {
    const item = nodeOp ? patch.node : patch.edge;
    if (!record(item)) fail(nodeOp ? 'patch.node' : 'patch.edge', 'expected object');
    list.push(structuredClone(item));
  }
  else {
    identifier(patch.id, 'patch.id');
    const index = list.findIndex(item => item.id === patch.id);
    if (index < 0) fail('patch.id', 'not found');
    if (patch.op.startsWith('remove')) {
      list.splice(index, 1);
      if (nodeOp) { next.edges = next.edges.filter(edge => edge.from !== patch.id && edge.to !== patch.id); delete next.styles[patch.id]; }
    } else {
      if (!record(patch.changes) || own(patch.changes, 'id')) fail('patch.changes', 'expected changes without id');
      list[index] = { ...list[index], ...structuredClone(patch.changes) };
    }
  }
  next.revision += 1;
  return validateDiagramSpec(next);
}
