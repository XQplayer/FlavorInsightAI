import test from 'node:test';
import assert from 'node:assert/strict';
import { createMermaid } from 'mermaid';
import { DIAGRAM_TYPES, patchDiagramSpec, validateDiagramSpec } from './diagramSpec.js';
import { generateMermaid } from './generators.js';
import { DiagramRenderError, validateDsl } from './renderEngine.js';

function spec(diagramType) {
  return { schemaVersion: 1, revision: 0, diagramType, title: '酱香型白酒 技术路线', direction: ['flowchart', 'state'].includes(diagramType) ? 'LR' : 'TB', theme: 'light', styles: {}, metadata: { origin: 'fixture' }, groups: [], nodes: [
    { id: 'Sample', label: ['sequence', 'gantt', 'timeline'].includes(diagramType) ? '酒醅样品' : '酒醅 "样品" <待检>', ...(diagramType === 'gantt' ? { start: '2026-01-01', duration: '2d' } : {}), ...(diagramType === 'timeline' ? { period: '第一阶段' } : {}) },
    { id: 'Analysis', label: '细菌/真菌分析', ...(diagramType === 'gantt' ? { start: '2026-01-03', duration: '2d' } : {}), ...(diagramType === 'timeline' ? { period: '第二阶段' } : {}), ...(diagramType === 'mindmap' ? { parentId: 'Sample' } : {}) },
  ], edges: ['mindmap', 'gantt', 'timeline'].includes(diagramType) ? [] : [{ id: 'link', from: 'Sample', to: 'Analysis', label: '下一步' }] };
}

test('all eight structured generators parse and render Chinese text with Mermaid 13 alpha', async t => {
  const api = createMermaid();
  api.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default' });
  for (const type of DIAGRAM_TYPES) await t.test(type, async () => {
    const source = generateMermaid(spec(type));
    assert.ok(source.includes('酒醅') || type === 'er');
    const parsed = await api.parse(source);
    const rendered = await api.render(`unit_${type}`, source);
    assert.ok(parsed.diagramType);
    assert.match(rendered.svg, /^<svg /);
    assert.ok(rendered.width > 0 && rendered.height > 0);
  });
});

test('invalid structure, unknown references, unsupported versions and empty DSL are rejected', () => {
  assert.throws(() => validateDiagramSpec({ ...spec('flowchart'), schemaVersion: 2 }), /unsupported version/);
  assert.throws(() => validateDiagramSpec({ ...spec('flowchart'), edges: [{ id: 'bad', from: 'Missing', to: 'Sample' }] }), /endpoint missing/);
  assert.throws(() => validateDiagramSpec({ ...spec('mindmap'), nodes: [] }), /exactly one root/);
  assert.throws(() => validateDiagramSpec({ ...spec('flowchart'), styles: { Sample: 'url(javascript:evil)' } }), /six-digit hex color/);
  assert.throws(() => validateDiagramSpec({ ...spec('gantt'), edges: [{ id: 'bad', from: 'Sample', to: 'Analysis' }] }), /not supported by gantt/);
  assert.throws(() => validateDiagramSpec({ ...spec('sequence'), groups: [{ id: 'G', label: 'Ignored' }] }), /not supported by sequence/);
  assert.throws(() => validateDiagramSpec({ ...spec('sequence'), nodes: [{ id: 'A', label: 'Name <unsafe>' }] }), /cannot be represented/);
  assert.throws(() => validateDsl(''), error => error instanceof DiagramRenderError && error.code === 'EMPTY');
  assert.throws(() => validateDsl('flowchart LR\n\0'), /control characters/);
});

test('local node and edge patches preserve unrelated edits, metadata and revision', () => {
  let current = spec('flowchart');
  current = patchDiagramSpec(current, { op: 'updateNode', id: 'Analysis', changes: { label: '细菌测序' } });
  current = patchDiagramSpec(current, { op: 'addNode', node: { id: 'Fungi', label: '真菌测序' } });
  current = patchDiagramSpec(current, { op: 'addEdge', edge: { id: 'fungiLink', from: 'Sample', to: 'Fungi' } });
  assert.equal(current.revision, 3);
  assert.equal(current.nodes[0].label, '酒醅 "样品" <待检>');
  assert.equal(current.nodes[1].label, '细菌测序');
  assert.deepEqual(current.metadata, { origin: 'fixture' });
  assert.match(generateMermaid(current), /Fungi/);
  assert.match(generateMermaid({ ...current, styles: { Fungi: '#ffcc00' } }), /style Fungi fill:#ffcc00/);
  assert.throws(() => patchDiagramSpec(current, { op: 'updateNode', id: 'Analysis', changes: { id: 'Changed' } }), /without id/);
  assert.throws(() => patchDiagramSpec(current, { op: 'addNode' }), /patch.node: expected object/);
});

test('alpha reports malformed DSL as a syntax diagnostic', async () => {
  const api = createMermaid();
  await assert.rejects(() => api.parse('flowchart LR\n A -->'), error => Boolean(error.code || error.message));
});
