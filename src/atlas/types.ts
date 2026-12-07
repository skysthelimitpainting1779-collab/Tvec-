export type Polarity = 'affirmed' | 'negated' | 'uncertain';

export type PropositionStatus = 'active' | 'superseded' | 'contested' | 'retracted';

export type ConflictStatus =
  | 'open'
  | 'resolved_supersede_a'
  | 'resolved_supersede_b'
  | 'resolved_coexist_perspectives'
  | 'dismissed';

export type ConflictReason =
  | 'direct_negation'
  | 'mutually_exclusive_predicate'
  | 'value_divergence'
  | 'cross_perspective_account';

export interface OntologyEntityTypeSpec {
  name: string;
  parentClass: string;
  colorHex: string;
  description: string;
  allowedAttributes: string[];
}

export interface OntologyRelationTypeSpec {
  name: string;
  domainClasses: string[];
  rangeClasses: string[];
  inverseName?: string;
  description: string;
  singleValued?: boolean;
  mutuallyExclusiveWith?: string[];
}

export interface OntologyVersionSpec {
  version: string;
  semver: string;
  entityTypes: OntologyEntityTypeSpec[];
  relationTypes: OntologyRelationTypeSpec[];
  createdAt: string;
}

export interface PerspectiveRecord {
  workspaceId: string;
  perspectiveId: string;
  label: string;
  kind: 'speaker' | 'analyst' | 'system' | 'thread_actor';
  isolationMode: 'strict' | 'shared_read';
  createdAt: string;
}

export interface EvidenceEntry {
  workspaceId: string;
  messageId: string;
  seq: number;
  sender: string;
  role?: string;
  timestampLabel: string;
  rawText: string;
  sha256: string;
  perspectiveId: string;
  threadId: string;
  immutable: true;
  createdAt: string;
}

export interface SemanticAnnotation {
  workspaceId: string;
  annotationId: string;
  evidenceSeq: number;
  messageId: string;
  perspectiveId: string;
  ontologyVersion: string;
  startOffset: number;
  endOffset: number;
  exactSpan: string;
  entityType: string;
  colorHex: string;
  canonicalHint: string;
  confidence: number;
  uncertainty: number;
  overlappingWith: string[];
  status: 'active' | 'superseded' | 'rejected';
  createdAt: string;
}

export interface SemanticEntity {
  workspaceId: string;
  entityId: string;
  perspectiveId: string;
  canonicalName: string;
  entityType: string;
  parentType: string;
  ontologyVersion: string;
  aliases: string[];
  attributes: Record<string, string>;
  confidence: number;
  uncertainty: number;
  firstSeenSeq: number;
  lastSeenSeq: number;
  mentionCount: number;
  status: 'active' | 'merged' | 'superseded';
  mergedInto?: string;
}

export interface AttributedProposition {
  workspaceId: string;
  propId: string;
  perspectiveId: string;
  subjectEntityId: string;
  predicate: string;
  objectEntityId?: string;
  objectLiteral?: string;
  claimKey: string;
  claimText: string;
  polarity: Polarity;
  confidence: number;
  uncertainty: number;
  evidenceSeq: number;
  evidenceSha256: string;
  validFromSeq: number;
  validToSeq?: number;
  ontologyVersion: string;
  interpretationVersion: number;
  status: PropositionStatus;
  supersededBy?: string;
  supersedes?: string;
  dependsOnProps: string[];
  derivedFromAnnotations: string[];
  createdAt: string;
}

export interface TypedRelationEdge {
  workspaceId: string;
  edgeId: string;
  perspectiveId: string;
  sourceEntityId: string;
  targetEntityId: string;
  predicate: string;
  propId: string;
  evidenceSeq: number;
  validFromSeq: number;
  validToSeq?: number;
  weight: number;
  confidence: number;
  uncertainty: number;
  status: 'active' | 'superseded' | 'contested';
  ontologyVersion: string;
}

export interface ValidatorCheckResult {
  name:
    | 'temporalVisibility'
    | 'ontologyConstraints'
    | 'sourceProvenance'
    | 'transactionalConsistency'
    | 'stateVersionCompatibility';
  passed: boolean;
  message: string;
}

export interface ValidatorReport {
  valid: boolean;
  checks: ValidatorCheckResult[];
}

export interface MutationProposal {
  proposalId: string;
  workspaceId: string;
  perspectiveId: string;
  evidenceSeq: number;
  ontologyVersion: string;
  expectedStateVersion: number;
  annotations: SemanticAnnotation[];
  entities: Array<{
    entityId: string;
    canonicalName: string;
    entityType: string;
    parentType: string;
    aliases: string[];
    attributes: Record<string, string>;
    confidence: number;
    uncertainty: number;
  }>;
  propositions: Array<{
    propId: string;
    subjectEntityId: string;
    predicate: string;
    objectEntityId?: string;
    objectLiteral?: string;
    claimKey: string;
    claimText: string;
    polarity: Polarity;
    confidence: number;
    uncertainty: number;
    isResolutionUpdate: boolean;
    dependsOnProps: string[];
    derivedFromAnnotations: string[];
  }>;
  relations: Array<{
    edgeId: string;
    sourceEntityId: string;
    targetEntityId: string;
    predicate: string;
    propId: string;
    confidence: number;
    uncertainty: number;
  }>;
}

export interface DecisionRecord {
  proposalId: string;
  workspaceId: string;
  perspectiveId: string;
  evidenceSeq: number;
  ontologyVersion: string;
  stateVersion: number;
  decision: 'accepted' | 'rejected' | 'queued_conflict' | 'superseded';
  decisionReason: string;
  validatorReport: ValidatorReport;
  decidedAtSeq: number;
  createdAt: string;
}

export interface ConflictCase {
  conflictId: string;
  workspaceId: string;
  perspectiveId: string;
  claimKey: string;
  propAId: string;
  propBId: string;
  reason: ConflictReason;
  detectedAtSeq: number;
  status: ConflictStatus;
  resolutionNote?: string;
  resolvedAtSeq?: number;
}

export interface WikiFactSummary {
  propId: string;
  claimText: string;
  predicate: string;
  polarity: Polarity;
  confidence: number;
  uncertainty: number;
  status: PropositionStatus;
  evidenceSeq: number;
  interpretationVersion: number;
  perspectiveId: string;
}

export interface RelationshipWikiPage {
  workspaceId: string;
  pageKey: string;
  entityId: string;
  entityLabel: string;
  entityType: string;
  perspectiveId: string;
  compiledAtSeq: number;
  summaryMarkdown: string;
  activeFacts: WikiFactSummary[];
  historicalRevisions: WikiFactSummary[];
  openConflicts: ConflictCase[];
  uncertaintyNotes: string[];
  evidenceCitations: number[];
}

export interface CompiledAgentContext {
  workspaceId: string;
  perspectiveId: string;
  asOfSeq: number;
  virtualClockSeq: number;
  ontologyVersion: string;
  query: string;
  matchedEntities: SemanticEntity[];
  activePropositions: AttributedProposition[];
  historicalRevisions: AttributedProposition[];
  openConflicts: ConflictCase[];
  graphEdges: TypedRelationEdge[];
  wikiPages: RelationshipWikiPage[];
  evidenceCitations: EvidenceEntry[];
  contextBriefMarkdown: string;
}

export interface AtlasSnapshot {
  workspaceId: string;
  perspectiveId: string;
  asOfSeq: number;
  virtualClockSeq: number;
  schemaVersion: number;
  ontologyVersion: string;
  perspectives: PerspectiveRecord[];
  evidence: EvidenceEntry[];
  annotations: SemanticAnnotation[];
  entities: SemanticEntity[];
  propositions: AttributedProposition[];
  edges: TypedRelationEdge[];
  conflicts: ConflictCase[];
  decisions: DecisionRecord[];
  wikiPages: RelationshipWikiPage[];
}
