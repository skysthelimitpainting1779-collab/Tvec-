import type { PipelineState } from './types';

export function sanitizeCypherLabel(raw: string, fallback = 'Entity'): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+/, '');
  if (!cleaned) return fallback;
  return /^[0-9]/.test(cleaned) ? `${fallback}_${cleaned}` : cleaned;
}

export function sanitizeCypherRelType(raw: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return 'RELATED_TO';
  return /^[0-9]/.test(cleaned) ? `REL_${cleaned}` : cleaned;
}

export function escapeCypherBacktick(ident: string): string {
  return `\`${ident.replace(/`/g, '``')}\``;
}

export interface CypherSyncBatchItem {
  cypher: string;
  params: Record<string, string | number | boolean | string[]>;
}

export function buildRelateSyncStatements(
  state: PipelineState,
  threadTitle: string
): CypherSyncBatchItem[] {
  const statements: CypherSyncBatchItem[] = [];

  for (const cls of Object.values(state.classes)) {
    statements.push({
      cypher: `
        CREATE (:OntologyClass {
          name: $name,
          parentClass: $parentClass,
          description: $description,
          instanceCount: $instanceCount,
          attributes: $attributes,
          threadTitle: $threadTitle
        })
      `.trim(),
      params: {
        name: cls.name,
        parentClass: cls.parentClass,
        description: cls.description,
        instanceCount: cls.instanceCount,
        attributes: cls.attributes,
        threadTitle,
      },
    });
  }

  for (const pred of Object.values(state.predicates)) {
    statements.push({
      cypher: `
        CREATE (:OntologyPredicate {
          name: $name,
          relType: $relType,
          description: $description,
          domainClasses: $domainClasses,
          rangeClasses: $rangeClasses,
          usageCount: $usageCount,
          threadTitle: $threadTitle
        })
      `.trim(),
      params: {
        name: pred.name,
        relType: sanitizeCypherRelType(pred.name),
        description: pred.description,
        domainClasses: pred.domainClasses,
        rangeClasses: pred.rangeClasses,
        usageCount: pred.usageCount,
        threadTitle,
      },
    });
  }

  for (const node of Object.values(state.nodes)) {
    const safeClass = sanitizeCypherLabel(node.className, 'Entity');
    const classLabelClause =
      safeClass === 'Entity' ? ':Entity' : `:Entity:${escapeCypherBacktick(safeClass)}`;

    statements.push({
      cypher: `
        CREATE (${classLabelClause} {
          id: $id,
          label: $label,
          className: $className,
          aliases: $aliases,
          propertiesJson: $propertiesJson,
          mentionCount: $mentionCount,
          firstSeenStep: $firstSeenStep,
          lastSeenStep: $lastSeenStep,
          threadTitle: $threadTitle
        })
      `.trim(),
      params: {
        id: node.id,
        label: node.label,
        className: node.className,
        aliases: node.aliases,
        propertiesJson: JSON.stringify(node.properties),
        mentionCount: node.mentionCount,
        firstSeenStep: node.firstSeenStep,
        lastSeenStep: node.lastSeenStep,
        threadTitle,
      },
    });
  }

  for (const edge of Object.values(state.edges)) {
    const relType = sanitizeCypherRelType(edge.predicate);
    statements.push({
      cypher: `
        MATCH (a:Entity {id: $sourceId}), (b:Entity {id: $targetId})
        CREATE (a)-[:${escapeCypherBacktick(relType)} {
          id: $id,
          predicate: $predicate,
          weight: $weight,
          confidence: $confidence,
          evidence: $evidence,
          threadTitle: $threadTitle
        }]->(b)
      `.trim(),
      params: {
        id: edge.id,
        sourceId: edge.sourceId,
        targetId: edge.targetId,
        predicate: edge.predicate,
        weight: edge.weight,
        confidence: edge.confidence,
        evidence: (edge.evidenceSnippets ?? []).slice(0, 2),
        threadTitle,
      },
    });
  }

  return statements;
}

function cypherLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) return `[${val.map(cypherLiteral).join(', ')}]`;
  return JSON.stringify(String(val));
}

export function exportOntologyCypher(state: PipelineState, threadTitle: string): string {
  const lines: string[] = [
    `// OntoThread -> Neo4j Relate Cypher Export`,
    `// Thread: ${threadTitle}`,
    `// Nodes: ${Object.keys(state.nodes).length} | Relationships: ${Object.keys(state.edges).length} | Ontology Classes: ${Object.keys(state.classes).length}`,
    ``,
  ];

  for (const cls of Object.values(state.classes)) {
    lines.push(
      `CREATE (:OntologyClass {name: ${cypherLiteral(cls.name)}, parentClass: ${cypherLiteral(cls.parentClass)}, instanceCount: ${cls.instanceCount}, attributes: ${cypherLiteral(cls.attributes)}});`
    );
  }

  if (Object.keys(state.classes).length > 0) lines.push('');

  for (const node of Object.values(state.nodes)) {
    const safeClass = sanitizeCypherLabel(node.className, 'Entity');
    const labels = safeClass === 'Entity' ? ':Entity' : `:Entity:${escapeCypherBacktick(safeClass)}`;
    lines.push(
      `CREATE (${labels} {id: ${cypherLiteral(node.id)}, label: ${cypherLiteral(node.label)}, className: ${cypherLiteral(node.className)}, aliases: ${cypherLiteral(node.aliases)}, mentionCount: ${node.mentionCount}});`
    );
  }

  if (Object.keys(state.edges).length > 0) lines.push('');

  for (const edge of Object.values(state.edges)) {
    const relType = sanitizeCypherRelType(edge.predicate);
    lines.push(
      `MATCH (a:Entity {id: ${cypherLiteral(edge.sourceId)}}), (b:Entity {id: ${cypherLiteral(edge.targetId)}}) CREATE (a)-[:${escapeCypherBacktick(relType)} {predicate: ${cypherLiteral(edge.predicate)}, weight: ${edge.weight}, confidence: ${edge.confidence}}]->(b);`
    );
  }

  return lines.join('\n');
}
