import crypto from 'crypto';
import { getEntityTypeSpec } from './ontologyRegistry.ts';
import type {
  OntologyVersionSpec,
  Polarity,
  SemanticAnnotation,
  SemanticEntity,
  MutationProposal,
  AttributedProposition,
} from './types.ts';

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function slugKey(raw: string): string {
  const ascii = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (ascii.length >= 2) return ascii.slice(0, 64);
  return `id_${sha256Hex(raw).slice(0, 12)}`;
}

export function makeEntityId(perspectiveId: string, canonicalName: string): string {
  return `ent_${slugKey(perspectiveId)}__${slugKey(canonicalName)}`;
}

interface RawSpanMatch {
  startOffset: number;
  endOffset: number;
  exactSpan: string;
  entityType: string;
  canonicalHint: string;
  confidence: number;
  uncertainty: number;
}

const REGIONS_RE = /\b(EU-West|EU-East|US-East|US-West|APAC|EMEA|LATAM|Boston|London|Tokyo|Berlin)\b/g;
const COMPOSITE_REGION_SERVICE_RE =
  /\b((?:EU-West|EU-East|US-East|US-West|APAC|EMEA|LATAM|Boston|London|Tokyo|Berlin)\s+[A-Z][a-zA-Z0-9-]*(?:API|Service|Gateway|Cluster|Database|Cache|Hospital|Clinic|Lab|Center|General))\b/g;
const HYPHEN_SYSTEM_RE =
  /\b([A-Z][a-zA-Z0-9]*(?:-[A-Za-z0-9]+)+)\b/g;
const RELEASE_RE = /\b(v\d+\.\d+(?:\.\d+)?)\b/g;
const DR_PERSON_RE = /\b(Dr\.\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}))\b/g;
const PROPER_PAIR_RE = /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/g;
const STATUS_VALUE_RE =
  /\b(degraded|down|outage|critical|offline|unavailable|healthy|recovered|resolved|restored|operational|stable|online)\b/gi;
const METRIC_RE = /\b(\d[\d,]*(?:ms|s|%|MB|GB)|\$[\d,.]+[MBK]?)\b/g;

const NON_PERSON_LEADING_RE =
  /^(The|This|That|These|Those|What|Why|When|Where|Which|Who|How|If|In|On|At|For|To|From|With|Without|By|About|Before|After|Under|Over|Between|Through|Your|Our|My|His|Her|Their|Its|Most|Many|Some|Every|All|No|Not|Usually|Always|Never|Just|Only|Even|Still|Also|Next|Good|Bad|Real|Fast|Slow|New|Old|Tell|Ask|Get|Make|Build|Built|Do|Does|Did|Can|Could|Should|Would|Will|Alert|Confirmed|Submitted|Cleared|Rerouting|Flagged|Verified|Escalated|Approved|Assigned|Great|Open|Release|Incident|Update)\b/;

function inferTypeForSpan(span: string): string {
  const lower = span.toLowerCase();
  if (/^v\d+\.\d+/.test(span)) return 'Release';
  if (/^(eu-west|eu-east|us-west|us-east|apac|emea|latam|boston|london|tokyo|berlin)$/i.test(lower)) {
    return 'Location';
  }
  if (/^(degraded|down|outage|critical|offline|unavailable|healthy|recovered|resolved|restored|operational|stable|online)$/i.test(lower)) {
    return 'StateValue';
  }
  if (/^\d[\d,]*(ms|s|%|mb|gb)$|^\$/i.test(lower)) {
    return 'StateValue';
  }
  if (/hospital|clinic|lab|corp|inc|llc|ltd|committee|agency|department|team|bank|company|general/i.test(lower)) {
    return 'Organization';
  }
  if (/postmortem|invoice|ticket|case|order|contract|protocol|report|dossier|form/i.test(lower)) {
    return 'Artifact';
  }
  if (/cache|redis|db|postgres|mysql|kafka|cluster|bucket|server|database|surrealdb|vault/i.test(lower)) {
    return 'Infrastructure';
  }
  if (/api|service|gateway|portal|platform|crm|erp|app|calendar|cash app/i.test(lower)) {
    return 'Service';
  }
  if (/incident|outage|alert|spike|timeout|deviation|failure|bug/i.test(lower)) {
    return 'Incident';
  }
  if (/^dr\./i.test(span)) return 'Person';
  return 'Person';
}

export function detectModality(text: string): {
  polarity: Polarity;
  uncertainty: number;
  confidence: number;
  isResolutionUpdate: boolean;
} {
  const lower = text.toLowerCase();
  const isUncertain =
    /\b(might|maybe|possibly|probably|allegedly|unconfirmed|reportedly|suspect|suspected|appears to|unclear|could be)\b/i.test(
      lower
    );
  const isNegated =
    /\b(not|never|no longer|denied|false|incorrect|invalid|isn't|aren't|wasn't|didn't|retracted|rejected)\b/i.test(
      lower
    );
  const isResolutionUpdate =
    /\b(recovered|resolved|restored|fixed|reassigned|transferred|rolled back|updated|superseded|healthy|operational again|replaced by)\b/i.test(
      lower
    );

  if (isUncertain) {
    return {
      polarity: 'uncertain',
      uncertainty: 0.55,
      confidence: 0.45,
      isResolutionUpdate,
    };
  }
  if (isNegated) {
    return {
      polarity: 'negated',
      uncertainty: 0.15,
      confidence: 0.85,
      isResolutionUpdate,
    };
  }
  return {
    polarity: 'affirmed',
    uncertainty: 0.08,
    confidence: 0.92,
    isResolutionUpdate,
  };
}

export function extractExactOverlappingAnnotations(params: {
  workspaceId: string;
  messageId: string;
  seq: number;
  perspectiveId: string;
  sender: string;
  rawText: string;
  ontology: OntologyVersionSpec;
  createdAt: string;
}): SemanticAnnotation[] {
  const { workspaceId, messageId, seq, perspectiveId, rawText, ontology, createdAt } = params;
  const rawMatches: RawSpanMatch[] = [];
  const modality = detectModality(rawText);

  const pushMatch = (
    startOffset: number,
    endOffset: number,
    entityType: string,
    canonicalHint: string,
    confidence = modality.confidence,
    uncertainty = modality.uncertainty
  ) => {
    if (startOffset < 0 || endOffset > rawText.length || startOffset >= endOffset) return;
    const exactSpan = rawText.slice(startOffset, endOffset);
    // Avoid identical offset+type duplicates, while intentionally ALLOWING overlapping spans!
    if (
      rawMatches.some(
        (m) =>
          m.startOffset === startOffset &&
          m.endOffset === endOffset &&
          m.entityType === entityType
      )
    ) {
      return;
    }
    rawMatches.push({
      startOffset,
      endOffset,
      exactSpan,
      entityType,
      canonicalHint,
      confidence,
      uncertainty,
    });
  };

  // 1. Composite Region + Service/Org phrases (creates intentional overlap with region sub-span!)
  COMPOSITE_REGION_SERVICE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = COMPOSITE_REGION_SERVICE_RE.exec(rawText)) !== null) {
    const span = m[1];
    const et = inferTypeForSpan(span);
    pushMatch(m.index, m.index + span.length, et, span);
  }

  // 2. Standalone locations/regions (can overlap composite spans above!)
  REGIONS_RE.lastIndex = 0;
  while ((m = REGIONS_RE.exec(rawText)) !== null) {
    pushMatch(m.index, m.index + m[1].length, 'Location', m[1]);
  }

  // 3. Release versions
  RELEASE_RE.lastIndex = 0;
  while ((m = RELEASE_RE.exec(rawText)) !== null) {
    pushMatch(m.index, m.index + m[1].length, 'Release', m[1]);
  }

  // 4. Hyphenated systems / infra / artifacts
  HYPHEN_SYSTEM_RE.lastIndex = 0;
  while ((m = HYPHEN_SYSTEM_RE.exec(rawText)) !== null) {
    const span = m[1];
    if (/^(EU-West|EU-East|US-East|US-West)$/i.test(span)) continue;
    const inferred = inferTypeForSpan(span);
    const resolvedType = inferred === 'Person' ? 'Service' : inferred;
    pushMatch(m.index, m.index + span.length, resolvedType, span);
  }

  // 5. Titled Person ("Dr. Maya Lin") AND inner name span ("Maya Lin") for hierarchical overlap
  DR_PERSON_RE.lastIndex = 0;
  while ((m = DR_PERSON_RE.exec(rawText)) !== null) {
    pushMatch(m.index, m.index + m[1].length, 'Person', m[1]);
    const inner = m[2];
    const innerIdx = rawText.indexOf(inner, m.index);
    if (innerIdx >= 0) {
      pushMatch(innerIdx, innerIdx + inner.length, 'Person', m[1]);
    }
  }

  // 6. Multi-word Proper Nouns (People, Orgs, Services)
  PROPER_PAIR_RE.lastIndex = 0;
  while ((m = PROPER_PAIR_RE.exec(rawText)) !== null) {
    const span = m[1];
    const afterChar = rawText[m.index + span.length];
    if (afterChar === '-') continue;
    if (NON_PERSON_LEADING_RE.test(span)) {
      const inferred = inferTypeForSpan(span);
      if (inferred === 'Person') continue;
    }
    const inferred = inferTypeForSpan(span);
    pushMatch(m.index, m.index + span.length, inferred, span);
  }

  // 7. Operational Status & Metric spans (StateValue)
  STATUS_VALUE_RE.lastIndex = 0;
  while ((m = STATUS_VALUE_RE.exec(rawText)) !== null) {
    pushMatch(m.index, m.index + m[1].length, 'StateValue', m[1].toLowerCase());
  }
  METRIC_RE.lastIndex = 0;
  while ((m = METRIC_RE.exec(rawText)) !== null) {
    pushMatch(m.index, m.index + m[1].length, 'StateValue', m[1]);
  }

  // Sort deterministically by startOffset, then longer span first
  rawMatches.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);

  const annotations: SemanticAnnotation[] = rawMatches.map((rm, idx) => {
    const spec = getEntityTypeSpec(ontology, rm.entityType);
    const resolvedType = spec ? spec.name : 'Entity';
    const colorHex = spec?.colorHex ?? '#475569';
    return {
      workspaceId,
      annotationId: `ann_${slugKey(perspectiveId)}_s${seq}_${idx}`,
      evidenceSeq: seq,
      messageId,
      perspectiveId,
      ontologyVersion: ontology.version,
      startOffset: rm.startOffset,
      endOffset: rm.endOffset,
      exactSpan: rm.exactSpan,
      entityType: resolvedType,
      colorHex,
      canonicalHint: rm.canonicalHint,
      confidence: rm.confidence,
      uncertainty: rm.uncertainty,
      overlappingWith: [],
      status: 'active',
      createdAt,
    };
  });

  // Compute exact overlapping annotation links
  for (let i = 0; i < annotations.length; i++) {
    for (let j = i + 1; j < annotations.length; j++) {
      const a = annotations[i];
      const b = annotations[j];
      if (a.startOffset < b.endOffset && b.startOffset < a.endOffset) {
        a.overlappingWith.push(b.annotationId);
        b.overlappingWith.push(a.annotationId);
      }
    }
  }

  return annotations;
}

export function buildMutationProposalFromEvidence(params: {
  workspaceId: string;
  perspectiveId: string;
  seq: number;
  messageId: string;
  sender: string;
  role?: string;
  rawText: string;
  ontology: OntologyVersionSpec;
  expectedStateVersion: number;
  existingEntities: SemanticEntity[];
  existingPropositions: AttributedProposition[];
  createdAt: string;
}): MutationProposal {
  const {
    workspaceId,
    perspectiveId,
    seq,
    messageId,
    sender,
    role,
    rawText,
    ontology,
    expectedStateVersion,
    existingEntities,
    existingPropositions,
    createdAt,
  } = params;

  const annotations = extractExactOverlappingAnnotations({
    workspaceId,
    messageId,
    seq,
    perspectiveId,
    sender,
    rawText,
    ontology,
    createdAt,
  });

  const modality = detectModality(rawText);
  const entityMap = new Map<
    string,
    {
      entityId: string;
      canonicalName: string;
      entityType: string;
      parentType: string;
      aliases: string[];
      attributes: Record<string, string>;
      confidence: number;
      uncertainty: number;
    }
  >();

  const findExisting = (hint: string): SemanticEntity | undefined => {
    const low = hint.toLowerCase();
    return existingEntities.find(
      (e) =>
        e.canonicalName.toLowerCase() === low ||
        e.aliases.some((al) => al.toLowerCase() === low)
    );
  };

  // Always anchor the author/sender inside this perspective
  const senderExisting = findExisting(sender);
  const senderId = senderExisting?.entityId ?? makeEntityId(perspectiveId, sender);
  entityMap.set(senderId, {
    entityId: senderId,
    canonicalName: senderExisting?.canonicalName ?? sender,
    entityType: senderExisting?.entityType ?? 'Person',
    parentType: senderExisting?.parentType ?? 'Actor',
    aliases: sender !== (senderExisting?.canonicalName ?? sender) ? [sender] : [],
    attributes: role ? { role } : {},
    confidence: 0.96,
    uncertainty: 0.04,
  });

  const spanEntities: Array<{
    annotationId: string;
    entityId: string;
    entityType: string;
    canonicalName: string;
  }> = [];

  for (const ann of annotations) {
    const existing = findExisting(ann.canonicalHint);
    const canonicalName = existing?.canonicalName ?? ann.canonicalHint;
    const entityId = existing?.entityId ?? makeEntityId(perspectiveId, canonicalName);
    const resolvedType = existing?.entityType ?? ann.entityType;
    const spec = getEntityTypeSpec(ontology, resolvedType);

    if (!entityMap.has(entityId)) {
      entityMap.set(entityId, {
        entityId,
        canonicalName,
        entityType: spec?.name ?? 'Entity',
        parentType: spec?.parentClass ?? 'Thing',
        aliases:
          ann.exactSpan !== canonicalName ? [ann.exactSpan] : [],
        attributes: {},
        confidence: ann.confidence,
        uncertainty: ann.uncertainty,
      });
    } else if (ann.exactSpan !== canonicalName) {
      const cur = entityMap.get(entityId)!;
      if (!cur.aliases.includes(ann.exactSpan)) cur.aliases.push(ann.exactSpan);
    }

    spanEntities.push({
      annotationId: ann.annotationId,
      entityId,
      entityType: spec?.name ?? 'Entity',
      canonicalName,
    });
  }

  const propositions: MutationProposal['propositions'] = [];
  const relations: MutationProposal['relations'] = [];
  let propIdx = 0;
  let edgeIdx = 0;

  const nonStateEntities = spanEntities.filter((e) => e.entityType !== 'StateValue');
  const stateValues = spanEntities.filter((e) => e.entityType === 'StateValue');

  const activePriorBySubject = (subjId: string) =>
    existingPropositions
      .filter((p) => p.subjectEntityId === subjId && p.status === 'active')
      .slice(-2)
      .map((p) => p.propId);

  const addPropAndEdge = (opts: {
    subjectEntityId: string;
    predicate: string;
    objectEntityId?: string;
    objectLiteral?: string;
    claimText: string;
    polarity?: Polarity;
    isResolutionUpdate?: boolean;
    dependsOnProps?: string[];
    derivedFromAnnotations: string[];
    singleKeyOverride?: string;
  }) => {
    const propId = `prop_${slugKey(perspectiveId)}_s${seq}_${propIdx++}`;
    const claimKey =
      opts.singleKeyOverride ??
      `${perspectiveId}::${opts.subjectEntityId}::${opts.predicate}`;
    propositions.push({
      propId,
      subjectEntityId: opts.subjectEntityId,
      predicate: opts.predicate,
      objectEntityId: opts.objectEntityId,
      objectLiteral: opts.objectLiteral,
      claimKey,
      claimText: opts.claimText,
      polarity: opts.polarity ?? modality.polarity,
      confidence: modality.confidence,
      uncertainty: modality.uncertainty,
      isResolutionUpdate: opts.isResolutionUpdate ?? modality.isResolutionUpdate,
      dependsOnProps: opts.dependsOnProps ?? [],
      derivedFromAnnotations: opts.derivedFromAnnotations,
    });

    if (opts.objectEntityId) {
      relations.push({
        edgeId: `edge_${slugKey(perspectiveId)}_s${seq}_${edgeIdx++}`,
        sourceEntityId: opts.subjectEntityId,
        targetEntityId: opts.objectEntityId,
        predicate: opts.predicate,
        propId,
        confidence: modality.confidence,
        uncertainty: modality.uncertainty,
      });
    }
  };

  // Status assertions (subject service/infra -> StateValue)
  if (nonStateEntities.length > 0 && stateValues.length > 0) {
    const primarySubject =
      nonStateEntities.find((e) =>
        ['Service', 'Infrastructure', 'Incident', 'Release', 'Artifact'].includes(e.entityType)
      ) ?? nonStateEntities[0];

    const coreStatusRegex =
      /^(degraded|down|outage|critical|offline|unavailable|healthy|operational|online|stable)$/i;
    const statusRegex =
      /^(degraded|down|outage|critical|offline|unavailable|healthy|recovered|resolved|restored|operational|stable|online)$/i;
    const statusWord =
      stateValues.find((s) => coreStatusRegex.test(s.canonicalName)) ??
      stateValues.find((s) => statusRegex.test(s.canonicalName)) ??
      stateValues[0];

    addPropAndEdge({
      subjectEntityId: primarySubject.entityId,
      predicate: 'has_status',
      objectEntityId: statusWord.entityId,
      objectLiteral: statusWord.canonicalName,
      claimText: `${primarySubject.canonicalName} status is ${statusWord.canonicalName}`,
      derivedFromAnnotations: [primarySubject.annotationId, statusWord.annotationId],
      dependsOnProps: activePriorBySubject(primarySubject.entityId),
    });
  }

  // Domain relationship rules from raw text
  const lower = rawText.toLowerCase();
  const findByTypes = (types: string[]) =>
    nonStateEntities.filter((e) => types.includes(e.entityType));

  const releases = findByTypes(['Release']);
  const servicesAndInfra = findByTypes(['Service', 'Infrastructure']);
  const locations = findByTypes(['Location']);
  const peopleAndOrgs = findByTypes(['Person', 'Organization']);
  const incidentsAndArtifacts = findByTypes(['Incident', 'Artifact']);

  if (/rolled out to|deployed to/i.test(lower) && releases[0] && (servicesAndInfra[0] || locations[0])) {
    const tgt = servicesAndInfra[0] ?? locations[0];
    addPropAndEdge({
      subjectEntityId: releases[0].entityId,
      predicate: 'deployed_to',
      objectEntityId: tgt.entityId,
      claimText: `${releases[0].canonicalName} deployed_to ${tgt.canonicalName}`,
      derivedFromAnnotations: [releases[0].annotationId, tgt.annotationId],
      singleKeyOverride: `${perspectiveId}::${releases[0].entityId}::deployed_to::${tgt.entityId}`,
    });
  }

  if (/rolled back to|rollback.*to/i.test(lower) && releases[0]) {
    const subj = servicesAndInfra[0] ?? {
      entityId: senderId,
      canonicalName: sender,
      annotationId: '',
    };
    addPropAndEdge({
      subjectEntityId: subj.entityId,
      predicate: 'rolled_back_to',
      objectEntityId: releases[0].entityId,
      claimText: `${subj.canonicalName} rolled_back_to ${releases[0].canonicalName}`,
      isResolutionUpdate: true,
      dependsOnProps: activePriorBySubject(subj.entityId),
      derivedFromAnnotations: [subj.annotationId, releases[0].annotationId].filter(Boolean),
    });
  }

  if (/depends on|reads from/i.test(lower) && servicesAndInfra.length >= 2) {
    addPropAndEdge({
      subjectEntityId: servicesAndInfra[0].entityId,
      predicate: 'depends_on',
      objectEntityId: servicesAndInfra[1].entityId,
      claimText: `${servicesAndInfra[0].canonicalName} depends_on ${servicesAndInfra[1].canonicalName}`,
      derivedFromAnnotations: [servicesAndInfra[0].annotationId, servicesAndInfra[1].annotationId],
      singleKeyOverride: `${perspectiveId}::${servicesAndInfra[0].entityId}::depends_on::${servicesAndInfra[1].entityId}`,
    });
  }

  if (/caused by|root cause/i.test(lower) && (incidentsAndArtifacts[0] || servicesAndInfra[0])) {
    const effect = incidentsAndArtifacts[0] ?? servicesAndInfra[0];
    const cause =
      releases[0] ??
      servicesAndInfra.find((s) => s.entityId !== effect.entityId) ??
      nonStateEntities.find((e) => e.entityId !== effect.entityId);
    if (cause) {
      addPropAndEdge({
        subjectEntityId: effect.entityId,
        predicate: 'caused_by',
        objectEntityId: cause.entityId,
        claimText: `${effect.canonicalName} caused_by ${cause.canonicalName}`,
        dependsOnProps: activePriorBySubject(effect.entityId),
        derivedFromAnnotations: [effect.annotationId, cause.annotationId],
        singleKeyOverride: `${perspectiveId}::${effect.entityId}::caused_by`,
      });
    }
  }

  if (/assigned to|owner is|owned by/i.test(lower) && peopleAndOrgs[0]) {
    const owner = peopleAndOrgs[0];
    const item =
      incidentsAndArtifacts[0] ??
      servicesAndInfra[0];
    if (item && owner.entityId !== item.entityId) {
      addPropAndEdge({
        subjectEntityId: item.entityId,
        predicate: 'assigned_to',
        objectEntityId: owner.entityId,
        claimText: `${item.canonicalName} assigned_to ${owner.canonicalName}`,
        isResolutionUpdate: /reassigned|transferred/i.test(lower),
        derivedFromAnnotations: [item.annotationId, owner.annotationId],
      });
    }
  }

  if (/approved|signed off/i.test(lower) && (incidentsAndArtifacts[0] || releases[0] || servicesAndInfra[0])) {
    const target = incidentsAndArtifacts[0] ?? releases[0] ?? servicesAndInfra[0];
    addPropAndEdge({
      subjectEntityId: senderId,
      predicate: 'approved',
      objectEntityId: target.entityId,
      claimText: `${sender} approved ${target.canonicalName}`,
      derivedFromAnnotations: [target.annotationId],
      singleKeyOverride: `${perspectiveId}::${senderId}::approval::${target.entityId}`,
    });
  } else if (/rejected|blocked/i.test(lower) && (incidentsAndArtifacts[0] || releases[0] || servicesAndInfra[0])) {
    const target = incidentsAndArtifacts[0] ?? releases[0] ?? servicesAndInfra[0];
    addPropAndEdge({
      subjectEntityId: senderId,
      predicate: 'rejected',
      objectEntityId: target.entityId,
      claimText: `${sender} rejected ${target.canonicalName}`,
      derivedFromAnnotations: [target.annotationId],
      singleKeyOverride: `${perspectiveId}::${senderId}::approval::${target.entityId}`,
    });
  }

  // Location placement
  if (servicesAndInfra[0] && locations[0]) {
    addPropAndEdge({
      subjectEntityId: servicesAndInfra[0].entityId,
      predicate: 'located_in',
      objectEntityId: locations[0].entityId,
      claimText: `${servicesAndInfra[0].canonicalName} located_in ${locations[0].canonicalName}`,
      derivedFromAnnotations: [servicesAndInfra[0].annotationId, locations[0].annotationId],
      singleKeyOverride: `${perspectiveId}::${servicesAndInfra[0].entityId}::located_in::${locations[0].entityId}`,
    });
  }

  // Sender attribution observation edge (prefer operational subjects; use 'mentioned' for Person/Organization targets)
  const primaryNonSender =
    nonStateEntities.find(
      (e) =>
        e.entityId !== senderId &&
        ['Service', 'Infrastructure', 'Incident', 'Artifact', 'Release', 'Location'].includes(
          e.entityType
        )
    ) ?? nonStateEntities.find((e) => e.entityId !== senderId);
  if (primaryNonSender) {
    const isReportLike =
      /alert|reported|confirmed|latency|outage/i.test(lower) &&
      !['Person', 'Organization'].includes(primaryNonSender.entityType);
    const pred = isReportLike ? 'reported_on' : 'mentioned';
    addPropAndEdge({
      subjectEntityId: senderId,
      predicate: pred,
      objectEntityId: primaryNonSender.entityId,
      claimText: `${sender} ${pred} ${primaryNonSender.canonicalName}`,
      derivedFromAnnotations: [primaryNonSender.annotationId],
      singleKeyOverride: `${perspectiveId}::${senderId}::${pred}::${primaryNonSender.entityId}::s${seq}`,
    });
  }

  // Fallback contextual association between co-occurring non-state entities if no relation created yet
  if (relations.length === 0 && nonStateEntities.length >= 2) {
    const a = nonStateEntities[0];
    const b = nonStateEntities[1];
    if (a.entityId !== b.entityId) {
      addPropAndEdge({
        subjectEntityId: a.entityId,
        predicate: 'associated_with',
        objectEntityId: b.entityId,
        claimText: `${a.canonicalName} associated_with ${b.canonicalName}`,
        derivedFromAnnotations: [a.annotationId, b.annotationId],
        singleKeyOverride: `${perspectiveId}::${a.entityId}::associated_with::${b.entityId}::s${seq}`,
      });
    }
  }

  return {
    proposalId: `propbatch_${slugKey(perspectiveId)}_s${seq}`,
    workspaceId,
    perspectiveId,
    evidenceSeq: seq,
    ontologyVersion: ontology.version,
    expectedStateVersion,
    annotations,
    entities: Array.from(entityMap.values()),
    propositions,
    relations,
  };
}
