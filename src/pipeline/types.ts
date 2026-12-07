export type ExtractionEngine = 'gemini' | 'local';

export interface ThreadMessage {
  id: string;
  index: number;
  sender: string;
  role?: string;
  timestamp: string;
  text: string;
}

export interface ThreadDataset {
  id: string;
  title: string;
  domain: string;
  description: string;
  messages: ThreadMessage[];
}

export interface ExtractedEntityCandidate {
  canonicalName: string;
  className: string;
  parentClass?: string;
  classDescription?: string;
  aliases: string[];
  properties: Record<string, string>;
  mentionSpan?: string;
}

export interface ExtractedRelationCandidate {
  sourceName: string;
  targetName: string;
  predicate: string;
  predicateDescription?: string;
  inversePredicate?: string;
  confidence: number;
  evidence: string;
}

export interface ExtractionDelta {
  messageId: string;
  stepIndex: number;
  engine: ExtractionEngine;
  summary: string;
  entities: ExtractedEntityCandidate[];
  relations: ExtractedRelationCandidate[];
}

export interface EntityNode {
  id: string;
  label: string;
  className: string;
  aliases: string[];
  properties: Record<string, string>;
  firstSeenStep: number;
  lastSeenStep: number;
  mentionCount: number;
  provenanceSteps: number[];
}

export interface RelationEdge {
  id: string;
  sourceId: string;
  targetId: string;
  predicate: string;
  confidence: number;
  evidenceSnippets: string[];
  firstSeenStep: number;
  lastSeenStep: number;
  provenanceSteps: number[];
  weight: number;
}

export interface OntologyClass {
  name: string;
  parentClass: string;
  description: string;
  colorHex: string;
  attributes: string[];
  instanceCount: number;
  firstSeenStep: number;
}

export interface OntologyPredicate {
  name: string;
  domainClasses: string[];
  rangeClasses: string[];
  description: string;
  inverseName?: string;
  usageCount: number;
  firstSeenStep: number;
}

export interface StepHighlightSet {
  stepIndex: number;
  addedNodeIds: string[];
  updatedNodeIds: string[];
  addedEdgeIds: string[];
  updatedEdgeIds: string[];
  addedClassNames: string[];
  addedPredicateNames: string[];
}

export interface PipelineState {
  nodes: Record<string, EntityNode>;
  edges: Record<string, RelationEdge>;
  classes: Record<string, OntologyClass>;
  predicates: Record<string, OntologyPredicate>;
  deltas: ExtractionDelta[];
  processedCount: number;
  highlights: StepHighlightSet | null;
}
