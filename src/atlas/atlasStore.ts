import { RecordId, type Surreal } from 'surrealdb';
import {
  buildMutationProposalFromEvidence,
  sha256Hex,
  slugKey,
} from './annotator.ts';
import {
  DEFAULT_ONTOLOGY_V1,
  getEntityTypeSpec,
  getRelationTypeSpec,
} from './ontologyRegistry.ts';
import {
  connectAtlasSurreal,
  resolveSurrealConnectionPlan,
  type ResolvedSurrealConnectionPlan,
  type SurrealConnectionOptions,
} from './surrealSchema.ts';
import type {
  AtlasSnapshot,
  AttributedProposition,
  CompiledAgentContext,
  ConflictCase,
  ConflictReason,
  DecisionRecord,
  EvidenceEntry,
  MutationProposal,
  OntologyVersionSpec,
  PerspectiveRecord,
  RelationshipWikiPage,
  SemanticAnnotation,
  SemanticEntity,
  TypedRelationEdge,
  ValidatorReport,
  WikiFactSummary,
} from './types.ts';
import { validateMutationProposal } from './validators.ts';

export interface IngestEvidenceInput {
  workspaceId: string;
  messageId: string;
  sender: string;
  role?: string;
  timestampLabel: string;
  rawText: string;
  threadId?: string;
  perspectiveId?: string;
  ontologyVersion?: string;
  /** Test/diagnostic fault hook for atomic rollback & tx_journal failure recovery tests */
  injectFailureAt?: 'during_tx' | 'after_tx_before_journal_commit';
}

export interface IngestStepOutcome {
  accepted: boolean;
  seq: number;
  perspectiveId: string;
  evidence: EvidenceEntry;
  proposal: MutationProposal;
  decision: DecisionRecord;
  validatorReport: ValidatorReport;
  conflictsCreated: ConflictCase[];
  supersededProps: Array<{ oldPropId: string; newPropId: string; flaggedDependents: string[] }>;
  updatedWikiPages: RelationshipWikiPage[];
}

export interface RecoveryReport {
  workspaceId: string;
  rolledBackTxIds: string[];
  reconciledTxIds: string[];
  virtualClockSeq: number;
  maxCommittedEvidenceSeq: number;
  consistent: boolean;
}

function recId(table: string, workspaceId: string, key: string): RecordId {
  return new RecordId(table, `${slugKey(workspaceId)}__${key}`);
}

function unwrapQueryResult<T = unknown>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length === 0) return [];
  if (Array.isArray(raw[0])) {
    return raw[0] as T[];
  }
  return raw as T[];
}

function mapEvidence(row: Record<string, unknown>): EvidenceEntry {
  return {
    workspaceId: String(row.workspace_id),
    messageId: String(row.message_id),
    seq: Number(row.seq),
    sender: String(row.sender),
    role: typeof row.role === 'string' ? row.role : undefined,
    timestampLabel: String(row.timestamp_label),
    rawText: String(row.raw_text),
    sha256: String(row.sha256),
    perspectiveId: String(row.perspective_id),
    threadId: String(row.thread_id),
    immutable: true,
    createdAt: String(row.created_at),
  };
}

function mapAnnotation(row: Record<string, unknown>): SemanticAnnotation {
  return {
    workspaceId: String(row.workspace_id),
    annotationId: String(row.annotation_id),
    evidenceSeq: Number(row.evidence_seq),
    messageId: String(row.message_id),
    perspectiveId: String(row.perspective_id),
    ontologyVersion: String(row.ontology_version),
    startOffset: Number(row.start_offset),
    endOffset: Number(row.end_offset),
    exactSpan: String(row.exact_span),
    entityType: String(row.entity_type),
    colorHex: String(row.color_hex),
    canonicalHint: String(row.canonical_hint),
    confidence: Number(row.confidence),
    uncertainty: Number(row.uncertainty),
    overlappingWith: Array.isArray(row.overlapping_with)
      ? row.overlapping_with.map(String)
      : [],
    status: row.status as SemanticAnnotation['status'],
    createdAt: String(row.created_at),
  };
}

function mapEntity(row: Record<string, unknown>): SemanticEntity {
  return {
    workspaceId: String(row.workspace_id),
    entityId: String(row.entity_id),
    perspectiveId: String(row.perspective_id),
    canonicalName: String(row.canonical_name),
    entityType: String(row.entity_type),
    parentType: String(row.parent_type),
    ontologyVersion: String(row.ontology_version),
    aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
    attributes:
      row.attributes && typeof row.attributes === 'object'
        ? Object.fromEntries(
            Object.entries(row.attributes as Record<string, unknown>).map(([k, v]) => [k, String(v)])
          )
        : {},
    confidence: Number(row.confidence),
    uncertainty: Number(row.uncertainty),
    firstSeenSeq: Number(row.first_seen_seq),
    lastSeenSeq: Number(row.last_seen_seq),
    mentionCount: Number(row.mention_count),
    status: row.status as SemanticEntity['status'],
    mergedInto: typeof row.merged_into === 'string' ? row.merged_into : undefined,
  };
}

function mapProposition(row: Record<string, unknown>): AttributedProposition {
  return {
    workspaceId: String(row.workspace_id),
    propId: String(row.prop_id),
    perspectiveId: String(row.perspective_id),
    subjectEntityId: String(row.subject_entity_id),
    predicate: String(row.predicate),
    objectEntityId: typeof row.object_entity_id === 'string' ? row.object_entity_id : undefined,
    objectLiteral: typeof row.object_literal === 'string' ? row.object_literal : undefined,
    claimKey: String(row.claim_key),
    claimText: String(row.claim_text),
    polarity: row.polarity as AttributedProposition['polarity'],
    confidence: Number(row.confidence),
    uncertainty: Number(row.uncertainty),
    evidenceSeq: Number(row.evidence_seq),
    evidenceSha256: String(row.evidence_sha256),
    validFromSeq: Number(row.valid_from_seq),
    validToSeq: typeof row.valid_to_seq === 'number' ? row.valid_to_seq : undefined,
    ontologyVersion: String(row.ontology_version),
    interpretationVersion: Number(row.interpretation_version),
    status: row.status as AttributedProposition['status'],
    supersededBy: typeof row.superseded_by === 'string' ? row.superseded_by : undefined,
    supersedes: typeof row.supersedes === 'string' ? row.supersedes : undefined,
    dependsOnProps: Array.isArray(row.depends_on_props) ? row.depends_on_props.map(String) : [],
    derivedFromAnnotations: Array.isArray(row.derived_from_annotations)
      ? row.derived_from_annotations.map(String)
      : [],
    createdAt: String(row.created_at),
  };
}

function mapEdge(row: Record<string, unknown>): TypedRelationEdge {
  return {
    workspaceId: String(row.workspace_id),
    edgeId: String(row.edge_id),
    perspectiveId: String(row.perspective_id),
    sourceEntityId: String(row.source_entity_id),
    targetEntityId: String(row.target_entity_id),
    predicate: String(row.predicate),
    propId: String(row.prop_id),
    evidenceSeq: Number(row.evidence_seq),
    validFromSeq: Number(row.valid_from_seq),
    validToSeq: typeof row.valid_to_seq === 'number' ? row.valid_to_seq : undefined,
    weight: Number(row.weight),
    confidence: Number(row.confidence),
    uncertainty: Number(row.uncertainty),
    status: row.status as TypedRelationEdge['status'],
    ontologyVersion: String(row.ontology_version),
  };
}

function mapConflict(row: Record<string, unknown>): ConflictCase {
  return {
    conflictId: String(row.conflict_id),
    workspaceId: String(row.workspace_id),
    perspectiveId: String(row.perspective_id),
    claimKey: String(row.claim_key),
    propAId: String(row.prop_a_id),
    propBId: String(row.prop_b_id),
    reason: row.reason as ConflictReason,
    detectedAtSeq: Number(row.detected_at_seq),
    status: row.status as ConflictCase['status'],
    resolutionNote: typeof row.resolution_note === 'string' ? row.resolution_note : undefined,
    resolvedAtSeq: typeof row.resolved_at_seq === 'number' ? row.resolved_at_seq : undefined,
  };
}

function mapDecision(row: Record<string, unknown>): DecisionRecord {
  return {
    proposalId: String(row.proposal_id),
    workspaceId: String(row.workspace_id),
    perspectiveId: String(row.perspective_id),
    evidenceSeq: Number(row.evidence_seq),
    ontologyVersion: String(row.ontology_version),
    stateVersion: Number(row.state_version),
    decision: row.decision as DecisionRecord['decision'],
    decisionReason: String(row.decision_reason),
    validatorReport: row.validator_report as ValidatorReport,
    decidedAtSeq: Number(row.decided_at_seq),
    createdAt: String(row.created_at),
  };
}

function mapWiki(row: Record<string, unknown>): RelationshipWikiPage {
  return {
    workspaceId: String(row.workspace_id),
    pageKey: String(row.page_key),
    entityId: String(row.entity_id),
    entityLabel: String(row.entity_label),
    entityType: String(row.entity_type),
    perspectiveId: String(row.perspective_id),
    compiledAtSeq: Number(row.compiled_at_seq),
    summaryMarkdown: String(row.summary_markdown),
    activeFacts: Array.isArray(row.active_facts) ? (row.active_facts as WikiFactSummary[]) : [],
    historicalRevisions: Array.isArray(row.historical_revisions)
      ? (row.historical_revisions as WikiFactSummary[])
      : [],
    openConflicts: Array.isArray(row.open_conflicts)
      ? (row.open_conflicts as ConflictCase[])
      : [],
    uncertaintyNotes: Array.isArray(row.uncertainty_notes)
      ? row.uncertainty_notes.map(String)
      : [],
    evidenceCitations: Array.isArray(row.evidence_citations)
      ? row.evidence_citations.map(Number)
      : [],
  };
}

function mapOntology(row: Record<string, unknown>): OntologyVersionSpec {
  return {
    version: String(row.version),
    semver: String(row.semver),
    entityTypes: Array.isArray(row.entity_types)
      ? (row.entity_types as OntologyVersionSpec['entityTypes'])
      : [],
    relationTypes: Array.isArray(row.relation_types)
      ? (row.relation_types as OntologyVersionSpec['relationTypes'])
      : [],
    createdAt: String(row.created_at),
  };
}

function mapPerspective(row: Record<string, unknown>): PerspectiveRecord {
  return {
    workspaceId: String(row.workspace_id),
    perspectiveId: String(row.perspective_id),
    label: String(row.label),
    kind: row.kind as PerspectiveRecord['kind'],
    isolationMode: row.isolation_mode as PerspectiveRecord['isolationMode'],
    createdAt: String(row.created_at),
  };
}

function projectPropositionAsOf(prop: AttributedProposition, asOfSeq: number): AttributedProposition {
  if (prop.validToSeq !== undefined && prop.validToSeq > asOfSeq) {
    return {
      ...prop,
      validToSeq: undefined,
      supersededBy: undefined,
      status: prop.status === 'superseded' ? 'active' : prop.status,
    };
  }
  return prop;
}

function projectEdgeAsOf(edge: TypedRelationEdge, asOfSeq: number): TypedRelationEdge {
  if (edge.validToSeq !== undefined && edge.validToSeq > asOfSeq) {
    return {
      ...edge,
      validToSeq: undefined,
      status: edge.status === 'superseded' ? 'active' : edge.status,
    };
  }
  return edge;
}

export class AtlasBackend {
  private readonly db: Surreal;
  private readonly connectionPlan: ResolvedSurrealConnectionPlan;

  private constructor(db: Surreal, connectionPlan: ResolvedSurrealConnectionPlan) {
    this.db = db;
    this.connectionPlan = connectionPlan;
  }

  static async create(opts: SurrealConnectionOptions = {}): Promise<AtlasBackend> {
    const plan = resolveSurrealConnectionPlan(opts);
    const db = await connectAtlasSurreal(opts);
    return new AtlasBackend(db, plan);
  }

  async close(): Promise<void> {
    await this.db.close();
  }

  getSurreal(): Surreal {
    return this.db;
  }

  getConnectionSummary(): Omit<ResolvedSurrealConnectionPlan, 'endpoint'> {
    const { endpoint: _omitted, ...safeSummary } = this.connectionPlan;
    return safeSummary;
  }

  async listWorkspaces(): Promise<
    Array<{
      workspaceId: string;
      virtualClockSeq: number;
      ontologyVersion: string;
      schemaVersion: number;
      updatedAt: string;
    }>
  > {
    const raw = await this.db
      .query(
        'SELECT workspace_id, virtual_clock_seq, ontology_version, schema_version, updated_at FROM atlas_ledger_meta ORDER BY updated_at DESC'
      )
      .collect();
    return unwrapQueryResult<Record<string, unknown>>(raw).map((r) => ({
      workspaceId: String(r.workspace_id),
      virtualClockSeq: Number(r.virtual_clock_seq),
      ontologyVersion: String(r.ontology_version),
      schemaVersion: Number(r.schema_version),
      updatedAt: String(r.updated_at),
    }));
  }

  async verifyLedgerImmutability(workspaceId: string): Promise<{
    workspaceId: string;
    evidenceCount: number;
    guardEnforced: boolean;
    detail: string;
  }> {
    const countRaw = await this.db
      .query('SELECT count() FROM evidence_entry WHERE workspace_id = $ws GROUP ALL', {
        ws: workspaceId,
      })
      .collect();
    const countRows = unwrapQueryResult<Record<string, unknown>>(countRaw);
    const evidenceCount = countRows.length > 0 ? Number(countRows[0].count ?? 0) : 0;
    if (evidenceCount === 0) {
      return {
        workspaceId,
        evidenceCount: 0,
        guardEnforced: true,
        detail: 'SurrealDB immutable_guard event is registered; ingest at least one message to test live row mutation rejection.',
      };
    }

    try {
      await this.db
        .query('UPDATE evidence_entry SET raw_text = "tamper_probe" WHERE workspace_id = $ws', {
          ws: workspaceId,
        })
        .collect();
      return {
        workspaceId,
        evidenceCount,
        guardEnforced: false,
        detail: 'Unexpectedly permitted mutation on evidence_entry.',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        workspaceId,
        evidenceCount,
        guardEnforced: /immutable/i.test(msg),
        detail: msg,
      };
    }
  }

  async ensureWorkspaceInitialized(workspaceId: string): Promise<{
    schemaVersion: number;
    ontologyVersion: string;
    virtualClockSeq: number;
  }> {
    const metaRec = recId('atlas_ledger_meta', workspaceId, 'meta');
    const existingRaw = await this.db
      .query('SELECT * FROM $id', { id: metaRec })
      .collect();
    const rows = unwrapQueryResult<Record<string, unknown>>(existingRaw);
    if (rows.length > 0) {
      return {
        schemaVersion: Number(rows[0].schema_version),
        ontologyVersion: String(rows[0].ontology_version),
        virtualClockSeq: Number(rows[0].virtual_clock_seq),
      };
    }

    const now = new Date().toISOString();
    const ontoRec = recId('ontology_version', workspaceId, slugKey(DEFAULT_ONTOLOGY_V1.version));
    const perspRec = recId('perspective', workspaceId, 'global');

    await this.db
      .query(
        `BEGIN TRANSACTION;
         UPSERT $metaId SET
           workspace_id = $ws,
           schema_version = 1,
           ontology_version = $ontoVer,
           virtual_clock_seq = 0,
           last_committed_message_seq = 0,
           tx_journal_status = 'idle',
           active_tx_id = NONE,
           updated_at = $now;
         UPSERT $ontoId SET
           workspace_id = $ws,
           version = $ontoVer,
           semver = $semver,
           entity_types = $entityTypes,
           relation_types = $relationTypes,
           created_at = $ontoCreated;
         UPSERT $perspId SET
           workspace_id = $ws,
           perspective_id = 'global',
           label = 'Shared Analytical Account',
           kind = 'analyst',
           isolation_mode = 'strict',
           created_at = $now;
         COMMIT TRANSACTION;`,
        {
          metaId: metaRec,
          ontoId: ontoRec,
          perspId: perspRec,
          ws: workspaceId,
          ontoVer: DEFAULT_ONTOLOGY_V1.version,
          semver: DEFAULT_ONTOLOGY_V1.semver,
          entityTypes: DEFAULT_ONTOLOGY_V1.entityTypes,
          relationTypes: DEFAULT_ONTOLOGY_V1.relationTypes,
          ontoCreated: DEFAULT_ONTOLOGY_V1.createdAt,
          now,
        }
      )
      .collect();

    return {
      schemaVersion: 1,
      ontologyVersion: DEFAULT_ONTOLOGY_V1.version,
      virtualClockSeq: 0,
    };
  }

  async ensurePerspective(
    workspaceId: string,
    perspectiveId: string,
    label?: string,
    kind: PerspectiveRecord['kind'] = 'speaker'
  ): Promise<PerspectiveRecord> {
    await this.ensureWorkspaceInitialized(workspaceId);
    const pRec = recId('perspective', workspaceId, slugKey(perspectiveId));
    const existingRaw = await this.db.query('SELECT * FROM $id', { id: pRec }).collect();
    const rows = unwrapQueryResult<Record<string, unknown>>(existingRaw);
    if (rows.length > 0) return mapPerspective(rows[0]);

    const now = new Date().toISOString();
    const createdRaw = await this.db
      .query(
        `CREATE $id SET
           workspace_id = $ws,
           perspective_id = $pid,
           label = $label,
           kind = $kind,
           isolation_mode = 'strict',
           created_at = $now
         RETURN AFTER`,
        {
          id: pRec,
          ws: workspaceId,
          pid: perspectiveId,
          label: label ?? perspectiveId,
          kind,
          now,
        }
      )
      .collect();
    return mapPerspective(unwrapQueryResult<Record<string, unknown>>(createdRaw)[0]);
  }

  async getOntologyVersion(workspaceId: string, version?: string): Promise<OntologyVersionSpec> {
    const meta = await this.ensureWorkspaceInitialized(workspaceId);
    const target = version ?? meta.ontologyVersion;
    const raw = await this.db
      .query(
        'SELECT * FROM ontology_version WHERE workspace_id = $ws AND version = $ver LIMIT 1',
        { ws: workspaceId, ver: target }
      )
      .collect();
    const rows = unwrapQueryResult<Record<string, unknown>>(raw);
    if (rows.length === 0) {
      throw new Error(`Ontology version "${target}" not registered for workspace "${workspaceId}".`);
    }
    return mapOntology(rows[0]);
  }

  async registerOntologyVersion(
    workspaceId: string,
    spec: OntologyVersionSpec,
    activate = true
  ): Promise<OntologyVersionSpec> {
    await this.ensureWorkspaceInitialized(workspaceId);
    const ontoRec = recId('ontology_version', workspaceId, slugKey(spec.version));
    await this.db
      .query(
        `UPSERT $id SET
           workspace_id = $ws,
           version = $ver,
           semver = $semver,
           entity_types = $entityTypes,
           relation_types = $relationTypes,
           created_at = $createdAt`,
        {
          id: ontoRec,
          ws: workspaceId,
          ver: spec.version,
          semver: spec.semver,
          entityTypes: spec.entityTypes,
          relationTypes: spec.relationTypes,
          createdAt: spec.createdAt || new Date().toISOString(),
        }
      )
      .collect();
    if (activate) {
      const metaRec = recId('atlas_ledger_meta', workspaceId, 'meta');
      await this.db
        .query(
          'UPDATE $id SET ontology_version = $ver, updated_at = $now',
          { id: metaRec, ver: spec.version, now: new Date().toISOString() }
        )
        .collect();
    }
    return spec;
  }

  async listOntologyVersions(workspaceId: string): Promise<OntologyVersionSpec[]> {
    await this.ensureWorkspaceInitialized(workspaceId);
    const raw = await this.db
      .query('SELECT * FROM ontology_version WHERE workspace_id = $ws ORDER BY created_at ASC', {
        ws: workspaceId,
      })
      .collect();
    return unwrapQueryResult<Record<string, unknown>>(raw).map(mapOntology);
  }

  async ingestEvidence(input: IngestEvidenceInput): Promise<IngestStepOutcome> {
    const workspaceId = input.workspaceId;
    const perspectiveId = input.perspectiveId?.trim() || 'global';
    const meta = await this.ensureWorkspaceInitialized(workspaceId);
    await this.ensurePerspective(workspaceId, perspectiveId, perspectiveId);

    const ontology = await this.getOntologyVersion(workspaceId, input.ontologyVersion);
    const seq = meta.virtualClockSeq + 1;
    const now = new Date().toISOString();
    const sha256 = sha256Hex(input.rawText);

    const evidence: EvidenceEntry = {
      workspaceId,
      messageId: input.messageId,
      seq,
      sender: input.sender,
      role: input.role,
      timestampLabel: input.timestampLabel,
      rawText: input.rawText,
      sha256,
      perspectiveId,
      threadId: input.threadId ?? 'default',
      immutable: true,
      createdAt: now,
    };

    // Query existing entities & propositions strictly scoped to this perspective & seq <= meta.virtualClockSeq
    const existingEntitiesRaw = await this.db
      .query(
        'SELECT * FROM semantic_entity WHERE workspace_id = $ws AND perspective_id = $pid AND first_seen_seq <= $maxSeq',
        { ws: workspaceId, pid: perspectiveId, maxSeq: meta.virtualClockSeq }
      )
      .collect();
    const existingEntities = unwrapQueryResult<Record<string, unknown>>(existingEntitiesRaw).map(mapEntity);

    const existingPropsRaw = await this.db
      .query(
        'SELECT * FROM proposition WHERE workspace_id = $ws AND perspective_id = $pid AND evidence_seq <= $maxSeq',
        { ws: workspaceId, pid: perspectiveId, maxSeq: meta.virtualClockSeq }
      )
      .collect();
    const existingPropositions = unwrapQueryResult<Record<string, unknown>>(existingPropsRaw).map(
      mapProposition
    );

    const proposal = buildMutationProposalFromEvidence({
      workspaceId,
      perspectiveId,
      seq,
      messageId: input.messageId,
      sender: input.sender,
      role: input.role,
      rawText: input.rawText,
      ontology,
      expectedStateVersion: meta.schemaVersion,
      existingEntities,
      existingPropositions,
      createdAt: now,
    });

    return this.commitValidatedProposal({
      workspaceId,
      perspectiveId,
      evidence,
      proposal,
      ontology,
      meta,
      existingEntities,
      existingPropositions,
      injectFailureAt: input.injectFailureAt,
    });
  }

  /** Allows explicit submission of custom/agent MutationProposals through the deterministic validators */
  async evaluateAndCommitProposal(params: {
    evidence: EvidenceEntry;
    proposal: MutationProposal;
  }): Promise<IngestStepOutcome> {
    const { evidence, proposal } = params;
    const workspaceId = evidence.workspaceId;
    const perspectiveId = proposal.perspectiveId;
    const meta = await this.ensureWorkspaceInitialized(workspaceId);
    await this.ensurePerspective(workspaceId, perspectiveId, perspectiveId);
    const ontology = await this.getOntologyVersion(workspaceId, proposal.ontologyVersion);

    const existingEntitiesRaw = await this.db
      .query(
        'SELECT * FROM semantic_entity WHERE workspace_id = $ws AND perspective_id = $pid AND first_seen_seq <= $maxSeq',
        { ws: workspaceId, pid: perspectiveId, maxSeq: meta.virtualClockSeq }
      )
      .collect();
    const existingEntities = unwrapQueryResult<Record<string, unknown>>(existingEntitiesRaw).map(mapEntity);

    const existingPropsRaw = await this.db
      .query(
        'SELECT * FROM proposition WHERE workspace_id = $ws AND perspective_id = $pid AND evidence_seq <= $maxSeq',
        { ws: workspaceId, pid: perspectiveId, maxSeq: meta.virtualClockSeq }
      )
      .collect();
    const existingPropositions = unwrapQueryResult<Record<string, unknown>>(existingPropsRaw).map(
      mapProposition
    );

    return this.commitValidatedProposal({
      workspaceId,
      perspectiveId,
      evidence,
      proposal,
      ontology,
      meta,
      existingEntities,
      existingPropositions,
    });
  }

  private async commitValidatedProposal(params: {
    workspaceId: string;
    perspectiveId: string;
    evidence: EvidenceEntry;
    proposal: MutationProposal;
    ontology: OntologyVersionSpec;
    meta: { schemaVersion: number; ontologyVersion: string; virtualClockSeq: number };
    existingEntities: SemanticEntity[];
    existingPropositions: AttributedProposition[];
    injectFailureAt?: 'during_tx' | 'after_tx_before_journal_commit';
  }): Promise<IngestStepOutcome> {
    const {
      workspaceId,
      perspectiveId,
      evidence,
      proposal,
      ontology,
      meta,
      existingEntities,
      existingPropositions,
      injectFailureAt,
    } = params;

    const seq = evidence.seq;
    const now = new Date().toISOString();
    const expectedNextSeq = meta.virtualClockSeq + 1;

    const validatorReport = validateMutationProposal(proposal, {
      expectedNextSeq,
      currentSchemaVersion: meta.schemaVersion,
      ontology,
      evidence,
      existingEntities,
    });

    if (!validatorReport.valid) {
      const failedReasons = validatorReport.checks
        .filter((c) => !c.passed)
        .map((c) => `${c.name}: ${c.message}`)
        .join(' | ');
      const decisionRec: DecisionRecord = {
        proposalId: proposal.proposalId,
        workspaceId,
        perspectiveId,
        evidenceSeq: seq,
        ontologyVersion: ontology.version,
        stateVersion: meta.schemaVersion,
        decision: 'rejected',
        decisionReason: failedReasons,
        validatorReport,
        decidedAtSeq: meta.virtualClockSeq,
        createdAt: now,
      };
      await this.db
        .query(
          `UPSERT $id SET
             proposal_id = $pid,
             workspace_id = $ws,
             perspective_id = $persp,
             evidence_seq = $seq,
             ontology_version = $onto,
             state_version = $sv,
             decision = 'rejected',
             decision_reason = $reason,
             validator_report = $report,
             decided_at_seq = $decSeq,
             created_at = $now`,
          {
            id: recId('decision_record', workspaceId, `${proposal.proposalId}_${Date.now()}`),
            pid: proposal.proposalId,
            ws: workspaceId,
            persp: perspectiveId,
            seq,
            onto: ontology.version,
            sv: meta.schemaVersion,
            reason: failedReasons,
            report: validatorReport,
            decSeq: meta.virtualClockSeq,
            now,
          }
        )
        .collect();

      return {
        accepted: false,
        seq: meta.virtualClockSeq,
        perspectiveId,
        evidence,
        proposal,
        decision: decisionRec,
        validatorReport,
        conflictsCreated: [],
        supersededProps: [],
        updatedWikiPages: [],
      };
    }

    // Write-ahead TX Journal BEFORE opening SurrealDB transaction
    const txId = `tx_s${seq}_${Date.now()}`;
    const txRec = recId('tx_journal', workspaceId, txId);
    await this.db
      .query(
        `CREATE $txId SET
           tx_id = $txStr,
           workspace_id = $ws,
           seq = $seq,
           phase = 'started',
           payload_sha256 = $sha,
           error_note = NONE,
           started_at = $now,
           completed_at = NONE`,
        {
          txId: txRec,
          txStr: txId,
          ws: workspaceId,
          seq,
          sha: evidence.sha256,
          now,
        }
      )
      .collect();

    // Evaluate contradiction & supersession against existing propositions in same perspective
    const conflictsCreated: ConflictCase[] = [];
    const supersededProps: Array<{ oldPropId: string; newPropId: string; flaggedDependents: string[] }> = [];
    const existingById = new Map(existingEntities.map((e) => [e.entityId, e]));
    const activeExistingProps = existingPropositions.filter(
      (p) => p.status === 'active' || p.status === 'contested'
    );

    const newPropsToWrite: AttributedProposition[] = [];
    const propUpdates: Array<{
      propId: string;
      status: AttributedProposition['status'];
      validToSeq?: number;
      supersededBy?: string;
      uncertainty: number;
    }> = [];
    const supersedesLinks: Array<{ fromPropId: string; toPropId: string }> = [];
    const contradictsLinks: Array<{ fromPropId: string; toPropId: string; conflictId: string }> = [];

    for (const cand of proposal.propositions) {
      const relSpec = getRelationTypeSpec(ontology, cand.predicate);
      const exclusiveSet = new Set(relSpec?.mutuallyExclusiveWith ?? []);

      const matchingPrior = activeExistingProps.filter((oldP) => {
        if (oldP.claimKey === cand.claimKey) return true;
        if (
          exclusiveSet.has(oldP.predicate) &&
          oldP.subjectEntityId === cand.subjectEntityId &&
          oldP.objectEntityId === cand.objectEntityId
        ) {
          return true;
        }
        return false;
      });

      let supersedingTarget: AttributedProposition | undefined;
      let conflictingTarget: AttributedProposition | undefined;
      let conflictReason: ConflictReason = 'value_divergence';
      let isExactReinforcement = false;

      for (const oldP of matchingPrior) {
        const sameTarget =
          oldP.objectEntityId === cand.objectEntityId &&
          (oldP.objectLiteral ?? '') === (cand.objectLiteral ?? '') &&
          oldP.predicate === cand.predicate;

        if (sameTarget && oldP.polarity === cand.polarity) {
          isExactReinforcement = true;
          continue;
        }

        if (oldP.polarity !== cand.polarity) {
          if (cand.isResolutionUpdate) {
            supersedingTarget = oldP;
          } else {
            conflictingTarget = oldP;
            conflictReason = 'direct_negation';
          }
          break;
        }

        if (exclusiveSet.has(oldP.predicate)) {
          if (cand.isResolutionUpdate) {
            supersedingTarget = oldP;
          } else {
            conflictingTarget = oldP;
            conflictReason = 'mutually_exclusive_predicate';
          }
          break;
        }

        if ((relSpec?.singleValued || cand.predicate === 'has_status') && !sameTarget) {
          if (cand.isResolutionUpdate) {
            supersedingTarget = oldP;
          } else {
            conflictingTarget = oldP;
            conflictReason = 'value_divergence';
          }
          break;
        }
      }

      if (isExactReinforcement && !supersedingTarget && !conflictingTarget) {
        // Exact reinforcement without changing truth value
        const prior = matchingPrior[0];
        propUpdates.push({
          propId: prior.propId,
          status: prior.status,
          validToSeq: prior.validToSeq,
          supersededBy: prior.supersededBy,
          uncertainty: Math.max(0.03, Number((prior.uncertainty * 0.75).toFixed(3))),
        });
        continue;
      }

      let status: AttributedProposition['status'] = 'active';
      let interpretationVersion = 1;
      let supersedesId: string | undefined;
      let finalUncertainty = cand.uncertainty;

      if (supersedingTarget) {
        interpretationVersion = supersedingTarget.interpretationVersion + 1;
        supersedesId = supersedingTarget.propId;
        propUpdates.push({
          propId: supersedingTarget.propId,
          status: 'superseded',
          validToSeq: seq,
          supersededBy: cand.propId,
          uncertainty: supersedingTarget.uncertainty,
        });
        supersedesLinks.push({
          fromPropId: cand.propId,
          toPropId: supersedingTarget.propId,
        });

        // Dependency Cascade Tracking: flag active downstream propositions dependent on superseded premise
        const dependentProps = existingPropositions.filter(
          (p) =>
            p.status === 'active' &&
            p.dependsOnProps.includes(supersedingTarget!.propId) &&
            p.propId !== cand.propId
        );
        const flaggedIds: string[] = [];
        for (const dep of dependentProps) {
          propUpdates.push({
            propId: dep.propId,
            status: 'contested',
            validToSeq: dep.validToSeq,
            supersededBy: dep.supersededBy,
            uncertainty: Math.min(0.92, Number((dep.uncertainty + 0.35).toFixed(3))),
          });
          flaggedIds.push(dep.propId);
        }

        supersededProps.push({
          oldPropId: supersedingTarget.propId,
          newPropId: cand.propId,
          flaggedDependents: flaggedIds,
        });
      } else if (conflictingTarget) {
        status = 'contested';
        finalUncertainty = Math.max(cand.uncertainty, 0.58);
        const conflictId = `conf_${slugKey(perspectiveId)}_s${seq}_${conflictsCreated.length}`;
        propUpdates.push({
          propId: conflictingTarget.propId,
          status: 'contested',
          validToSeq: conflictingTarget.validToSeq,
          supersededBy: conflictingTarget.supersededBy,
          uncertainty: Math.max(conflictingTarget.uncertainty, 0.58),
        });
        contradictsLinks.push({
          fromPropId: cand.propId,
          toPropId: conflictingTarget.propId,
          conflictId,
        });
        conflictsCreated.push({
          conflictId,
          workspaceId,
          perspectiveId,
          claimKey: cand.claimKey,
          propAId: conflictingTarget.propId,
          propBId: cand.propId,
          reason: conflictReason,
          detectedAtSeq: seq,
          status: 'open',
        });
      }

      newPropsToWrite.push({
        workspaceId,
        propId: cand.propId,
        perspectiveId,
        subjectEntityId: cand.subjectEntityId,
        predicate: cand.predicate,
        objectEntityId: cand.objectEntityId,
        objectLiteral: cand.objectLiteral,
        claimKey: cand.claimKey,
        claimText: cand.claimText,
        polarity: cand.polarity,
        confidence: cand.confidence,
        uncertainty: finalUncertainty,
        evidenceSeq: seq,
        evidenceSha256: evidence.sha256,
        validFromSeq: seq,
        validToSeq: undefined,
        ontologyVersion: ontology.version,
        interpretationVersion,
        status,
        supersededBy: undefined,
        supersedes: supersedesId,
        dependsOnProps: cand.dependsOnProps,
        derivedFromAnnotations: cand.derivedFromAnnotations,
        createdAt: now,
      });
    }

    const decisionKind: DecisionRecord['decision'] =
      conflictsCreated.length > 0
        ? 'queued_conflict'
        : supersededProps.length > 0
          ? 'superseded'
          : 'accepted';

    const decisionReason =
      conflictsCreated.length > 0
        ? `Accepted into contested state with ${conflictsCreated.length} detected contradiction(s).`
        : supersededProps.length > 0
          ? `Accepted versioned interpretation superseding ${supersededProps.length} prior proposition(s).`
          : `All ${proposal.propositions.length} propositions verified and committed at clock seq=${seq}.`;

    const decisionRecord: DecisionRecord = {
      proposalId: proposal.proposalId,
      workspaceId,
      perspectiveId,
      evidenceSeq: seq,
      ontologyVersion: ontology.version,
      stateVersion: meta.schemaVersion,
      decision: decisionKind,
      decisionReason,
      validatorReport,
      decidedAtSeq: seq,
      createdAt: now,
    };

    // Execute inside an atomic SurrealDB ACID Transaction
    try {
      const statements: string[] = ['BEGIN TRANSACTION;'];
      const bindings: Record<string, unknown> = {
        ws: workspaceId,
        persp: perspectiveId,
        seq,
        now,
      };

      // 1. Append immutable evidence_entry
      const evRec = recId('evidence_entry', workspaceId, `s${seq}`);
      bindings.evRec = evRec;
      statements.push(`
        CREATE $evRec SET
          workspace_id = $ws,
          message_id = $evMsgId,
          seq = $seq,
          sender = $evSender,
          role = $evRole,
          timestamp_label = $evTs,
          raw_text = $evText,
          sha256 = $evSha,
          perspective_id = $persp,
          thread_id = $evThread,
          immutable = true,
          created_at = $now;
      `);
      bindings.evMsgId = evidence.messageId;
      bindings.evSender = evidence.sender;
      bindings.evRole = evidence.role;
      bindings.evTs = evidence.timestampLabel;
      bindings.evText = evidence.rawText;
      bindings.evSha = evidence.sha256;
      bindings.evThread = evidence.threadId;

      // 2. Write exact overlapping color-coded annotations
      proposal.annotations.forEach((ann, idx) => {
        const aKey = `annRec_${idx}`;
        const pKey = `annVal_${idx}`;
        bindings[aKey] = recId('annotation', workspaceId, ann.annotationId);
        bindings[pKey] = {
          workspace_id: ann.workspaceId,
          annotation_id: ann.annotationId,
          evidence_seq: ann.evidenceSeq,
          message_id: ann.messageId,
          perspective_id: ann.perspectiveId,
          ontology_version: ann.ontologyVersion,
          start_offset: ann.startOffset,
          end_offset: ann.endOffset,
          exact_span: ann.exactSpan,
          entity_type: ann.entityType,
          color_hex: ann.colorHex,
          canonical_hint: ann.canonicalHint,
          confidence: ann.confidence,
          uncertainty: ann.uncertainty,
          overlapping_with: ann.overlappingWith,
          status: ann.status,
          created_at: ann.createdAt,
        };
        statements.push(`CREATE $${aKey} CONTENT $${pKey};`);
      });

      // 3. Upsert stable semantic entities within isolated perspective
      proposal.entities.forEach((ent, idx) => {
        const eKey = `entRec_${idx}`;
        const prev = existingById.get(ent.entityId);
        bindings[eKey] = recId('semantic_entity', workspaceId, ent.entityId);
        if (prev) {
          const mergedAliases = Array.from(new Set([...prev.aliases, ...ent.aliases]));
          const mergedAttrs = { ...prev.attributes, ...ent.attributes };
          bindings[`entAliases_${idx}`] = mergedAliases;
          bindings[`entAttrs_${idx}`] = mergedAttrs;
          bindings[`entMentions_${idx}`] = prev.mentionCount + 1;
          bindings[`entConf_${idx}`] = Number(((prev.confidence + ent.confidence) / 2).toFixed(3));
          bindings[`entUnc_${idx}`] = Number(((prev.uncertainty + ent.uncertainty) / 2).toFixed(3));
          statements.push(`
            UPDATE $${eKey} SET
              aliases = $entAliases_${idx},
              attributes = $entAttrs_${idx},
              last_seen_seq = $seq,
              mention_count = $entMentions_${idx},
              confidence = $entConf_${idx},
              uncertainty = $entUnc_${idx};
          `);
        } else {
          bindings[`entData_${idx}`] = {
            workspace_id: workspaceId,
            entity_id: ent.entityId,
            perspective_id: perspectiveId,
            canonical_name: ent.canonicalName,
            entity_type: ent.entityType,
            parent_type: ent.parentType,
            ontology_version: ontology.version,
            aliases: ent.aliases,
            attributes: ent.attributes,
            confidence: ent.confidence,
            uncertainty: ent.uncertainty,
            first_seen_seq: seq,
            last_seen_seq: seq,
            mention_count: 1,
            status: 'active',
            merged_into: undefined,
          };
          statements.push(`CREATE $${eKey} CONTENT $entData_${idx};`);
        }
      });

      // Simulated mid-transaction failure for crash-recovery verification
      if (injectFailureAt === 'during_tx') {
        statements.push(`THROW 'Simulated crash before SurrealDB COMMIT';`);
      }

      // 4. Write new propositions + provenance evidenced_by + depends_on_rel edges
      newPropsToWrite.forEach((p, idx) => {
        const pRecKey = `propRec_${idx}`;
        const pRec = recId('proposition', workspaceId, p.propId);
        bindings[pRecKey] = pRec;
        bindings[`propData_${idx}`] = {
          workspace_id: p.workspaceId,
          prop_id: p.propId,
          perspective_id: p.perspectiveId,
          subject_entity_id: p.subjectEntityId,
          predicate: p.predicate,
          object_entity_id: p.objectEntityId,
          object_literal: p.objectLiteral,
          claim_key: p.claimKey,
          claim_text: p.claimText,
          polarity: p.polarity,
          confidence: p.confidence,
          uncertainty: p.uncertainty,
          evidence_seq: p.evidenceSeq,
          evidence_sha256: p.evidenceSha256,
          valid_from_seq: p.validFromSeq,
          valid_to_seq: p.validToSeq,
          ontology_version: p.ontologyVersion,
          interpretation_version: p.interpretationVersion,
          status: p.status,
          superseded_by: p.supersededBy,
          supersedes: p.supersedes,
          depends_on_props: p.dependsOnProps,
          derived_from_annotations: p.derivedFromAnnotations,
          created_at: p.createdAt,
        };
        statements.push(`CREATE $${pRecKey} CONTENT $propData_${idx};`);
        statements.push(
          `RELATE $${pRecKey}->evidenced_by->$evRec SET workspace_id = $ws, evidence_seq = $seq;`
        );
        p.dependsOnProps.forEach((depId, dIdx) => {
          const dKey = `depTarget_${idx}_${dIdx}`;
          bindings[dKey] = recId('proposition', workspaceId, depId);
          statements.push(
            `RELATE $${pRecKey}->depends_on_rel->$${dKey} SET workspace_id = $ws, seq = $seq;`
          );
        });
      });

      // 5. Apply updates to prior superseded/contested propositions & edges
      propUpdates.forEach((u, idx) => {
        const uRecKey = `updProp_${idx}`;
        bindings[uRecKey] = recId('proposition', workspaceId, u.propId);
        bindings[`updStatus_${idx}`] = u.status;
        bindings[`updValidTo_${idx}`] = u.validToSeq;
        bindings[`updSupBy_${idx}`] = u.supersededBy;
        bindings[`updUnc_${idx}`] = u.uncertainty;
        statements.push(`
          UPDATE $${uRecKey} SET
            status = $updStatus_${idx},
            valid_to_seq = $updValidTo_${idx},
            superseded_by = $updSupBy_${idx},
            uncertainty = $updUnc_${idx};
        `);
        if (u.status === 'superseded' || u.status === 'contested') {
          bindings[`updEdgePropId_${idx}`] = u.propId;
          statements.push(`
            UPDATE relates_to SET
              status = $updStatus_${idx},
              valid_to_seq = $updValidTo_${idx}
            WHERE workspace_id = $ws AND prop_id = $updEdgePropId_${idx};
          `);
        }
      });

      // 6. Explicit supersedes_rel & contradicts_rel graph edges
      supersedesLinks.forEach((s, idx) => {
        bindings[`supFrom_${idx}`] = recId('proposition', workspaceId, s.fromPropId);
        bindings[`supTo_${idx}`] = recId('proposition', workspaceId, s.toPropId);
        statements.push(
          `RELATE $supFrom_${idx}->supersedes_rel->$supTo_${idx} SET workspace_id = $ws, seq = $seq;`
        );
      });

      contradictsLinks.forEach((c, idx) => {
        bindings[`conFrom_${idx}`] = recId('proposition', workspaceId, c.fromPropId);
        bindings[`conTo_${idx}`] = recId('proposition', workspaceId, c.toPropId);
        bindings[`conCid_${idx}`] = c.conflictId;
        statements.push(
          `RELATE $conFrom_${idx}->contradicts_rel->$conTo_${idx} SET workspace_id = $ws, seq = $seq, conflict_id = $conCid_${idx};`
        );
      });

      // 7. Write typed relates_to edges for propositions actually written (skip suppressed reinforcements)
      const writtenPropIds = new Set(newPropsToWrite.map((p) => p.propId));
      const edgesToWrite = proposal.relations.filter((r) => writtenPropIds.has(r.propId));
      const newPropById = new Map(newPropsToWrite.map((p) => [p.propId, p]));

      edgesToWrite.forEach((edge, idx) => {
        const linkedProp = newPropById.get(edge.propId)!;
        bindings[`relFrom_${idx}`] = recId('semantic_entity', workspaceId, edge.sourceEntityId);
        bindings[`relTo_${idx}`] = recId('semantic_entity', workspaceId, edge.targetEntityId);
        bindings[`relMeta_${idx}`] = {
          workspace_id: workspaceId,
          edge_id: edge.edgeId,
          perspective_id: perspectiveId,
          source_entity_id: edge.sourceEntityId,
          target_entity_id: edge.targetEntityId,
          predicate: edge.predicate,
          prop_id: edge.propId,
          evidence_seq: seq,
          valid_from_seq: seq,
          valid_to_seq: undefined,
          weight: 1,
          confidence: edge.confidence,
          uncertainty: linkedProp.uncertainty,
          status: linkedProp.status === 'contested' ? 'contested' : 'active',
          ontology_version: ontology.version,
        };
        statements.push(
          `RELATE $relFrom_${idx}->relates_to->$relTo_${idx} CONTENT $relMeta_${idx};`
        );
      });

      // 8. Record ConflictCase rows & DecisionRecord
      conflictsCreated.forEach((c, idx) => {
        bindings[`confRec_${idx}`] = recId('conflict_case', workspaceId, c.conflictId);
        bindings[`confData_${idx}`] = {
          conflict_id: c.conflictId,
          workspace_id: c.workspaceId,
          perspective_id: c.perspectiveId,
          claim_key: c.claimKey,
          prop_a_id: c.propAId,
          prop_b_id: c.propBId,
          reason: c.reason,
          detected_at_seq: c.detectedAtSeq,
          status: c.status,
          resolution_note: undefined,
          resolved_at_seq: undefined,
        };
        statements.push(`CREATE $confRec_${idx} CONTENT $confData_${idx};`);
      });

      bindings.decRec = recId('decision_record', workspaceId, proposal.proposalId);
      bindings.decData = {
        proposal_id: decisionRecord.proposalId,
        workspace_id: decisionRecord.workspaceId,
        perspective_id: decisionRecord.perspectiveId,
        evidence_seq: decisionRecord.evidenceSeq,
        ontology_version: decisionRecord.ontologyVersion,
        state_version: decisionRecord.stateVersion,
        decision: decisionRecord.decision,
        decision_reason: decisionRecord.decisionReason,
        validator_report: decisionRecord.validatorReport,
        decided_at_seq: decisionRecord.decidedAtSeq,
        created_at: decisionRecord.createdAt,
      };
      statements.push(`UPSERT $decRec CONTENT $decData;`);

      // 9. Advance virtual clock inside the same atomic transaction
      bindings.metaRec = recId('atlas_ledger_meta', workspaceId, 'meta');
      statements.push(`
        UPDATE $metaRec SET
          virtual_clock_seq = $seq,
          last_committed_message_seq = $seq,
          tx_journal_status = 'committed',
          active_tx_id = NONE,
          updated_at = $now;
      `);

      statements.push('COMMIT TRANSACTION;');
      await this.db.query(statements.join('\n'), bindings).collect();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.db
        .query(
          `UPDATE $txId SET phase = 'rolled_back', error_note = $err, completed_at = $now;`,
          { txId: txRec, err: msg, now: new Date().toISOString() }
        )
        .collect();
      throw err;
    }

    if (injectFailureAt === 'after_tx_before_journal_commit') {
      throw new Error('Simulated crash after ACID commit before tx_journal completion.');
    }

    // Complete TX journal entry
    await this.db
      .query(
        `UPDATE $txId SET phase = 'committed', completed_at = $now;`,
        { txId: txRec, now: new Date().toISOString() }
      )
      .collect();

    // 10. Incrementally compile temporal Relationship Wiki snapshots ONLY for entities touched at seq
    const touchedIds = Array.from(
      new Set([
        ...proposal.entities.map((e) => e.entityId),
        ...newPropsToWrite.flatMap((p) =>
          [p.subjectEntityId, p.objectEntityId].filter((x): x is string => Boolean(x))
        ),
        ...supersededProps.flatMap((s) => s.flaggedDependents),
      ])
    ).filter((id) => proposal.entities.some((e) => e.entityId === id) || existingById.has(id));

    const updatedWikiPages = await this.compileWikiSnapshotsForEntities({
      workspaceId,
      perspectiveId,
      entityIds: touchedIds,
      asOfSeq: seq,
    });

    return {
      accepted: true,
      seq,
      perspectiveId,
      evidence,
      proposal,
      decision: decisionRecord,
      validatorReport,
      conflictsCreated,
      supersededProps,
      updatedWikiPages,
    };
  }

  private async compileWikiSnapshotsForEntities(params: {
    workspaceId: string;
    perspectiveId: string;
    entityIds: string[];
    asOfSeq: number;
  }): Promise<RelationshipWikiPage[]> {
    const { workspaceId, perspectiveId, entityIds, asOfSeq } = params;
    if (entityIds.length === 0) return [];

    const entitiesRaw = await this.db
      .query(
        'SELECT * FROM semantic_entity WHERE workspace_id = $ws AND perspective_id = $pid AND first_seen_seq <= $seq',
        { ws: workspaceId, pid: perspectiveId, seq: asOfSeq }
      )
      .collect();
    const entities = unwrapQueryResult<Record<string, unknown>>(entitiesRaw).map(mapEntity);
    const entityById = new Map(entities.map((e) => [e.entityId, e]));

    const propsRaw = await this.db
      .query(
        'SELECT * FROM proposition WHERE workspace_id = $ws AND perspective_id = $pid AND valid_from_seq <= $seq ORDER BY evidence_seq ASC',
        { ws: workspaceId, pid: perspectiveId, seq: asOfSeq }
      )
      .collect();
    const props = unwrapQueryResult<Record<string, unknown>>(propsRaw)
      .map(mapProposition)
      .map((p) => projectPropositionAsOf(p, asOfSeq));

    const conflictsRaw = await this.db
      .query(
        'SELECT * FROM conflict_case WHERE workspace_id = $ws AND perspective_id = $pid AND detected_at_seq <= $seq',
        { ws: workspaceId, pid: perspectiveId, seq: asOfSeq }
      )
      .collect();
    const conflicts = unwrapQueryResult<Record<string, unknown>>(conflictsRaw).map(mapConflict);

    const compiledPages: RelationshipWikiPage[] = [];
    for (const eid of entityIds) {
      const entity = entityById.get(eid);
      if (!entity) continue;

      const relProps = props.filter(
        (p) => p.subjectEntityId === eid || p.objectEntityId === eid
      );
      const activeFacts: WikiFactSummary[] = relProps
        .filter((p) => p.status === 'active' || p.status === 'contested')
        .map((p) => ({
          propId: p.propId,
          claimText: p.claimText,
          predicate: p.predicate,
          polarity: p.polarity,
          confidence: p.confidence,
          uncertainty: p.uncertainty,
          status: p.status,
          evidenceSeq: p.evidenceSeq,
          interpretationVersion: p.interpretationVersion,
          perspectiveId: p.perspectiveId,
        }));

      const historicalRevisions: WikiFactSummary[] = relProps
        .filter((p) => p.status === 'superseded' || p.status === 'retracted')
        .map((p) => ({
          propId: p.propId,
          claimText: p.claimText,
          predicate: p.predicate,
          polarity: p.polarity,
          confidence: p.confidence,
          uncertainty: p.uncertainty,
          status: p.status,
          evidenceSeq: p.evidenceSeq,
          interpretationVersion: p.interpretationVersion,
          perspectiveId: p.perspectiveId,
        }));

      const relPropIds = new Set(relProps.map((p) => p.propId));
      const openConflicts = conflicts.filter(
        (c) =>
          (relPropIds.has(c.propAId) || relPropIds.has(c.propBId)) &&
          (c.status === 'open' || (c.resolvedAtSeq !== undefined && c.resolvedAtSeq > asOfSeq))
      );

      const uncertaintyNotes = activeFacts
        .filter((f) => f.uncertainty >= 0.35 || f.status === 'contested')
        .map(
          (f) =>
            `[${f.status}] "${f.claimText}" carries ${(f.uncertainty * 100).toFixed(0)}% uncertainty (seq #${f.evidenceSeq}).`
        );

      const evidenceCitations = Array.from(new Set(relProps.map((p) => p.evidenceSeq))).sort(
        (a, b) => a - b
      );

      const summaryLines: string[] = [
        `# ${entity.canonicalName} (${entity.entityType})`,
        `Perspective: ${perspectiveId} · Compiled at clock #${asOfSeq}`,
      ];
      if (activeFacts.length > 0) {
        summaryLines.push('## Active Claims');
        for (const f of activeFacts) {
          summaryLines.push(
            `- ${f.claimText} [${f.polarity}, v${f.interpretationVersion}, conf ${(f.confidence * 100).toFixed(0)}%, cite #${f.evidenceSeq}]`
          );
        }
      }
      if (historicalRevisions.length > 0) {
        summaryLines.push('## Superseded History');
        for (const h of historicalRevisions) {
          summaryLines.push(`- [superseded v${h.interpretationVersion}] ${h.claimText} (cite #${h.evidenceSeq})`);
        }
      }
      if (openConflicts.length > 0) {
        summaryLines.push(`## Open Conflicts (${openConflicts.length})`);
        for (const c of openConflicts) {
          summaryLines.push(`- ${c.conflictId}: ${c.reason} (${c.propAId} vs ${c.propBId})`);
        }
      }

      const pageKey = `wiki_${slugKey(perspectiveId)}_${eid}_s${asOfSeq}`;
      const page: RelationshipWikiPage = {
        workspaceId,
        pageKey,
        entityId: eid,
        entityLabel: entity.canonicalName,
        entityType: entity.entityType,
        perspectiveId,
        compiledAtSeq: asOfSeq,
        summaryMarkdown: summaryLines.join('\n'),
        activeFacts,
        historicalRevisions,
        openConflicts,
        uncertaintyNotes,
        evidenceCitations,
      };

      await this.db
        .query(
          `UPSERT $id SET
             workspace_id = $ws,
             page_key = $pageKey,
             entity_id = $entityId,
             entity_label = $entityLabel,
             entity_type = $entityType,
             perspective_id = $persp,
             compiled_at_seq = $seq,
             summary_markdown = $summary,
             active_facts = $activeFacts,
             historical_revisions = $histRevs,
             open_conflicts = $openConf,
             uncertainty_notes = $uncNotes,
             evidence_citations = $cites`,
          {
            id: recId('wiki_page', workspaceId, pageKey),
            ws: workspaceId,
            pageKey,
            entityId: page.entityId,
            entityLabel: page.entityLabel,
            entityType: page.entityType,
            persp: page.perspectiveId,
            seq: page.compiledAtSeq,
            summary: page.summaryMarkdown,
            activeFacts: page.activeFacts,
            histRevs: page.historicalRevisions,
            openConf: page.openConflicts,
            uncNotes: page.uncertaintyNotes,
            cites: page.evidenceCitations,
          }
        )
        .collect();

      compiledPages.push(page);
    }

    return compiledPages;
  }

  /** Strict temporal + perspective snapshot with ZERO future leakage */
  async getStateAsOf(
    workspaceId: string,
    asOfSeq?: number,
    perspectiveId = 'global'
  ): Promise<AtlasSnapshot> {
    const meta = await this.ensureWorkspaceInitialized(workspaceId);
    const cutoff =
      asOfSeq === undefined
        ? meta.virtualClockSeq
        : Math.max(0, Math.min(asOfSeq, meta.virtualClockSeq));
    const allPerspectives = perspectiveId === '__all__';

    const perspFilter = allPerspectives ? '' : ' AND perspective_id = $pid';

    const [
      perspsRaw,
      evRaw,
      annRaw,
      entRaw,
      propRaw,
      edgeRaw,
      confRaw,
      decRaw,
      wikiRaw,
    ] = await Promise.all([
      this.db
        .query('SELECT * FROM perspective WHERE workspace_id = $ws ORDER BY created_at ASC', {
          ws: workspaceId,
        })
        .collect(),
      this.db
        .query(
          `SELECT * FROM evidence_entry WHERE workspace_id = $ws AND seq <= $cutoff${perspFilter} ORDER BY seq ASC`,
          { ws: workspaceId, cutoff, pid: perspectiveId }
        )
        .collect(),
      this.db
        .query(
          `SELECT * FROM annotation WHERE workspace_id = $ws AND evidence_seq <= $cutoff${perspFilter} ORDER BY evidence_seq ASC, start_offset ASC`,
          { ws: workspaceId, cutoff, pid: perspectiveId }
        )
        .collect(),
      this.db
        .query(
          `SELECT * FROM semantic_entity WHERE workspace_id = $ws AND first_seen_seq <= $cutoff${perspFilter} ORDER BY first_seen_seq ASC`,
          { ws: workspaceId, cutoff, pid: perspectiveId }
        )
        .collect(),
      this.db
        .query(
          `SELECT * FROM proposition WHERE workspace_id = $ws AND valid_from_seq <= $cutoff${perspFilter} ORDER BY evidence_seq ASC`,
          { ws: workspaceId, cutoff, pid: perspectiveId }
        )
        .collect(),
      this.db
        .query(
          `SELECT * FROM relates_to WHERE workspace_id = $ws AND valid_from_seq <= $cutoff${perspFilter} ORDER BY evidence_seq ASC`,
          { ws: workspaceId, cutoff, pid: perspectiveId }
        )
        .collect(),
      this.db
        .query(
          `SELECT * FROM conflict_case WHERE workspace_id = $ws AND detected_at_seq <= $cutoff${perspFilter} ORDER BY detected_at_seq ASC`,
          { ws: workspaceId, cutoff, pid: perspectiveId }
        )
        .collect(),
      this.db
        .query(
          `SELECT * FROM decision_record WHERE workspace_id = $ws AND evidence_seq <= $cutoff${perspFilter} ORDER BY evidence_seq ASC`,
          { ws: workspaceId, cutoff, pid: perspectiveId }
        )
        .collect(),
      this.db
        .query(
          `SELECT * FROM wiki_page WHERE workspace_id = $ws AND compiled_at_seq <= $cutoff${perspFilter} ORDER BY compiled_at_seq DESC`,
          { ws: workspaceId, cutoff, pid: perspectiveId }
        )
        .collect(),
    ]);

    const annotations = unwrapQueryResult<Record<string, unknown>>(annRaw).map(mapAnnotation);
    const mentionCountByEnt = new Map<string, number>();
    const lastSeqByEnt = new Map<string, number>();
    for (const ann of annotations) {
      // Reconstruct accurate historical lastSeenSeq <= cutoff
      const matchHint = ann.canonicalHint.toLowerCase();
      for (const eRow of unwrapQueryResult<Record<string, unknown>>(entRaw)) {
        const name = String(eRow.canonical_name).toLowerCase();
        const aliases = Array.isArray(eRow.aliases) ? eRow.aliases.map((a) => String(a).toLowerCase()) : [];
        if (name === matchHint || aliases.includes(matchHint)) {
          const eid = String(eRow.entity_id);
          mentionCountByEnt.set(eid, (mentionCountByEnt.get(eid) ?? 0) + 1);
          lastSeqByEnt.set(eid, Math.max(lastSeqByEnt.get(eid) ?? 0, ann.evidenceSeq));
        }
      }
    }

    const entities = unwrapQueryResult<Record<string, unknown>>(entRaw)
      .map(mapEntity)
      .map((ent) => {
        if (cutoff < meta.virtualClockSeq) {
          return {
            ...ent,
            lastSeenSeq: Math.min(ent.lastSeenSeq, cutoff),
            mentionCount: Math.max(1, mentionCountByEnt.get(ent.entityId) ?? 1),
          };
        }
        return ent;
      });

    const propositions = unwrapQueryResult<Record<string, unknown>>(propRaw)
      .map(mapProposition)
      .map((p) => projectPropositionAsOf(p, cutoff));

    const edges = unwrapQueryResult<Record<string, unknown>>(edgeRaw)
      .map(mapEdge)
      .map((e) => projectEdgeAsOf(e, cutoff));

    const conflicts = unwrapQueryResult<Record<string, unknown>>(confRaw)
      .map(mapConflict)
      .map((c) => {
        if (c.resolvedAtSeq !== undefined && c.resolvedAtSeq > cutoff) {
          return { ...c, status: 'open' as const, resolvedAtSeq: undefined, resolutionNote: undefined };
        }
        return c;
      });

    // Latest compiled wiki page per (perspectiveId, entityId) with compiled_at_seq <= cutoff
    const allWiki = unwrapQueryResult<Record<string, unknown>>(wikiRaw).map(mapWiki);
    const latestWikiByKey = new Map<string, RelationshipWikiPage>();
    for (const wp of allWiki) {
      const k = `${wp.perspectiveId}::${wp.entityId}`;
      if (!latestWikiByKey.has(k)) {
        latestWikiByKey.set(k, wp);
      }
    }

    return {
      workspaceId,
      perspectiveId,
      asOfSeq: cutoff,
      virtualClockSeq: meta.virtualClockSeq,
      schemaVersion: meta.schemaVersion,
      ontologyVersion: meta.ontologyVersion,
      perspectives: unwrapQueryResult<Record<string, unknown>>(perspsRaw).map(mapPerspective),
      evidence: unwrapQueryResult<Record<string, unknown>>(evRaw).map(mapEvidence),
      annotations,
      entities,
      propositions,
      edges,
      conflicts,
      decisions: unwrapQueryResult<Record<string, unknown>>(decRaw).map(mapDecision),
      wikiPages: Array.from(latestWikiByKey.values()),
    };
  }

  /** Resolving open contradictions explicitly updates proposition versions, uncertainty, edges, and wiki */
  async resolveConflict(params: {
    workspaceId: string;
    conflictId: string;
    resolution: 'supersede_a' | 'supersede_b' | 'coexist_perspectives' | 'dismiss';
    note?: string;
  }): Promise<ConflictCase> {
    const { workspaceId, conflictId, resolution, note } = params;
    const meta = await this.ensureWorkspaceInitialized(workspaceId);
    const confRec = recId('conflict_case', workspaceId, conflictId);
    const confRaw = await this.db.query('SELECT * FROM $id', { id: confRec }).collect();
    const confRows = unwrapQueryResult<Record<string, unknown>>(confRaw);
    if (confRows.length === 0) {
      throw new Error(`Conflict "${conflictId}" not found.`);
    }
    const conflict = mapConflict(confRows[0]);
    const atSeq = meta.virtualClockSeq;

    const statusMap: Record<typeof resolution, ConflictCase['status']> = {
      supersede_a: 'resolved_supersede_a',
      supersede_b: 'resolved_supersede_b',
      coexist_perspectives: 'resolved_coexist_perspectives',
      dismiss: 'dismissed',
    };
    const nextStatus = statusMap[resolution];

    const propARec = recId('proposition', workspaceId, conflict.propAId);
    const propBRec = recId('proposition', workspaceId, conflict.propBId);

    if (resolution === 'supersede_a') {
      await this.db
        .query(
          `BEGIN TRANSACTION;
           UPDATE $propA SET status = 'superseded', valid_to_seq = $seq, superseded_by = $propBId;
           UPDATE $propB SET status = 'active', supersedes = $propAId, uncertainty = 0.10, confidence = 0.90;
           RELATE $propB->supersedes_rel->$propA SET workspace_id = $ws, seq = $seq;
           UPDATE relates_to SET status = 'superseded', valid_to_seq = $seq WHERE workspace_id = $ws AND prop_id = $propAId;
           UPDATE relates_to SET status = 'active', uncertainty = 0.10 WHERE workspace_id = $ws AND prop_id = $propBId;
           UPDATE $confRec SET status = $nextStatus, resolution_note = $note, resolved_at_seq = $seq;
           COMMIT TRANSACTION;`,
          {
            ws: workspaceId,
            seq: atSeq,
            propA: propARec,
            propB: propBRec,
            propAId: conflict.propAId,
            propBId: conflict.propBId,
            confRec,
            nextStatus,
            note: note ?? 'Resolved via supersede_a',
          }
        )
        .collect();
    } else if (resolution === 'supersede_b') {
      await this.db
        .query(
          `BEGIN TRANSACTION;
           UPDATE $propB SET status = 'superseded', valid_to_seq = $seq, superseded_by = $propAId;
           UPDATE $propA SET status = 'active', supersedes = $propBId, uncertainty = 0.10, confidence = 0.90;
           RELATE $propA->supersedes_rel->$propB SET workspace_id = $ws, seq = $seq;
           UPDATE relates_to SET status = 'superseded', valid_to_seq = $seq WHERE workspace_id = $ws AND prop_id = $propBId;
           UPDATE relates_to SET status = 'active', uncertainty = 0.10 WHERE workspace_id = $ws AND prop_id = $propAId;
           UPDATE $confRec SET status = $nextStatus, resolution_note = $note, resolved_at_seq = $seq;
           COMMIT TRANSACTION;`,
          {
            ws: workspaceId,
            seq: atSeq,
            propA: propARec,
            propB: propBRec,
            propAId: conflict.propAId,
            propBId: conflict.propBId,
            confRec,
            nextStatus,
            note: note ?? 'Resolved via supersede_b',
          }
        )
        .collect();
    } else {
      await this.db
        .query(
          `BEGIN TRANSACTION;
           UPDATE $propA SET status = 'active', uncertainty = 0.35;
           UPDATE $propB SET status = 'active', uncertainty = 0.35;
           UPDATE relates_to SET status = 'active', uncertainty = 0.35 WHERE workspace_id = $ws AND (prop_id = $propAId OR prop_id = $propBId);
           UPDATE $confRec SET status = $nextStatus, resolution_note = $note, resolved_at_seq = $seq;
           COMMIT TRANSACTION;`,
          {
            ws: workspaceId,
            seq: atSeq,
            propA: propARec,
            propB: propBRec,
            propAId: conflict.propAId,
            propBId: conflict.propBId,
            confRec,
            nextStatus,
            note: note ?? `Resolved via ${resolution}`,
          }
        )
        .collect();
    }

    // Recompile wiki pages for affected entities at current clock
    const affectedPropsRaw = await this.db
      .query(
        'SELECT * FROM proposition WHERE workspace_id = $ws AND (prop_id = $pa OR prop_id = $pb)',
        { ws: workspaceId, pa: conflict.propAId, pb: conflict.propBId }
      )
      .collect();
    const affectedProps = unwrapQueryResult<Record<string, unknown>>(affectedPropsRaw).map(mapProposition);
    const eids = Array.from(
      new Set(
        affectedProps.flatMap((p) =>
          [p.subjectEntityId, p.objectEntityId].filter((x): x is string => Boolean(x))
        )
      )
    );
    await this.compileWikiSnapshotsForEntities({
      workspaceId,
      perspectiveId: conflict.perspectiveId,
      entityIds: eids,
      asOfSeq: atSeq,
    });

    const updatedRaw = await this.db.query('SELECT * FROM $id', { id: confRec }).collect();
    return mapConflict(unwrapQueryResult<Record<string, unknown>>(updatedRaw)[0]);
  }

  /** Incremental AI-queryable Context Compiler strictly gated by asOfSeq & perspectiveId */
  async compileAgentContext(params: {
    workspaceId: string;
    query: string;
    perspectiveId?: string;
    asOfSeq?: number;
  }): Promise<CompiledAgentContext> {
    const { workspaceId, query, perspectiveId = 'global', asOfSeq } = params;
    const snap = await this.getStateAsOf(workspaceId, asOfSeq, perspectiveId);
    const terms = query
      .toLowerCase()
      .split(/[^a-z0-9-]+/)
      .filter((t) => t.length >= 2);

    const scoreMatch = (text: string): number => {
      if (terms.length === 0) return 1;
      const low = text.toLowerCase();
      let hits = 0;
      for (const t of terms) {
        if (low.includes(t)) hits++;
      }
      return hits;
    };

    let matchedEntities = snap.entities
      .map((e) => ({
        entity: e,
        score: scoreMatch(`${e.canonicalName} ${e.entityType} ${e.aliases.join(' ')}`),
      }))
      .filter((x) => x.score > 0 || terms.length === 0)
      .sort((a, b) => b.score - a.score || b.entity.mentionCount - a.entity.mentionCount)
      .map((x) => x.entity)
      .slice(0, 15);

    if (matchedEntities.length === 0 && snap.entities.length > 0) {
      matchedEntities = [...snap.entities]
        .sort((a, b) => b.mentionCount - a.mentionCount)
        .slice(0, 8);
    }

    const matchedEntityIds = new Set(matchedEntities.map((e) => e.entityId));

    const relevantProps = snap.propositions.filter(
      (p) =>
        matchedEntityIds.has(p.subjectEntityId) ||
        (p.objectEntityId && matchedEntityIds.has(p.objectEntityId)) ||
        scoreMatch(p.claimText) > 0
    );

    const activePropositions = relevantProps.filter(
      (p) => p.status === 'active' || p.status === 'contested'
    );
    const historicalRevisions = relevantProps.filter(
      (p) => p.status === 'superseded' || p.status === 'retracted'
    );

    const graphEdges = snap.edges.filter(
      (e) =>
        (matchedEntityIds.has(e.sourceEntityId) || matchedEntityIds.has(e.targetEntityId)) &&
        e.status !== 'superseded'
    );

    const wikiPages = snap.wikiPages.filter((w) => matchedEntityIds.has(w.entityId));
    const citedSeqs = new Set<number>([
      ...activePropositions.map((p) => p.evidenceSeq),
      ...historicalRevisions.map((p) => p.evidenceSeq),
    ]);
    const evidenceCitations = snap.evidence.filter((ev) => citedSeqs.has(ev.seq));
    const openConflicts = snap.conflicts.filter((c) => c.status === 'open');

    const lines: string[] = [
      `# ATLAS Compiled Context Brief`,
      `Workspace: ${workspaceId} | Perspective: ${perspectiveId} | Virtual Clock Cutoff: #${snap.asOfSeq} | Ontology: ${snap.ontologyVersion}`,
      '',
      `## Matched Entities (${matchedEntities.length})`,
      ...matchedEntities.map(
        (e) =>
          `- **${e.canonicalName}** (${e.entityType}, perspective=${e.perspectiveId}, confidence=${(e.confidence * 100).toFixed(0)}%, first=#${e.firstSeenSeq}, last=#${e.lastSeenSeq})`
      ),
      '',
      `## Active Grounded Claims (${activePropositions.length})`,
      ...activePropositions.map(
        (p) =>
          `- [${p.status}/${p.polarity}, v${p.interpretationVersion}, uncertainty=${(p.uncertainty * 100).toFixed(0)}%] (${p.perspectiveId}) ${p.claimText} (cite #${p.evidenceSeq})`
      ),
    ];

    if (historicalRevisions.length > 0) {
      lines.push('', `## Superseded Historical Claims (${historicalRevisions.length})`);
      for (const h of historicalRevisions) {
        lines.push(
          `- [superseded@v${h.interpretationVersion}] ${h.claimText} (valid #${h.validFromSeq}..#${h.validToSeq ?? snap.asOfSeq}, cite #${h.evidenceSeq})`
        );
      }
    }

    if (openConflicts.length > 0) {
      lines.push('', `## Open Contradictions (${openConflicts.length})`);
      for (const c of openConflicts) {
        lines.push(`- ${c.conflictId}: ${c.reason} (${c.propAId} vs ${c.propBId})`);
      }
    }

    return {
      workspaceId,
      perspectiveId,
      asOfSeq: snap.asOfSeq,
      virtualClockSeq: snap.virtualClockSeq,
      ontologyVersion: snap.ontologyVersion,
      query,
      matchedEntities,
      activePropositions,
      historicalRevisions,
      openConflicts,
      graphEdges,
      wikiPages,
      evidenceCitations,
      contextBriefMarkdown: lines.join('\n'),
    };
  }

  /** Native SurrealDB Graph Traversal strictly bound by asOfSeq and perspectiveId */
  async traverseEntityNeighbors(params: {
    workspaceId: string;
    entityId: string;
    perspectiveId?: string;
    asOfSeq?: number;
  }): Promise<{
    entity: SemanticEntity | null;
    outgoing: Array<{ edge: TypedRelationEdge; target: SemanticEntity }>;
    incoming: Array<{ edge: TypedRelationEdge; source: SemanticEntity }>;
  }> {
    const { workspaceId, entityId, perspectiveId = 'global', asOfSeq } = params;
    const meta = await this.ensureWorkspaceInitialized(workspaceId);
    const cutoff = asOfSeq === undefined ? meta.virtualClockSeq : Math.min(asOfSeq, meta.virtualClockSeq);

    const entRec = recId('semantic_entity', workspaceId, entityId);
    const raw = await this.db
      .query(
        `SELECT * FROM $entRec WHERE workspace_id = $ws AND perspective_id = $pid AND first_seen_seq <= $cutoff;
         SELECT * FROM relates_to WHERE workspace_id = $ws AND perspective_id = $pid AND source_entity_id = $eid AND valid_from_seq <= $cutoff;
         SELECT * FROM relates_to WHERE workspace_id = $ws AND perspective_id = $pid AND target_entity_id = $eid AND valid_from_seq <= $cutoff;
         SELECT * FROM semantic_entity WHERE workspace_id = $ws AND perspective_id = $pid AND first_seen_seq <= $cutoff;`,
        {
          entRec,
          ws: workspaceId,
          pid: perspectiveId,
          eid: entityId,
          cutoff,
        }
      )
      .collect();

    const sets = Array.isArray(raw) ? raw : [];
    const entRows = Array.isArray(sets[0]) ? (sets[0] as Record<string, unknown>[]) : [];
    if (entRows.length === 0) {
      return { entity: null, outgoing: [], incoming: [] };
    }

    const entity = mapEntity(entRows[0]);
    const outRows = (Array.isArray(sets[1]) ? (sets[1] as Record<string, unknown>[]) : [])
      .map(mapEdge)
      .map((e) => projectEdgeAsOf(e, cutoff))
      .filter((e) => e.status !== 'superseded');
    const inRows = (Array.isArray(sets[2]) ? (sets[2] as Record<string, unknown>[]) : [])
      .map(mapEdge)
      .map((e) => projectEdgeAsOf(e, cutoff))
      .filter((e) => e.status !== 'superseded');

    const allEnts = (Array.isArray(sets[3]) ? (sets[3] as Record<string, unknown>[]) : []).map(
      mapEntity
    );
    const entById = new Map(allEnts.map((e) => [e.entityId, e]));

    return {
      entity,
      outgoing: outRows
        .map((edge) => ({ edge, target: entById.get(edge.targetEntityId)! }))
        .filter((x) => Boolean(x.target)),
      incoming: inRows
        .map((edge) => ({ edge, source: entById.get(edge.sourceEntityId)! }))
        .filter((x) => Boolean(x.source)),
    };
  }

  /** Deterministic replay into an isolated replay workspace up to targetSeq (never touches > targetSeq) */
  async replayUpToClock(
    sourceWorkspaceId: string,
    targetSeq: number,
    replayWorkspaceId = `${sourceWorkspaceId}__replay_s${targetSeq}`
  ): Promise<AtlasSnapshot> {
    const meta = await this.ensureWorkspaceInitialized(sourceWorkspaceId);
    const cutoff = Math.max(0, Math.min(targetSeq, meta.virtualClockSeq));
    const evRaw = await this.db
      .query(
        'SELECT * FROM evidence_entry WHERE workspace_id = $ws AND seq <= $cutoff ORDER BY seq ASC',
        { ws: sourceWorkspaceId, cutoff }
      )
      .collect();
    const events = unwrapQueryResult<Record<string, unknown>>(evRaw).map(mapEvidence);

    await this.wipeWorkspaceForReplay(replayWorkspaceId);
    await this.ensureWorkspaceInitialized(replayWorkspaceId);

    const ontos = await this.listOntologyVersions(sourceWorkspaceId);
    for (const o of ontos) {
      if (o.version !== DEFAULT_ONTOLOGY_V1.version) {
        await this.registerOntologyVersion(replayWorkspaceId, o, false);
      }
    }

    for (const ev of events) {
      await this.ingestEvidence({
        workspaceId: replayWorkspaceId,
        messageId: ev.messageId,
        sender: ev.sender,
        role: ev.role,
        timestampLabel: ev.timestampLabel,
        rawText: ev.rawText,
        threadId: ev.threadId,
        perspectiveId: ev.perspectiveId,
      });
    }

    return this.getStateAsOf(replayWorkspaceId, cutoff, '__all__');
  }

  private async wipeWorkspaceForReplay(workspaceId: string): Promise<void> {
    // Only non-ledger replay scratchspaces are wiped; note evidence_entry has immutable_guard,
    // so replay workspaces should use unique replay IDs in real production use.
    const checkRaw = await this.db
      .query('SELECT count() FROM evidence_entry WHERE workspace_id = $ws GROUP ALL', {
        ws: workspaceId,
      })
      .collect();
    const rows = unwrapQueryResult<Record<string, unknown>>(checkRaw);
    if (rows.length > 0 && Number(rows[0].count ?? 0) > 0) {
      throw new Error(`Workspace "${workspaceId}" already holds immutable evidence; choose a fresh replay workspace ID.`);
    }
  }

  /** Failure recovery reconciles incomplete tx_journal entries & clock consistency */
  async recoverFromFailure(workspaceId: string): Promise<RecoveryReport> {
    await this.ensureWorkspaceInitialized(workspaceId);
    const txRaw = await this.db
      .query(
        'SELECT * FROM tx_journal WHERE workspace_id = $ws AND phase = "started" ORDER BY seq ASC',
        { ws: workspaceId }
      )
      .collect();
    const pendingTxs = unwrapQueryResult<Record<string, unknown>>(txRaw);

    const evMaxRaw = await this.db
      .query(
        'SELECT math::max(seq) AS max_seq FROM evidence_entry WHERE workspace_id = $ws GROUP ALL',
        { ws: workspaceId }
      )
      .collect();
    const evMaxRows = unwrapQueryResult<Record<string, unknown>>(evMaxRaw);
    const maxEvidenceSeq =
      evMaxRows.length > 0 && typeof evMaxRows[0].max_seq === 'number'
        ? evMaxRows[0].max_seq
        : 0;

    const rolledBackTxIds: string[] = [];
    const reconciledTxIds: string[] = [];
    const now = new Date().toISOString();

    for (const tx of pendingTxs) {
      const txId = String(tx.tx_id);
      const txSeq = Number(tx.seq);
      const txRec = recId('tx_journal', workspaceId, txId);
      if (txSeq <= maxEvidenceSeq) {
        // The SurrealDB transaction actually committed before journal completion!
        await this.db
          .query(
            'UPDATE $txRec SET phase = "committed", completed_at = $now',
            { txRec, now }
          )
          .collect();
        reconciledTxIds.push(txId);
      } else {
        // Interrupted before SurrealDB commit -> ACID rolled back, mark journal entry cleanly
        await this.db
          .query(
            'UPDATE $txRec SET phase = "rolled_back", error_note = $note, completed_at = $now',
            {
              txRec,
              note: 'Recovered uncommitted transaction; zero partial state persisted.',
              now,
            }
          )
          .collect();
        rolledBackTxIds.push(txId);
      }
    }

    const metaRec = recId('atlas_ledger_meta', workspaceId, 'meta');
    await this.db
      .query(
        `UPDATE $metaRec SET
           virtual_clock_seq = $seq,
           last_committed_message_seq = $seq,
           tx_journal_status = 'idle',
           active_tx_id = NONE,
           updated_at = $now`,
        { metaRec, seq: maxEvidenceSeq, now }
      )
      .collect();

    return {
      workspaceId,
      rolledBackTxIds,
      reconciledTxIds,
      virtualClockSeq: maxEvidenceSeq,
      maxCommittedEvidenceSeq: maxEvidenceSeq,
      consistent: true,
    };
  }
}
