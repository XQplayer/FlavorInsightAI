import { validateDiagramSpec } from '../diagramSpec.js';
import { generateMermaid } from '../generators.js';

const MAX_HISTORY = 40;
const snapshot = (spec, source = generateMermaid(spec), sourceSynced = true) => ({ spec: validateDiagramSpec(spec), source, sourceSynced });
export function createStudioState(spec) { return { present: snapshot(spec), past: [], future: [], log: [{ action: 'created', revision: spec.revision, at: Date.now() }] }; }

export function updateDiagramSettings(spec, changes) {
  const current = validateDiagramSpec(spec);
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('Settings update must be an object');
  for (const key of Object.keys(changes)) if (!['title', 'direction', 'theme', 'groups', 'styles', 'nodes'].includes(key)) throw new Error(`Unsupported settings field: ${key}`);
  return validateDiagramSpec({ ...current, ...structuredClone(changes), revision: current.revision + 1 });
}

function commit(state, present, action) {
  return { present, past: [...state.past, state.present].slice(-MAX_HISTORY), future: [], log: [...state.log, { action, revision: present.spec.revision, at: Date.now() }].slice(-80) };
}

export function studioReducer(state, action) {
  switch (action.type) {
    case 'SPEC':
      if (!state.present.sourceSynced) throw new Error('Sync or discard the source draft before structured editing');
      return commit(state, snapshot(action.spec), action.name || 'structured edit');
    case 'SOURCE': return commit(state, snapshot(state.present.spec, action.source, false), 'source edit');
    case 'SYNC': return commit(state, snapshot(action.spec, action.source, true), 'source synchronized');
    case 'NEW': return commit(state, snapshot(action.spec), 'new diagram');
    case 'RESTORE': return commit(state, snapshot(action.spec, action.source, action.sourceSynced), 'restored');
    case 'DISCARD_SOURCE': return commit(state, snapshot(state.present.spec), 'source discarded');
    case 'UNDO': {
      if (!state.past.length) return state;
      return { ...state, present: state.past.at(-1), past: state.past.slice(0, -1), future: [state.present, ...state.future] };
    }
    case 'REDO': {
      if (!state.future.length) return state;
      return { ...state, present: state.future[0], past: [...state.past, state.present], future: state.future.slice(1) };
    }
    default: return state;
  }
}
