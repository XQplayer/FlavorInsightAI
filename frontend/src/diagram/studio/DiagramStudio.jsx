import { useCallback, useState } from 'react';
import MermaidDiagram from '../MermaidDiagram.jsx';
import { DIAGRAM_CAPABILITIES, patchDiagramSpec } from '../diagramSpec.js';
import { createDiagramRenderer } from '../renderEngine.js';
import { createTemplateSpec, STUDIO_TEMPLATES } from './studioTemplates.js';
import { createStudioState, studioReducer, updateDiagramSettings } from './studioModel.js';
import { readStudioDocuments, saveStudioDocument } from './studioStorage.js';
import { parseCanonicalFlowchart } from './sourceSync.js';
import './DiagramStudio.css';

function downloadText(text, filename, mimeType) {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  try { const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename; anchor.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
}

const nextId = (items, prefix) => { let index = 1; while (items.some(item => item.id === `${prefix}${index}`)) index += 1; return `${prefix}${index}`; };
const templateGroups = ['流程', '智能体', '科研', '数据', '系统', '计划'];

export default function DiagramStudio() {
  const [studio, setStudio] = useState(() => createStudioState(createTemplateSpec('business')));
  const [documents, setDocuments] = useState(() => readStudioDocuments());
  const [activeId, setActiveId] = useState(null);
  const [selectedNodeId, setSelectedNodeId] = useState('Input');
  const [selectedEdgeId, setSelectedEdgeId] = useState('E1');
  const [notice, setNotice] = useState('演示模板。图中内容不是实际科研或 Agent 运行结果。');
  const [diagnostic, setDiagnostic] = useState(null);
  const [sourceOpen, setSourceOpen] = useState(true);
  const spec = studio.present.spec;
  const caps = DIAGRAM_CAPABILITIES[spec.diagramType];
  const synced = studio.present.sourceSynced;
  const selectedNode = spec.nodes.find(node => node.id === selectedNodeId);
  const selectedEdge = spec.edges.find(edge => edge.id === selectedEdgeId);

  const showError = error => setNotice(error?.message || String(error));
  const dispatch = action => { try { setStudio(studioReducer(studio, action)); setNotice('更改已应用到当前图表。'); } catch (error) { showError(error); } };
  const commitSpec = (next, name) => dispatch({ type: 'SPEC', spec: next, name });
  const editNode = (id, changes) => { try { commitSpec(patchDiagramSpec(spec, { op: 'updateNode', id, changes }), '修改节点'); } catch (error) { showError(error); } };
  const editEdge = (id, changes) => { try { commitSpec(patchDiagramSpec(spec, { op: 'updateEdge', id, changes }), '修改关系'); } catch (error) { showError(error); } };
  const editSettings = (changes, name = '修改图表属性') => { try { commitSpec(updateDiagramSettings(spec, changes), name); } catch (error) { showError(error); } };
  const chooseTemplate = id => { try { const next = createTemplateSpec(id); setActiveId(null); setSelectedNodeId(next.nodes[0]?.id || ''); setSelectedEdgeId(next.edges[0]?.id || ''); setDiagnostic(null); dispatch({ type: 'NEW', spec: next }); setNotice('已从演示模板创建图表；尚未保存。'); } catch (error) { showError(error); } };
  const addNode = () => {
    const id = nextId(spec.nodes, 'N');
    const node = { id, label: '新节点', ...(caps.hierarchy ? { parentId: spec.nodes[0]?.id } : {}), ...(caps.schedule ? { start: new Date().toISOString().slice(0, 10), duration: '1d' } : {}), ...(caps.period ? { period: '新阶段' } : {}) };
    try { commitSpec(patchDiagramSpec(spec, { op: 'addNode', node }), '新增节点'); setSelectedNodeId(id); } catch (error) { showError(error); }
  };
  const removeNode = () => { if (!selectedNode) return; try { commitSpec(patchDiagramSpec(spec, { op: 'removeNode', id: selectedNode.id }), '删除节点'); setSelectedNodeId(spec.nodes.find(node => node.id !== selectedNode.id)?.id || ''); } catch (error) { showError(error); } };
  const addEdge = () => {
    if (spec.nodes.length < 2) { setNotice('请先创建至少两个节点。'); return; }
    const edge = { id: nextId(spec.edges, 'E'), from: spec.nodes[0].id, to: spec.nodes[1].id, label: '关系' };
    try { commitSpec(patchDiagramSpec(spec, { op: 'addEdge', edge }), '新增关系'); setSelectedEdgeId(edge.id); } catch (error) { showError(error); }
  };
  const removeEdge = () => { if (!selectedEdge) return; try { commitSpec(patchDiagramSpec(spec, { op: 'removeEdge', id: selectedEdge.id }), '删除关系'); setSelectedEdgeId(spec.edges.find(edge => edge.id !== selectedEdge.id)?.id || ''); } catch (error) { showError(error); } };
  const addGroup = () => { const group = { id: nextId(spec.groups, 'G'), label: '新分组' }; editSettings({ groups: [...spec.groups, group] }, '新增分组'); };
  const removeGroup = id => editSettings({ groups: spec.groups.filter(group => group.id !== id), nodes: spec.nodes.map(node => node.groupId === id ? Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'groupId')) : node) }, '删除分组');
  const save = () => {
    try { const result = saveStudioDocument(localStorage, documents, studio.present, activeId); setDocuments(result.documents); setActiveId(result.saved.id); setNotice(synced ? '图表已保存到此浏览器。' : '源码草稿和原结构已分别保存；尚未完成反向同步。'); }
    catch (error) { setNotice(`保存失败：${error.message}`); }
  };
  const restore = item => { setStudio(studioReducer(studio, { type: 'RESTORE', ...item })); setActiveId(item.id); setSelectedNodeId(item.spec.nodes[0]?.id || ''); setSelectedEdgeId(item.spec.edges[0]?.id || ''); setNotice(item.sourceSynced ? '已从此浏览器恢复图表。' : '已恢复未同步的源码草稿；原结构仍保留。'); };
  const syncSource = async () => {
    try {
      const renderer = await createDiagramRenderer(spec.theme);
      await renderer.parse(studio.present.source);
      const next = parseCanonicalFlowchart(studio.present.source, spec);
      dispatch({ type: 'SYNC', spec: next, source: studio.present.source });
      setDiagnostic(null);
      setNotice('源码已无损同步到 Diagram Spec。');
    } catch (error) { setNotice(`源码保留：${error.message}`); setDiagnostic(error); }
  };
  const onRenderError = useCallback(error => setDiagnostic(error), []);
  const onRendered = useCallback(() => setDiagnostic(null), []);
  const updateSource = value => { dispatch({ type: 'SOURCE', source: value }); setDiagnostic(null); };
  const undo = () => { setStudio(studioReducer(studio, { type: 'UNDO' })); setNotice('已撤销。'); };
  const redo = () => { setStudio(studioReducer(studio, { type: 'REDO' })); setNotice('已重做。'); };

  return <div className={`diagram-studio diagram-studio--${spec.theme}`}>
    <a className="diagram-studio__skip" href="#studio-canvas">跳转到画布</a>
    <header className="diagram-studio__header">
      <div><p className="diagram-studio__eyebrow">FLAVORINSIGHT AI / VISUAL WORKSPACE</p><h1>Diagram Studio</h1><p>从结构化协议生成、编辑和保存科研图表</p></div>
      <div className="diagram-studio__header-actions">
        <span className={`diagram-studio__badge ${synced ? '' : 'diagram-studio__badge--warning'}`}>{synced ? `Spec v1 · 修订 ${spec.revision}` : '源码草稿未同步'}</span>
        <button type="button" onClick={undo} disabled={!studio.past.length}>撤销</button>
        <button type="button" onClick={redo} disabled={!studio.future.length}>重做</button>
        <button type="button" className="diagram-studio__primary" onClick={save}>保存图表</button>
      </div>
    </header>
    <div className="diagram-studio__body">
      <aside className="diagram-studio__rail" aria-label="模板与我的图表">
        <section><div className="diagram-studio__section-heading"><h2>创建</h2><button type="button" onClick={() => chooseTemplate('business')}>+ 新建</button></div><p className="diagram-studio__muted">选择模板后可继续编辑。模板均为演示结构。</p></section>
        <section><h2>图表类型与模板</h2>{templateGroups.map(category => <div key={category} className="diagram-studio__template-group"><h3>{category}</h3>{STUDIO_TEMPLATES.filter(item => item.category === category).map(item => <button key={item.id} type="button" className="diagram-studio__template" onClick={() => chooseTemplate(item.id)}><span>{item.name}</span><small>{item.create().diagramType}</small></button>)}</div>)}</section>
        <section><h2>最近使用</h2>{documents.length ? documents.slice(0, 3).map(item => <button className="diagram-studio__saved" key={item.id} type="button" onClick={() => restore(item)}>{item.spec.title}<small>{new Date(item.updatedAt).toLocaleDateString()}</small></button>) : <p className="diagram-studio__muted">保存后会显示在这里。</p>}</section>
        <section><h2>我的图表</h2>{documents.length ? documents.map(item => <button className="diagram-studio__saved" key={item.id} type="button" onClick={() => restore(item)}>{item.spec.title}<small>{item.spec.diagramType}</small></button>) : <p className="diagram-studio__muted">当前浏览器尚无已保存图表。</p>}</section>
      </aside>
      <main className="diagram-studio__main" id="studio-canvas">
        <div className="diagram-studio__canvas-heading"><div><p className="diagram-studio__eyebrow">CANVAS / {spec.diagramType.toUpperCase()}</p><h2>{spec.title}</h2></div><div><button type="button" onClick={() => editSettings({ theme: spec.theme === 'light' ? 'dark' : 'light' }, '切换主题')} disabled={!synced}>{spec.theme === 'light' ? '切换暗色' : '切换亮色'}</button></div></div>
        <MermaidDiagram source={studio.present.source} theme={spec.theme} title={spec.title} onError={onRenderError} onRendered={onRendered} />
        <p className="diagram-studio__canvas-hint">拖动图表可平移画布；使用上方工具缩放、适配和导出 SVG/PNG。</p>
        <section className="diagram-studio__source"><div className="diagram-studio__section-heading"><h2>Mermaid 源码</h2><button type="button" onClick={() => setSourceOpen(value => !value)} aria-expanded={sourceOpen}>{sourceOpen ? '折叠' : '展开'}</button></div>
          {sourceOpen && <><textarea aria-label="Mermaid 源代码" spellCheck="false" value={studio.present.source} onChange={event => updateSource(event.target.value)} rows={10} />
            <div className="diagram-studio__source-actions"><button type="button" onClick={syncSource} disabled={synced}>校验并同步到结构</button><button type="button" onClick={() => dispatch({ type: 'DISCARD_SOURCE' })} disabled={synced}>放弃源码草稿</button><button type="button" onClick={() => downloadText(studio.present.source, 'diagram.mmd', 'text/plain;charset=utf-8')}>导出 Mermaid</button><button type="button" onClick={() => downloadText(JSON.stringify(spec, null, 2), 'diagram-spec.json', 'application/json;charset=utf-8')} disabled={!synced}>导出 Spec JSON</button></div>
            {!synced && <p className="diagram-studio__warning">源码草稿保留原文。只有规范 Flowchart 子集支持无损反向同步；其他有效语法可预览和保存，但在同步前结构编辑与 Spec 导出暂不可用。</p>}
            {diagnostic && <p className="diagram-studio__diagnostic" role="alert">{diagnostic.code || 'ERROR'}：{diagnostic.message}{diagnostic.line ? `（第 ${diagnostic.line} 行）` : ''}</p>}</>}
        </section>
        <section className="diagram-studio__history"><h2>生成记录</h2><ol>{studio.log.slice(-6).reverse().map((item, index) => <li key={`${item.at}-${index}`}><span>{item.action}</span><small>修订 {item.revision} · {new Date(item.at).toLocaleTimeString()}</small></li>)}</ol></section>
      </main>
      <aside className="diagram-studio__inspector" aria-label="图表属性">
        <section><h2>图表属性</h2><label>标题<input aria-label="图表标题" value={spec.title} disabled={!synced} onChange={event => editSettings({ title: event.target.value }, '修改标题')} /></label><label>布局方向<select aria-label="布局方向" value={spec.direction} disabled={!synced || !caps.direction} onChange={event => editSettings({ direction: event.target.value }, '修改方向')}><option value="LR">从左到右</option><option value="TB">从上到下</option><option value="RL">从右到左</option><option value="BT">从下到上</option></select></label>{!caps.direction && <p className="diagram-studio__muted">此图种由 Mermaid 决定布局方向。</p>}</section>
        <section><div className="diagram-studio__section-heading"><h2>节点配置</h2><button type="button" onClick={addNode} disabled={!synced}>+ 节点</button></div><div className="diagram-studio__chip-list">{spec.nodes.map(node => <button type="button" key={node.id} className={node.id === selectedNodeId ? 'is-selected' : ''} onClick={() => setSelectedNodeId(node.id)}>{node.label}</button>)}</div>{selectedNode && <div className="diagram-studio__field-stack"><small>ID：{selectedNode.id}</small><label>节点内容<input aria-label="节点内容" value={selectedNode.label} disabled={!synced} onChange={event => editNode(selectedNode.id, { label: event.target.value })} /></label>{caps.status && <label>执行状态<select aria-label="执行状态" value={selectedNode.status || ''} disabled={!synced} onChange={event => { const value = event.target.value; editNode(selectedNode.id, { status: value || undefined }); }}><option value="">未指定</option><option value="pending">待执行</option><option value="running">执行中</option><option value="complete">已完成</option><option value="failed">执行失败</option></select></label>}{caps.groups && <label>所属分组<select aria-label="节点分组" value={selectedNode.groupId || ''} disabled={!synced} onChange={event => editNode(selectedNode.id, { groupId: event.target.value || undefined })}><option value="">无分组</option>{spec.groups.map(group => <option key={group.id} value={group.id}>{group.label}</option>)}</select></label>}{caps.hierarchy && <label>父节点<select aria-label="父节点" value={selectedNode.parentId || ''} disabled={!synced} onChange={event => editNode(selectedNode.id, { parentId: event.target.value || undefined })}><option value="">根节点</option>{spec.nodes.filter(node => node.id !== selectedNode.id).map(node => <option key={node.id} value={node.id}>{node.label}</option>)}</select></label>}{caps.schedule && <><label>开始日期<input aria-label="开始日期" type="date" value={selectedNode.start || ''} disabled={!synced} onChange={event => editNode(selectedNode.id, { start: event.target.value })} /></label><label>时长<input aria-label="任务时长" value={selectedNode.duration || ''} disabled={!synced} onChange={event => editNode(selectedNode.id, { duration: event.target.value })} /></label></>}{caps.period && <label>时间阶段<input aria-label="时间阶段" value={selectedNode.period || ''} disabled={!synced} onChange={event => editNode(selectedNode.id, { period: event.target.value })} /></label>}{caps.attributes && <label>字段（每行一个）<textarea aria-label="节点字段" value={(selectedNode.attributes || []).join('\n')} disabled={!synced} onChange={event => editNode(selectedNode.id, { attributes: event.target.value.split('\n').filter(Boolean) })} rows={3} /></label>}{caps.methods && <label>方法（每行一个）<textarea aria-label="节点方法" value={(selectedNode.methods || []).join('\n')} disabled={!synced} onChange={event => editNode(selectedNode.id, { methods: event.target.value.split('\n').filter(Boolean) })} rows={3} /></label>}{caps.styles && <label>填充色<input aria-label="节点填充色" type="color" value={spec.styles[selectedNode.id] || '#dbeafe'} disabled={!synced} onChange={event => editSettings({ styles: { ...spec.styles, [selectedNode.id]: event.target.value } }, '修改节点样式')} /></label>}<button type="button" className="diagram-studio__danger" onClick={removeNode} disabled={!synced}>删除所选节点</button></div>}</section>
        {caps.edges && <section><div className="diagram-studio__section-heading"><h2>关系配置</h2><button type="button" onClick={addEdge} disabled={!synced}>+ 连线</button></div><div className="diagram-studio__chip-list">{spec.edges.map(edge => <button type="button" key={edge.id} className={edge.id === selectedEdgeId ? 'is-selected' : ''} onClick={() => setSelectedEdgeId(edge.id)}>{edge.from} → {edge.to}</button>)}</div>{selectedEdge && <div className="diagram-studio__field-stack"><small>ID：{selectedEdge.id}</small><label>起点<select aria-label="连线起点" value={selectedEdge.from} disabled={!synced} onChange={event => editEdge(selectedEdge.id, { from: event.target.value })}>{spec.nodes.map(node => <option key={node.id} value={node.id}>{node.label}</option>)}</select></label><label>终点<select aria-label="连线终点" value={selectedEdge.to} disabled={!synced} onChange={event => editEdge(selectedEdge.id, { to: event.target.value })}>{spec.nodes.map(node => <option key={node.id} value={node.id}>{node.label}</option>)}</select></label><label>关系名称<input aria-label="连线名称" value={selectedEdge.label || ''} disabled={!synced} onChange={event => editEdge(selectedEdge.id, { label: event.target.value || undefined })} /></label><button type="button" className="diagram-studio__danger" onClick={removeEdge} disabled={!synced}>删除所选连线</button></div>}</section>}
        {caps.groups && <section><div className="diagram-studio__section-heading"><h2>节点分组</h2><button type="button" onClick={addGroup} disabled={!synced}>+ 分组</button></div>{spec.groups.length ? spec.groups.map(group => <div className="diagram-studio__group-row" key={group.id}><input aria-label={`${group.id} 分组名称`} value={group.label} disabled={!synced} onChange={event => editSettings({ groups: spec.groups.map(item => item.id === group.id ? { ...item, label: event.target.value } : item) }, '修改分组')} /><button type="button" onClick={() => removeGroup(group.id)} disabled={!synced} aria-label={`删除 ${group.label} 分组`}>×</button></div>) : <p className="diagram-studio__muted">可将节点组织为分组。</p>}</section>}
      </aside>
    </div>
    <div className="diagram-studio__notice" role="status">{notice}</div>
  </div>;
}
