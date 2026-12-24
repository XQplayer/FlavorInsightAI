export type DiagramType = 'flowchart' | 'sequence' | 'state' | 'gantt' | 'mindmap' | 'class' | 'er' | 'timeline';
export type DiagramStatus = 'pending' | 'running' | 'complete' | 'failed';
export type DiagramTheme = 'light' | 'dark';
export interface DiagramNode {
  id: string;
  label: string;
  parentId?: string;
  groupId?: string;
  status?: DiagramStatus;
  start?: string;
  duration?: string;
  period?: string;
  attributes?: string[];
  methods?: string[];
}
export interface DiagramEdge { id: string; from: string; to: string; label?: string; }
export interface DiagramGroup { id: string; label: string; }
export interface DiagramSpec {
  schemaVersion: 1;
  revision: number;
  diagramType: DiagramType;
  title: string;
  direction: 'LR' | 'RL' | 'TB' | 'BT';
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  groups: DiagramGroup[];
  theme: DiagramTheme;
  /** Optional node fill colors keyed by node ID, as six-digit hex values. Applied by flowchart v1. */
  styles: Record<string, `#${string}`>;
  metadata: Record<string, unknown>;
}
export type DiagramPatch =
  | { op: 'updateNode'; id: string; changes: Partial<DiagramNode> }
  | { op: 'addNode'; node: DiagramNode }
  | { op: 'removeNode'; id: string }
  | { op: 'updateEdge'; id: string; changes: Partial<DiagramEdge> }
  | { op: 'addEdge'; edge: DiagramEdge }
  | { op: 'removeEdge'; id: string };
export declare function validateDiagramSpec(value: unknown): DiagramSpec;
export declare function patchDiagramSpec(spec: DiagramSpec, patch: DiagramPatch): DiagramSpec;
export declare const DIAGRAM_CAPABILITIES: Readonly<Record<DiagramType, Readonly<{
  edges?: boolean; groups?: boolean; direction?: boolean; status?: boolean; styles?: boolean;
  schedule?: boolean; hierarchy?: boolean; attributes?: boolean; methods?: boolean; period?: boolean;
}>>>;
