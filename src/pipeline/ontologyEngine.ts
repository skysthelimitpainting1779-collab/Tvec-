import type {
  EntityNode,
  ExtractionDelta,
  OntologyClass,
  OntologyPredicate,
  PipelineState,
  RelationEdge,
  StepHighlightSet,
  ThreadMessage,
} from './types';

const CLASS_PALETTE = [
  '#2563EB', // Cobalt Blue
  '#0D9488', // Teal
  '#D97706', // Amber
  '#7C3AED', // Indigo Violet
  '#DC2626', // Crimson
  '#059669', // Emerald
  '#4F46E5', // Deep Indigo
  '#0284C7', // Sky Slate
  '#B45309', // Ochre
  '#64748B', // Cool Slate
];

const DEFAULT_PARENT_BY_CLASS: Record<string, string> = {
  Person: 'Actor',
  Organization: 'Actor',
  Team: 'Actor',
  Service: 'System',
  Infrastructure: 'System',
  Database: 'System',
  Release: 'Artifact',
  Document: 'Artifact',
  PullRequest: 'Artifact',
  Protocol: 'Artifact',
  Metric: 'Observation',
  Incident: 'Event',
  Deviation: 'Event',
  Deployment: 'Event',
  Location: 'Place',
  Region: 'Place',
  Facility: 'Place',
  Biomarker: 'BiologicalEntity',
  Sample: 'Material',
  Agreement: 'LegalInstrument',
  FinancialAccount: 'Asset',
};

export function canonicalizeKey(raw: string): string {
  const ascii = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (ascii) return ascii;
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let hash = 2166136261;
  for (let i = 0; i < trimmed.length; i++) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `u_${(hash >>> 0).toString(16)}`;
}

export function normalizeNameForMatch(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^(dr\.|mr\.|ms\.|mrs\.|prof\.)\s+/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function inferParentClass(className: string, providedParent?: string): string {
  if (providedParent && providedParent.trim() && providedParent.trim() !== className) {
    return providedParent.trim();
  }
  return DEFAULT_PARENT_BY_CLASS[className] ?? 'Entity';
}

export function pickClassColor(className: string, existingCount: number): string {
  const fixed: Record<string, string> = {
    Person: '#2563EB',
    Service: '#0D9488',
    Infrastructure: '#0284C7',
    Database: '#0284C7',
    Release: '#7C3AED',
    Incident: '#DC2626',
    Deviation: '#DC2626',
    Region: '#059669',
    Location: '#059669',
    Facility: '#059669',
    Organization: '#4F46E5',
    Agreement: '#D97706',
    Document: '#D97706',
    Protocol: '#D97706',
    Biomarker: '#7C3AED',
    Sample: '#0D9488',
  };
  if (fixed[className]) return fixed[className];
  return CLASS_PALETTE[existingCount % CLASS_PALETTE.length];
}

export function createEmptyPipelineState(): PipelineState {
  return {
    nodes: {},
    edges: {},
    classes: {},
    predicates: {},
    deltas: [],
    processedCount: 0,
    highlights: null,
  };
}

export function findMatchingNodeId(
  nodes: Record<string, EntityNode>,
  candidateName: string,
  aliases: string[] = []
): string | null {
  const directKey = `node_${canonicalizeKey(candidateName)}`;
  if (nodes[directKey]) return directKey;

  const candidateNorms = new Set(
    [candidateName, ...aliases].map(normalizeNameForMatch).filter((s) => s.length >= 2)
  );

  for (const node of Object.values(nodes)) {
    const nodeNorms = [node.label, ...node.aliases].map(normalizeNameForMatch);
    for (const cNorm of candidateNorms) {
      if (nodeNorms.includes(cNorm)) {
        return node.id;
      }
      // First-name or distinct multi-char token match for Person/Entity continuity
      for (const nNorm of nodeNorms) {
        const nTokens = nNorm.split(' ').filter((t) => t.length >= 3);
        const cTokens = cNorm.split(' ').filter((t) => t.length >= 3);
        if (cTokens.length === 1 && nTokens.includes(cTokens[0]) && cTokens[0].length >= 4) {
          return node.id;
        }
        if (nTokens.length === 1 && cTokens.includes(nTokens[0]) && nTokens[0].length >= 4) {
          return node.id;
        }
      }
    }
  }
  return null;
}

function ensureOntologyClass(
  classes: Record<string, OntologyClass>,
  className: string,
  stepIndex: number,
  parentClass?: string,
  description?: string,
  attributeKeys: string[] = []
): { nextClasses: Record<string, OntologyClass>; addedClassName: string | null } {
  const cleanName = className.trim() || 'Entity';
  const existing = classes[cleanName];

  if (existing) {
    const mergedAttrs = Array.from(new Set([...existing.attributes, ...attributeKeys]));
    return {
      nextClasses: {
        ...classes,
        [cleanName]: {
          ...existing,
          attributes: mergedAttrs,
          description: existing.description || description || `${cleanName} ontology concept`,
        },
      },
      addedClassName: null,
    };
  }

  const nextClass: OntologyClass = {
    name: cleanName,
    parentClass: inferParentClass(cleanName, parentClass),
    description: description || `Auto-discovered ${cleanName} concept from message stream.`,
    colorHex: pickClassColor(cleanName, Object.keys(classes).length),
    attributes: Array.from(new Set(attributeKeys)),
    instanceCount: 0,
    firstSeenStep: stepIndex,
  };

  return {
    nextClasses: {
      ...classes,
      [cleanName]: nextClass,
    },
    addedClassName: cleanName,
  };
}

function recomputeClassInstanceCounts(
  classes: Record<string, OntologyClass>,
  nodes: Record<string, EntityNode>
): Record<string, OntologyClass> {
  const counts: Record<string, number> = {};
  for (const node of Object.values(nodes)) {
    counts[node.className] = (counts[node.className] ?? 0) + 1;
  }
  const updated: Record<string, OntologyClass> = {};
  for (const [name, cls] of Object.entries(classes)) {
    updated[name] = {
      ...cls,
      instanceCount: counts[name] ?? 0,
    };
  }
  return updated;
}

export function applyExtractionDelta(
  state: PipelineState,
  delta: ExtractionDelta,
  message?: ThreadMessage
): PipelineState {
  const stepIndex = delta.stepIndex;
  const nextNodes: Record<string, EntityNode> = { ...state.nodes };
  const nextEdges: Record<string, RelationEdge> = { ...state.edges };
  let nextClasses: Record<string, OntologyClass> = { ...state.classes };
  const nextPredicates: Record<string, OntologyPredicate> = { ...state.predicates };

  const addedNodeIds = new Set<string>();
  const updatedNodeIds = new Set<string>();
  const addedEdgeIds = new Set<string>();
  const updatedEdgeIds = new Set<string>();
  const addedClassNames = new Set<string>();
  const addedPredicateNames = new Set<string>();

  // Always ensure the message sender is represented if not already emitted
  const entityCandidates = [...delta.entities];
  if (message?.sender) {
    const senderAlreadyIncluded = entityCandidates.some(
      (e) => normalizeNameForMatch(e.canonicalName) === normalizeNameForMatch(message.sender)
    );
    if (!senderAlreadyIncluded) {
      entityCandidates.unshift({
        canonicalName: message.sender,
        className: 'Person',
        parentClass: 'Actor',
        aliases: [],
        properties: message.role ? { role: message.role } : {},
      });
    }
  }

  for (const candidate of entityCandidates) {
    const cleanName = candidate.canonicalName.trim();
    if (!cleanName) continue;

    const cleanClass = (candidate.className || 'Entity').trim();
    const attrKeys = Object.keys(candidate.properties ?? {});
    const classRes = ensureOntologyClass(
      nextClasses,
      cleanClass,
      stepIndex,
      candidate.parentClass,
      candidate.classDescription,
      attrKeys
    );
    nextClasses = classRes.nextClasses;
    if (classRes.addedClassName) addedClassNames.add(classRes.addedClassName);

    const matchedId = findMatchingNodeId(nextNodes, cleanName, candidate.aliases);
    if (matchedId) {
      const existing = nextNodes[matchedId];
      const mergedAliases = Array.from(
        new Set(
          [...existing.aliases, cleanName, ...(candidate.aliases ?? [])].filter(
            (a) => a.trim() && a.trim() !== existing.label
          )
        )
      );
      nextNodes[matchedId] = {
        ...existing,
        aliases: mergedAliases,
        properties: { ...existing.properties, ...(candidate.properties ?? {}) },
        lastSeenStep: stepIndex,
        mentionCount: existing.mentionCount + 1,
        provenanceSteps: existing.provenanceSteps.includes(stepIndex)
          ? existing.provenanceSteps
          : [...existing.provenanceSteps, stepIndex],
      };
      updatedNodeIds.add(matchedId);
    } else {
      const nodeId = `node_${canonicalizeKey(cleanName) || `entity_${Object.keys(nextNodes).length + 1}`}`;
      const newAliases = Array.from(
        new Set((candidate.aliases ?? []).filter((a) => a.trim() && a.trim() !== cleanName))
      );
      nextNodes[nodeId] = {
        id: nodeId,
        label: cleanName,
        className: cleanClass,
        aliases: newAliases,
        properties: { ...(candidate.properties ?? {}) },
        firstSeenStep: stepIndex,
        lastSeenStep: stepIndex,
        mentionCount: 1,
        provenanceSteps: [stepIndex],
      };
      addedNodeIds.add(nodeId);
    }
  }

  // Apply relations & evolve predicate schema
  for (const rel of delta.relations) {
    const srcName = rel.sourceName.trim();
    const tgtName = rel.targetName.trim();
    const predName = canonicalizeKey(rel.predicate) || 'related_to';
    if (!srcName || !tgtName || normalizeNameForMatch(srcName) === normalizeNameForMatch(tgtName)) {
      continue;
    }

    let sourceId = findMatchingNodeId(nextNodes, srcName);
    if (!sourceId) {
      sourceId = `node_${canonicalizeKey(srcName)}`;
      const clsRes = ensureOntologyClass(nextClasses, 'Entity', stepIndex);
      nextClasses = clsRes.nextClasses;
      if (clsRes.addedClassName) addedClassNames.add(clsRes.addedClassName);
      nextNodes[sourceId] = {
        id: sourceId,
        label: srcName,
        className: 'Entity',
        aliases: [],
        properties: {},
        firstSeenStep: stepIndex,
        lastSeenStep: stepIndex,
        mentionCount: 1,
        provenanceSteps: [stepIndex],
      };
      addedNodeIds.add(sourceId);
    }

    let targetId = findMatchingNodeId(nextNodes, tgtName);
    if (!targetId) {
      targetId = `node_${canonicalizeKey(tgtName)}`;
      const clsRes = ensureOntologyClass(nextClasses, 'Entity', stepIndex);
      nextClasses = clsRes.nextClasses;
      if (clsRes.addedClassName) addedClassNames.add(clsRes.addedClassName);
      nextNodes[targetId] = {
        id: targetId,
        label: tgtName,
        className: 'Entity',
        aliases: [],
        properties: {},
        firstSeenStep: stepIndex,
        lastSeenStep: stepIndex,
        mentionCount: 1,
        provenanceSteps: [stepIndex],
      };
      addedNodeIds.add(targetId);
    }

    const edgeId = `edge_${sourceId}__${predName}__${targetId}`;
    const existingEdge = nextEdges[edgeId];
    if (existingEdge) {
      const snippets = rel.evidence && !existingEdge.evidenceSnippets.includes(rel.evidence)
        ? [...existingEdge.evidenceSnippets, rel.evidence]
        : existingEdge.evidenceSnippets;
      nextEdges[edgeId] = {
        ...existingEdge,
        confidence: Math.max(existingEdge.confidence, rel.confidence ?? 0.8),
        evidenceSnippets: snippets,
        lastSeenStep: stepIndex,
        provenanceSteps: existingEdge.provenanceSteps.includes(stepIndex)
          ? existingEdge.provenanceSteps
          : [...existingEdge.provenanceSteps, stepIndex],
        weight: existingEdge.weight + 1,
      };
      updatedEdgeIds.add(edgeId);
    } else {
      nextEdges[edgeId] = {
        id: edgeId,
        sourceId,
        targetId,
        predicate: predName,
        confidence: rel.confidence ?? 0.82,
        evidenceSnippets: rel.evidence ? [rel.evidence] : [],
        firstSeenStep: stepIndex,
        lastSeenStep: stepIndex,
        provenanceSteps: [stepIndex],
        weight: 1,
      };
      addedEdgeIds.add(edgeId);
    }

    // Update or create ontology predicate signature
    const domainClass = nextNodes[sourceId].className;
    const rangeClass = nextNodes[targetId].className;
    const existingPred = nextPredicates[predName];
    if (existingPred) {
      nextPredicates[predName] = {
        ...existingPred,
        domainClasses: Array.from(new Set([...existingPred.domainClasses, domainClass])),
        rangeClasses: Array.from(new Set([...existingPred.rangeClasses, rangeClass])),
        usageCount: existingPred.usageCount + 1,
      };
    } else {
      const inv = rel.inversePredicate ? canonicalizeKey(rel.inversePredicate) : '';
      nextPredicates[predName] = {
        name: predName,
        domainClasses: [domainClass],
        rangeClasses: [rangeClass],
        description:
          rel.predicateDescription ||
          `Connects ${domainClass} to ${rangeClass} via '${predName.replace(/_/g, ' ')}'.`,
        ...(inv ? { inverseName: inv } : {}),
        usageCount: 1,
        firstSeenStep: stepIndex,
      };
      addedPredicateNames.add(predName);
    }
  }

  const finalClasses = recomputeClassInstanceCounts(nextClasses, nextNodes);

  const highlights: StepHighlightSet = {
    stepIndex,
    addedNodeIds: Array.from(addedNodeIds),
    updatedNodeIds: Array.from(updatedNodeIds).filter((id) => !addedNodeIds.has(id)),
    addedEdgeIds: Array.from(addedEdgeIds),
    updatedEdgeIds: Array.from(updatedEdgeIds).filter((id) => !addedEdgeIds.has(id)),
    addedClassNames: Array.from(addedClassNames),
    addedPredicateNames: Array.from(addedPredicateNames),
  };

  return {
    nodes: nextNodes,
    edges: nextEdges,
    classes: finalClasses,
    predicates: nextPredicates,
    deltas: [...state.deltas, delta],
    processedCount: state.processedCount + 1,
    highlights,
  };
}

export function applyExtractionBatch(
  initialState: PipelineState,
  messages: ThreadMessage[],
  extractor: (message: ThreadMessage, currentState: PipelineState) => ExtractionDelta,
  maxStoredDeltas = 250
): PipelineState {
  if (messages.length === 0) return initialState;

  const nodes: Record<string, EntityNode> = { ...initialState.nodes };
  const edges: Record<string, RelationEdge> = { ...initialState.edges };
  let classes: Record<string, OntologyClass> = { ...initialState.classes };
  const predicates: Record<string, OntologyPredicate> = { ...initialState.predicates };
  const deltas: ExtractionDelta[] = [...initialState.deltas];
  let processedCount = initialState.processedCount;
  let highlights: StepHighlightSet | null = initialState.highlights;

  // Lightweight working view passed to extractor without O(N^2) object spreads per message
  const workingView: PipelineState = {
    nodes,
    edges,
    classes,
    predicates,
    deltas,
    processedCount,
    highlights,
  };

  for (const message of messages) {
    workingView.classes = classes;
    workingView.processedCount = processedCount;
    const delta = extractor(message, workingView);
    const stepIndex = delta.stepIndex;

    const addedNodeIds = new Set<string>();
    const updatedNodeIds = new Set<string>();
    const addedEdgeIds = new Set<string>();
    const updatedEdgeIds = new Set<string>();
    const addedClassNames = new Set<string>();
    const addedPredicateNames = new Set<string>();

    const entityCandidates = [...delta.entities];
    if (message?.sender) {
      const senderAlreadyIncluded = entityCandidates.some(
        (e) => normalizeNameForMatch(e.canonicalName) === normalizeNameForMatch(message.sender)
      );
      if (!senderAlreadyIncluded) {
        entityCandidates.unshift({
          canonicalName: message.sender,
          className: 'Person',
          parentClass: 'Actor',
          aliases: [],
          properties: message.role ? { role: message.role } : {},
        });
      }
    }

    for (const candidate of entityCandidates) {
      const cleanName = candidate.canonicalName.trim();
      if (!cleanName) continue;

      const cleanClass = (candidate.className || 'Entity').trim();
      const attrKeys = Object.keys(candidate.properties ?? {});
      if (!classes[cleanClass]) {
        const classRes = ensureOntologyClass(
          classes,
          cleanClass,
          stepIndex,
          candidate.parentClass,
          candidate.classDescription,
          attrKeys
        );
        classes = classRes.nextClasses;
        if (classRes.addedClassName) addedClassNames.add(classRes.addedClassName);
      } else if (attrKeys.length > 0) {
        const existingCls = classes[cleanClass];
        const missing = attrKeys.filter((k) => !existingCls.attributes.includes(k));
        if (missing.length > 0) {
          classes[cleanClass] = {
            ...existingCls,
            attributes: [...existingCls.attributes, ...missing],
          };
        }
      }

      const matchedId = findMatchingNodeId(nodes, cleanName, candidate.aliases);
      if (matchedId) {
        const existing = nodes[matchedId];
        const mergedAliases = Array.from(
          new Set(
            [...existing.aliases, cleanName, ...(candidate.aliases ?? [])].filter(
              (a) => a.trim() && a.trim() !== existing.label
            )
          )
        );
        nodes[matchedId] = {
          ...existing,
          aliases: mergedAliases,
          properties: { ...existing.properties, ...(candidate.properties ?? {}) },
          lastSeenStep: stepIndex,
          mentionCount: existing.mentionCount + 1,
          provenanceSteps: existing.provenanceSteps.includes(stepIndex)
            ? existing.provenanceSteps
            : [...existing.provenanceSteps, stepIndex],
        };
        updatedNodeIds.add(matchedId);
      } else {
        const nodeId = `node_${canonicalizeKey(cleanName) || `entity_${Object.keys(nodes).length + 1}`}`;
        const newAliases = Array.from(
          new Set((candidate.aliases ?? []).filter((a) => a.trim() && a.trim() !== cleanName))
        );
        nodes[nodeId] = {
          id: nodeId,
          label: cleanName,
          className: cleanClass,
          aliases: newAliases,
          properties: { ...(candidate.properties ?? {}) },
          firstSeenStep: stepIndex,
          lastSeenStep: stepIndex,
          mentionCount: 1,
          provenanceSteps: [stepIndex],
        };
        addedNodeIds.add(nodeId);
      }
    }

    for (const rel of delta.relations) {
      const srcName = rel.sourceName.trim();
      const tgtName = rel.targetName.trim();
      const predName = canonicalizeKey(rel.predicate) || 'related_to';
      if (!srcName || !tgtName || normalizeNameForMatch(srcName) === normalizeNameForMatch(tgtName)) {
        continue;
      }

      let sourceId = findMatchingNodeId(nodes, srcName);
      if (!sourceId) {
        sourceId = `node_${canonicalizeKey(srcName)}`;
        if (!classes['Entity']) {
          const clsRes = ensureOntologyClass(classes, 'Entity', stepIndex);
          classes = clsRes.nextClasses;
          if (clsRes.addedClassName) addedClassNames.add(clsRes.addedClassName);
        }
        nodes[sourceId] = {
          id: sourceId,
          label: srcName,
          className: 'Entity',
          aliases: [],
          properties: {},
          firstSeenStep: stepIndex,
          lastSeenStep: stepIndex,
          mentionCount: 1,
          provenanceSteps: [stepIndex],
        };
        addedNodeIds.add(sourceId);
      }

      let targetId = findMatchingNodeId(nodes, tgtName);
      if (!targetId) {
        targetId = `node_${canonicalizeKey(tgtName)}`;
        if (!classes['Entity']) {
          const clsRes = ensureOntologyClass(classes, 'Entity', stepIndex);
          classes = clsRes.nextClasses;
          if (clsRes.addedClassName) addedClassNames.add(clsRes.addedClassName);
        }
        nodes[targetId] = {
          id: targetId,
          label: tgtName,
          className: 'Entity',
          aliases: [],
          properties: {},
          firstSeenStep: stepIndex,
          lastSeenStep: stepIndex,
          mentionCount: 1,
          provenanceSteps: [stepIndex],
        };
        addedNodeIds.add(targetId);
      }

      const edgeId = `edge_${sourceId}__${predName}__${targetId}`;
      const existingEdge = edges[edgeId];
      if (existingEdge) {
        const snippets =
          rel.evidence && !existingEdge.evidenceSnippets.includes(rel.evidence) && existingEdge.evidenceSnippets.length < 3
            ? [...existingEdge.evidenceSnippets, rel.evidence]
            : existingEdge.evidenceSnippets;
        edges[edgeId] = {
          ...existingEdge,
          confidence: Math.max(existingEdge.confidence, rel.confidence ?? 0.8),
          evidenceSnippets: snippets,
          lastSeenStep: stepIndex,
          provenanceSteps: existingEdge.provenanceSteps.includes(stepIndex)
            ? existingEdge.provenanceSteps
            : [...existingEdge.provenanceSteps, stepIndex],
          weight: existingEdge.weight + 1,
        };
        updatedEdgeIds.add(edgeId);
      } else {
        edges[edgeId] = {
          id: edgeId,
          sourceId,
          targetId,
          predicate: predName,
          confidence: rel.confidence ?? 0.82,
          evidenceSnippets: rel.evidence ? [rel.evidence] : [],
          firstSeenStep: stepIndex,
          lastSeenStep: stepIndex,
          provenanceSteps: [stepIndex],
          weight: 1,
        };
        addedEdgeIds.add(edgeId);
      }

      const domainClass = nodes[sourceId].className;
      const rangeClass = nodes[targetId].className;
      const existingPred = predicates[predName];
      if (existingPred) {
        predicates[predName] = {
          ...existingPred,
          domainClasses: existingPred.domainClasses.includes(domainClass)
            ? existingPred.domainClasses
            : [...existingPred.domainClasses, domainClass],
          rangeClasses: existingPred.rangeClasses.includes(rangeClass)
            ? existingPred.rangeClasses
            : [...existingPred.rangeClasses, rangeClass],
          usageCount: existingPred.usageCount + 1,
        };
      } else {
        const inv = rel.inversePredicate ? canonicalizeKey(rel.inversePredicate) : '';
        predicates[predName] = {
          name: predName,
          domainClasses: [domainClass],
          rangeClasses: [rangeClass],
          description:
            rel.predicateDescription ||
            `Connects ${domainClass} to ${rangeClass} via '${predName.replace(/_/g, ' ')}'.`,
          ...(inv ? { inverseName: inv } : {}),
          usageCount: 1,
          firstSeenStep: stepIndex,
        };
        addedPredicateNames.add(predName);
      }
    }

    deltas.push(delta);
    if (deltas.length > maxStoredDeltas) {
      deltas.splice(0, deltas.length - maxStoredDeltas);
    }
    processedCount += 1;
    highlights = {
      stepIndex,
      addedNodeIds: Array.from(addedNodeIds),
      updatedNodeIds: Array.from(updatedNodeIds).filter((id) => !addedNodeIds.has(id)),
      addedEdgeIds: Array.from(addedEdgeIds),
      updatedEdgeIds: Array.from(updatedEdgeIds).filter((id) => !addedEdgeIds.has(id)),
      addedClassNames: Array.from(addedClassNames),
      addedPredicateNames: Array.from(addedPredicateNames),
    };
  }

  return {
    nodes,
    edges,
    classes: recomputeClassInstanceCounts(classes, nodes),
    predicates,
    deltas,
    processedCount,
    highlights,
  };
}

export function replayPipelineUpTo(
  messages: ThreadMessage[],
  deltas: ExtractionDelta[],
  stepCount: number
): PipelineState {
  let state = createEmptyPipelineState();
  const limit = Math.min(stepCount, deltas.length);
  for (let i = 0; i < limit; i++) {
    const delta = deltas[i];
    const msg = messages[delta.stepIndex];
    state = applyExtractionDelta(state, delta, msg);
  }
  return state;
}

export function mergeNodesInState(
  state: PipelineState,
  sourceNodeId: string,
  targetNodeId: string
): PipelineState {
  if (sourceNodeId === targetNodeId) return state;
  const source = state.nodes[sourceNodeId];
  const target = state.nodes[targetNodeId];
  if (!source || !target) return state;

  const nextNodes: Record<string, EntityNode> = { ...state.nodes };
  delete nextNodes[sourceNodeId];

  nextNodes[targetNodeId] = {
    ...target,
    aliases: Array.from(
      new Set([...target.aliases, source.label, ...source.aliases].filter((a) => a !== target.label))
    ),
    properties: { ...source.properties, ...target.properties },
    firstSeenStep: Math.min(target.firstSeenStep, source.firstSeenStep),
    lastSeenStep: Math.max(target.lastSeenStep, source.lastSeenStep),
    mentionCount: target.mentionCount + source.mentionCount,
    provenanceSteps: Array.from(new Set([...target.provenanceSteps, ...source.provenanceSteps])).sort(
      (a, b) => a - b
    ),
  };

  const nextEdges: Record<string, RelationEdge> = {};
  for (const edge of Object.values(state.edges)) {
    const newSource = edge.sourceId === sourceNodeId ? targetNodeId : edge.sourceId;
    const newTarget = edge.targetId === sourceNodeId ? targetNodeId : edge.targetId;
    if (newSource === newTarget) continue;

    const newEdgeId = `edge_${newSource}__${edge.predicate}__${newTarget}`;
    const existing = nextEdges[newEdgeId];
    if (existing) {
      nextEdges[newEdgeId] = {
        ...existing,
        confidence: Math.max(existing.confidence, edge.confidence),
        evidenceSnippets: Array.from(new Set([...existing.evidenceSnippets, ...edge.evidenceSnippets])),
        weight: existing.weight + edge.weight,
        provenanceSteps: Array.from(
          new Set([...existing.provenanceSteps, ...edge.provenanceSteps])
        ).sort((a, b) => a - b),
      };
    } else {
      nextEdges[newEdgeId] = {
        ...edge,
        id: newEdgeId,
        sourceId: newSource,
        targetId: newTarget,
      };
    }
  }

  return {
    ...state,
    nodes: nextNodes,
    edges: nextEdges,
    classes: recomputeClassInstanceCounts(state.classes, nextNodes),
  };
}

export function reclassifyNodeInState(
  state: PipelineState,
  nodeId: string,
  newClassName: string
): PipelineState {
  const node = state.nodes[nodeId];
  const cleanClass = newClassName.trim();
  if (!node || !cleanClass) return state;

  const { nextClasses } = ensureOntologyClass(
    state.classes,
    cleanClass,
    node.firstSeenStep,
    undefined,
    undefined,
    Object.keys(node.properties)
  );

  const nextNodes: Record<string, EntityNode> = {
    ...state.nodes,
    [nodeId]: {
      ...node,
      className: cleanClass,
    },
  };

  // Recompute predicate domain/range sets from current edges
  const nextPredicates: Record<string, OntologyPredicate> = {};
  for (const [predName, pred] of Object.entries(state.predicates)) {
    nextPredicates[predName] = {
      ...pred,
      domainClasses: [],
      rangeClasses: [],
    };
  }
  for (const edge of Object.values(state.edges)) {
    const pred = nextPredicates[edge.predicate];
    const src = nextNodes[edge.sourceId];
    const tgt = nextNodes[edge.targetId];
    if (pred && src && tgt) {
      if (!pred.domainClasses.includes(src.className)) pred.domainClasses.push(src.className);
      if (!pred.rangeClasses.includes(tgt.className)) pred.rangeClasses.push(tgt.className);
    }
  }

  return {
    ...state,
    nodes: nextNodes,
    classes: recomputeClassInstanceCounts(nextClasses, nextNodes),
    predicates: nextPredicates,
  };
}

function escapeTurtleLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

export function exportOntologyTurtle(state: PipelineState, namespace = 'http://ontothread.local/ns#'): string {
  const lines: string[] = [
    `@prefix ot: <${namespace}> .`,
    `@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .`,
    `@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .`,
    `@prefix owl: <http://www.w3.org/2002/07/owl#> .`,
    ``,
    `# Auto-Built Ontology Classes`,
  ];

  for (const cls of Object.values(state.classes)) {
    const classId = cls.name.replace(/[^A-Za-z0-9_]/g, '_');
    const parentId = cls.parentClass.replace(/[^A-Za-z0-9_]/g, '_');
    lines.push(
      `ot:${classId} a owl:Class ;`,
      `  rdfs:label "${escapeTurtleLiteral(cls.name)}" ;`,
      `  rdfs:subClassOf ot:${parentId} ;`,
      `  rdfs:comment "${escapeTurtleLiteral(cls.description)}" .`,
      ``
    );
  }

  lines.push(`# Auto-Built Object Properties (Predicates)`);
  for (const pred of Object.values(state.predicates)) {
    const predId = pred.name.replace(/[^A-Za-z0-9_]/g, '_');
    lines.push(
      `ot:${predId} a owl:ObjectProperty ;`,
      `  rdfs:label "${escapeTurtleLiteral(pred.name.replace(/_/g, ' '))}" ;`
    );
    if (pred.domainClasses[0]) {
      lines.push(`  rdfs:domain ot:${pred.domainClasses[0].replace(/[^A-Za-z0-9_]/g, '_')} ;`);
    }
    if (pred.rangeClasses[0]) {
      lines.push(`  rdfs:range ot:${pred.rangeClasses[0].replace(/[^A-Za-z0-9_]/g, '_')} ;`);
    }
    lines.push(`  rdfs:comment "${escapeTurtleLiteral(pred.description)}" .`, ``);
  }

  lines.push(`# Extracted Knowledge Graph Instances & Relations`);
  for (const node of Object.values(state.nodes)) {
    const nodeUri = `ot:${node.id}`;
    const clsUri = `ot:${node.className.replace(/[^A-Za-z0-9_]/g, '_')}`;
    const nodeEdges = Object.values(state.edges).filter((e) => e.sourceId === node.id);
    lines.push(`${nodeUri} a ${clsUri} ;`);
    lines.push(`  rdfs:label "${escapeTurtleLiteral(node.label)}"${nodeEdges.length > 0 || Object.keys(node.properties).length > 0 ? ' ;' : ' .'}`);
    const propEntries = Object.entries(node.properties);
    propEntries.forEach(([k, v], idx) => {
      const propUri = `ot:prop_${canonicalizeKey(k)}`;
      const isLast = idx === propEntries.length - 1 && nodeEdges.length === 0;
      lines.push(`  ${propUri} "${escapeTurtleLiteral(v)}"${isLast ? ' .' : ' ;'}`);
    });
    nodeEdges.forEach((edge, idx) => {
      const predUri = `ot:${edge.predicate.replace(/[^A-Za-z0-9_]/g, '_')}`;
      const isLast = idx === nodeEdges.length - 1;
      lines.push(`  ${predUri} ot:${edge.targetId}${isLast ? ' .' : ' ;'}`);
    });
    lines.push(``);
  }

  return lines.join('\n');
}

export function exportOntologyJsonLd(state: PipelineState, namespace = 'http://ontothread.local/ns#'): string {
  const graph: Array<Record<string, unknown>> = [];

  for (const cls of Object.values(state.classes)) {
    graph.push({
      '@id': `ot:${cls.name}`,
      '@type': 'owl:Class',
      'rdfs:label': cls.name,
      'rdfs:subClassOf': `ot:${cls.parentClass}`,
      'rdfs:comment': cls.description,
      attributes: cls.attributes,
      instanceCount: cls.instanceCount,
    });
  }

  for (const pred of Object.values(state.predicates)) {
    graph.push({
      '@id': `ot:${pred.name}`,
      '@type': 'owl:ObjectProperty',
      'rdfs:label': pred.name,
      domainClasses: pred.domainClasses,
      rangeClasses: pred.rangeClasses,
      'rdfs:comment': pred.description,
    });
  }

  for (const node of Object.values(state.nodes)) {
    const outgoing = Object.values(state.edges).filter((e) => e.sourceId === node.id);
    const relMap: Record<string, string[]> = {};
    for (const edge of outgoing) {
      const key = `ot:${edge.predicate}`;
      if (!relMap[key]) relMap[key] = [];
      relMap[key].push(`ot:${edge.targetId}`);
    }
    graph.push({
      '@id': `ot:${node.id}`,
      '@type': `ot:${node.className}`,
      'rdfs:label': node.label,
      aliases: node.aliases,
      properties: node.properties,
      ...relMap,
    });
  }

  return JSON.stringify(
    {
      '@context': {
        ot: namespace,
        rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
        owl: 'http://www.w3.org/2002/07/owl#',
      },
      '@graph': graph,
    },
    null,
    2
  );
}
