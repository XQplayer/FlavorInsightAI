import test from 'node:test';
import assert from 'node:assert/strict';
import { STUDIO_TEMPLATES, createTemplateSpec } from './studioTemplates.js';
import { createStudioState, studioReducer, updateDiagramSettings } from './studioModel.js';
import { parseCanonicalFlowchart, SourceSyncError } from './sourceSync.js';
import { readStudioDocuments, saveStudioDocument, STUDIO_STORAGE_KEY } from './studioStorage.js';
import { generateMermaid } from '../generators.js';
import { patchDiagramSpec } from '../diagramSpec.js';

test('all eight Studio templates are independent validated structured diagrams', () => {
  assert.equal(STUDIO_TEMPLATES.length, 8);
  for (const template of STUDIO_TEMPLATES) { const spec = createTemplateSpec(template.id); assert.ok(spec.nodes.length); assert.match(generateMermaid(spec), /(?:flowchart|erDiagram|timeline)/); assert.equal(spec.metadata.demonstration, true); }
  const first = createTemplateSpec('business'); first.nodes[0].label = 'edited'; assert.notEqual(createTemplateSpec('business').nodes[0].label, 'edited');
});

test('node and edge edits maintain revisions; undo and redo restore exact snapshots', () => {
  const original = createTemplateSpec('business');
  let state = createStudioState(original);
  const edited = patchDiagramSpec(original, { op: 'updateNode', id: 'Input', changes: { label: '中文 "输入" <A>' } });
  state = studioReducer(state, { type: 'SPEC', spec: edited });
  state = studioReducer(state, { type: 'SPEC', spec: patchDiagramSpec(state.present.spec, { op: 'updateEdge', id: 'E1', changes: { label: '复核 | 确认' } }) });
  assert.equal(state.present.spec.revision, 2);
  state = studioReducer(state, { type: 'UNDO' });
  assert.equal(state.present.spec.edges[0].label, undefined);
  state = studioReducer(state, { type: 'REDO' });
  assert.equal(state.present.spec.edges[0].label, '复核 | 确认');
  assert.equal(state.present.spec.nodes[1].label, original.nodes[1].label);
});

test('canonical flowchart source edits sync without dropping unrelated content', () => {
  const original = createTemplateSpec('architecture');
  const editedSource = generateMermaid(original).replace('前端界面', '前端 &quot;工作台&quot; &lt;A&gt;');
  const synchronized = parseCanonicalFlowchart(editedSource, original);
  assert.equal(synchronized.nodes[0].label, '前端 "工作台" <A>');
  assert.equal(synchronized.nodes[1].label, original.nodes[1].label);
  assert.equal(synchronized.groups.length, 2);
  assert.equal(synchronized.revision, original.revision + 1);
  assert.deepEqual(synchronized.metadata, original.metadata);
});

test('unsupported source remains untouched and cannot silently become a spec', () => {
  const original = createTemplateSpec('business');
  const custom = `${generateMermaid(original)}\n  click Input "https://example.com"`;
  assert.throws(() => parseCanonicalFlowchart(custom, original), SourceSyncError);
  const timeline = createTemplateSpec('timeline');
  assert.throws(() => parseCanonicalFlowchart(generateMermaid(timeline), timeline), SourceSyncError);
  let state = createStudioState(original);
  state = studioReducer(state, { type: 'SOURCE', source: custom });
  assert.equal(state.present.source, custom);
  assert.equal(state.present.sourceSynced, false);
  assert.deepEqual(state.present.spec, original);
  assert.throws(() => studioReducer(state, { type: 'SPEC', spec: original }), /Sync or discard/);
});

test('local save and recovery validate spec and retain unsynchronized raw source', () => {
  const memory = new Map();
  const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  const spec = updateDiagramSettings(createTemplateSpec('business'), { title: '酒醅分析' });
  const present = { spec, source: `${generateMermaid(spec)}\n  %% custom`, sourceSynced: false };
  const { saved } = saveStudioDocument(storage, [], present);
  assert.equal(readStudioDocuments(storage)[0].source, present.source);
  assert.equal(readStudioDocuments(storage)[0].sourceSynced, false);
  assert.equal(saved.spec.revision, 1);
  memory.set(STUDIO_STORAGE_KEY, '[{"id":"bad","spec":{"schemaVersion":999},"source":"x"}]');
  assert.deepEqual(readStudioDocuments(storage), []);
});
