import { validateDiagramSpec } from '../diagramSpec.js';

const flow = (title, labels, options = {}) => ({
  schemaVersion: 1, revision: 0, diagramType: 'flowchart', title, direction: options.direction || 'LR', theme: 'light',
  nodes: labels.map(([id, label, groupId]) => ({ id, label, ...(groupId ? { groupId } : {}) })),
  edges: (options.links || labels.slice(1).map((item, i) => [labels[i][0], item[0]])).map(([from, to, label], i) => ({ id: `E${i + 1}`, from, to, ...(label ? { label } : {}) })),
  groups: options.groups || [], styles: {}, metadata: { template: options.key || 'flow', demonstration: true },
});

export const STUDIO_TEMPLATES = Object.freeze([
  { id: 'business', name: '通用业务流程图', category: '流程', create: () => flow('通用业务流程', [['Input', '需求输入'], ['Review', '方案评审'], ['Execute', '执行'], ['Output', '交付']], { key: 'business' }) },
  { id: 'agent', name: 'AI Agent 工作流', category: '智能体', create: () => flow('AI Agent 工作流示意', [['Input', '用户输入'], ['Identify', '数据识别'], ['Recommend', '参数建议'], ['Confirm', '用户确认'], ['Run', '任务执行'], ['Report', '结果报告']], { key: 'agent' }) },
  { id: 'research', name: '科研技术路线图', category: '科研', create: () => flow('科研技术路线示意', [['Sample', '酒醅样品'], ['Chemistry', '理化指标'], ['Microbes', '细菌与真菌'], ['Flavor', 'GC-MS 风味'], ['Integration', '多组学关联']], { key: 'research', links: [['Sample', 'Chemistry'], ['Sample', 'Microbes'], ['Sample', 'Flavor'], ['Chemistry', 'Integration'], ['Microbes', 'Integration'], ['Flavor', 'Integration']] }) },
  { id: 'microbe', name: '微生物分析流程', category: '科研', create: () => flow('微生物分析流程示意', [['Sample', '样品采集'], ['Extract', '核酸提取'], ['Bacteria', '细菌测序'], ['Fungi', '真菌测序'], ['QC', '质量控制'], ['Analysis', '群落分析']], { key: 'microbe', links: [['Sample', 'Extract'], ['Extract', 'Bacteria'], ['Extract', 'Fungi'], ['Bacteria', 'QC'], ['Fungi', 'QC'], ['QC', 'Analysis']] }) },
  { id: 'omics', name: '多组学分析流程', category: '科研', create: () => flow('多组学分析流程示意', [['Metagenome', '宏基因组'], ['Metabolome', '代谢组'], ['Flavor', '风味组'], ['Normalize', '标准化'], ['Integrate', '关联分析'], ['Review', '人工审查']], { key: 'omics', links: [['Metagenome', 'Normalize'], ['Metabolome', 'Normalize'], ['Flavor', 'Normalize'], ['Normalize', 'Integrate'], ['Integrate', 'Review']] }) },
  { id: 'database', name: '数据库关系图', category: '数据', create: () => ({ schemaVersion: 1, revision: 0, diagramType: 'er', title: '数据库关系示意', direction: 'TB', theme: 'light', nodes: [{ id: 'SAMPLE', label: '样品', attributes: ['string sample_id', 'string sample_name'] }, { id: 'COMPOUND', label: '化合物', attributes: ['string compound_id', 'string cas'] }], edges: [{ id: 'E1', from: 'SAMPLE', to: 'COMPOUND', label: 'contains' }], groups: [], styles: {}, metadata: { template: 'database', demonstration: true } }) },
  { id: 'architecture', name: '系统架构图', category: '系统', create: () => flow('系统架构示意', [['UI', '前端界面', 'Client'], ['Core', '分析引擎', 'Service'], ['Store', '本地数据', 'Service']], { key: 'architecture', groups: [{ id: 'Client', label: '客户端' }, { id: 'Service', label: '服务层' }], links: [['UI', 'Core'], ['Core', 'Store']] }) },
  { id: 'timeline', name: '项目时间线', category: '计划', create: () => ({ schemaVersion: 1, revision: 0, diagramType: 'timeline', title: '项目时间线示意', direction: 'TB', theme: 'light', nodes: [{ id: 'Start', label: '需求确认', period: '阶段一' }, { id: 'Build', label: '开发验证', period: '阶段二' }, { id: 'Review', label: '成果审查', period: '阶段三' }], edges: [], groups: [], styles: {}, metadata: { template: 'timeline', demonstration: true } }) },
]);

export function createTemplateSpec(templateId) {
  const template = STUDIO_TEMPLATES.find(item => item.id === templateId);
  if (!template) throw new Error(`Unknown template: ${templateId}`);
  return validateDiagramSpec(template.create());
}
