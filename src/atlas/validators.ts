import { getEntityTypeSpec, isDomainRangeCompatible } from './ontologyRegistry.ts';
import { sha256Hex } from './annotator.ts';
import type {
  EvidenceEntry,
  MutationProposal,
  OntologyVersionSpec,
  SemanticEntity,
  ValidatorCheckResult,
  ValidatorReport,
} from './types.ts';

export interface ValidationContext {
  expectedNextSeq: number;
  currentSchemaVersion: number;
  ontology: OntologyVersionSpec;
  evidence: EvidenceEntry;
  existingEntities: SemanticEntity[];
}

export function validateMutationProposal(
  proposal: MutationProposal,
  ctx: ValidationContext
): ValidatorReport {
  const checks: ValidatorCheckResult[] = [];

  // 1. Temporal visibility & strict virtual clock monotonicity
  if (proposal.evidenceSeq !== ctx.expectedNextSeq) {
    checks.push({
      name: 'temporalVisibility',
      passed: false,
      message: `Expected virtual clock seq=${ctx.expectedNextSeq}, received seq=${proposal.evidenceSeq}. Out-of-order or future-leaking mutation blocked.`,
    });
  } else {
    const invalidAnnotSeq = proposal.annotations.find((a) => a.evidenceSeq !== proposal.evidenceSeq);
    checks.push(
      invalidAnnotSeq
        ? {
            name: 'temporalVisibility',
            passed: false,
            message: `Annotation ${invalidAnnotSeq.annotationId} references mismatched seq=${invalidAnnotSeq.evidenceSeq}.`,
          }
        : {
            name: 'temporalVisibility',
            passed: true,
            message: `Strict virtual clock seq=${proposal.evidenceSeq} verified.`,
          }
    );
  }

  // 2. Ontology constraints (valid classes + domain/range predicate compatibility)
  const entityTypeLookup = new Map<string, string>();
  for (const e of ctx.existingEntities) {
    entityTypeLookup.set(e.entityId, e.entityType);
  }
  for (const e of proposal.entities) {
    entityTypeLookup.set(e.entityId, e.entityType);
  }

  let ontologyError: string | null = null;
  if (proposal.ontologyVersion !== ctx.ontology.version) {
    ontologyError = `Proposal ontologyVersion=${proposal.ontologyVersion} does not match active registry version=${ctx.ontology.version}.`;
  }
  if (!ontologyError) {
    for (const ent of proposal.entities) {
      if (!getEntityTypeSpec(ctx.ontology, ent.entityType)) {
        ontologyError = `Entity "${ent.canonicalName}" uses unregistered ontology class "${ent.entityType}" in ${ctx.ontology.version}.`;
        break;
      }
    }
  }
  if (!ontologyError) {
    for (const ann of proposal.annotations) {
      if (!getEntityTypeSpec(ctx.ontology, ann.entityType)) {
        ontologyError = `Annotation "${ann.exactSpan}" uses unregistered class "${ann.entityType}".`;
        break;
      }
    }
  }
  if (!ontologyError) {
    for (const rel of proposal.relations) {
      const srcClass = entityTypeLookup.get(rel.sourceEntityId);
      const tgtClass = entityTypeLookup.get(rel.targetEntityId);
      if (!srcClass || !tgtClass) {
        ontologyError = `Relation "${rel.predicate}" references unknown entity (${rel.sourceEntityId} -> ${rel.targetEntityId}).`;
        break;
      }
      const compat = isDomainRangeCompatible(ctx.ontology, rel.predicate, srcClass, tgtClass);
      if (!compat.valid) {
        ontologyError = compat.reason ?? 'Predicate constraint failed.';
        break;
      }
    }
  }
  checks.push({
    name: 'ontologyConstraints',
    passed: ontologyError === null,
    message: ontologyError ?? `All entities, annotations, and relations satisfy ontology ${ctx.ontology.version}.`,
  });

  // 3. Source provenance (immutable sha256 + exact character offset slices)
  let provenanceError: string | null = null;
  const computedDigest = sha256Hex(ctx.evidence.rawText);
  if (computedDigest !== ctx.evidence.sha256) {
    provenanceError = `Evidence SHA-256 mismatch at seq=${ctx.evidence.seq}.`;
  }
  if (!provenanceError) {
    for (const ann of proposal.annotations) {
      if (
        ann.startOffset < 0 ||
        ann.endOffset > ctx.evidence.rawText.length ||
        ann.startOffset >= ann.endOffset
      ) {
        provenanceError = `Annotation ${ann.annotationId} has out-of-bounds offset [${ann.startOffset}, ${ann.endOffset}].`;
        break;
      }
      const actualSlice = ctx.evidence.rawText.slice(ann.startOffset, ann.endOffset);
      if (actualSlice !== ann.exactSpan) {
        provenanceError = `Annotation ${ann.annotationId} exactSpan="${ann.exactSpan}" does not match evidence slice "${actualSlice}".`;
        break;
      }
    }
  }
  checks.push({
    name: 'sourceProvenance',
    passed: provenanceError === null,
    message: provenanceError ?? `Verified SHA-256 digest and ${proposal.annotations.length} exact text spans.`,
  });

  // 4. Transactional & referential consistency
  let consistencyError: string | null = null;
  const annIds = new Set(proposal.annotations.map((a) => a.annotationId));
  const propIds = new Set(proposal.propositions.map((p) => p.propId));

  for (const prop of proposal.propositions) {
    if (!entityTypeLookup.has(prop.subjectEntityId)) {
      consistencyError = `Proposition ${prop.propId} references missing subject entity ${prop.subjectEntityId}.`;
      break;
    }
    if (prop.objectEntityId && !entityTypeLookup.has(prop.objectEntityId)) {
      consistencyError = `Proposition ${prop.propId} references missing object entity ${prop.objectEntityId}.`;
      break;
    }
    for (const annRef of prop.derivedFromAnnotations) {
      if (!annIds.has(annRef)) {
        consistencyError = `Proposition ${prop.propId} references unknown annotation ${annRef}.`;
        break;
      }
    }
    if (consistencyError) break;
  }
  if (!consistencyError) {
    for (const rel of proposal.relations) {
      if (!propIds.has(rel.propId)) {
        consistencyError = `Relation edge ${rel.edgeId} references unknown proposition ${rel.propId}.`;
        break;
      }
    }
  }
  checks.push({
    name: 'transactionalConsistency',
    passed: consistencyError === null,
    message: consistencyError ?? 'All entity, proposition, annotation, and edge references are consistent.',
  });

  // 5. State-version compatibility
  const versionOk = proposal.expectedStateVersion === ctx.currentSchemaVersion;
  checks.push({
    name: 'stateVersionCompatibility',
    passed: versionOk,
    message: versionOk
      ? `State schema_version=${ctx.currentSchemaVersion} matches proposal.`
      : `State schema_version=${ctx.currentSchemaVersion} incompatible with proposal expectedStateVersion=${proposal.expectedStateVersion}.`,
  });

  return {
    valid: checks.every((c) => c.passed),
    checks,
  };
}
