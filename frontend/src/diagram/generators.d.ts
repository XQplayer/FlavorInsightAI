import type { DiagramSpec, DiagramType } from './diagramSpec.js';
export declare const generators: Readonly<Record<DiagramType, (spec: DiagramSpec) => string>>;
export declare function generateMermaid(spec: DiagramSpec): string;
