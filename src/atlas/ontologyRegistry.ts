import type { OntologyEntityTypeSpec, OntologyRelationTypeSpec, OntologyVersionSpec } from './types.ts';

export const DEFAULT_ONTOLOGY_V1: OntologyVersionSpec = {
  version: 'v1.0.0',
  semver: '1.0.0',
  createdAt: '2026-01-01T00:00:00.000Z',
  entityTypes: [
    {
      name: 'Person',
      parentClass: 'Actor',
      colorHex: '#2563EB',
      description: 'Human actor, sender, witness, owner, or stakeholder',
      allowedAttributes: ['role', 'team', 'title'],
    },
    {
      name: 'Organization',
      parentClass: 'Actor',
      colorHex: '#4F46E5',
      description: 'Team, company, department, or institutional body',
      allowedAttributes: ['sector', 'region'],
    },
    {
      name: 'Service',
      parentClass: 'System',
      colorHex: '#0D9488',
      description: 'Application service, API, gateway, or software platform',
      allowedAttributes: ['status', 'version', 'owner', 'region'],
    },
    {
      name: 'Infrastructure',
      parentClass: 'System',
      colorHex: '#0891B2',
      description: 'Database, cache, cluster, queue, or runtime host',
      allowedAttributes: ['status', 'capacity', 'region'],
    },
    {
      name: 'Location',
      parentClass: 'Place',
      colorHex: '#0284C7',
      description: 'Geographic region, datacenter zone, facility, or city',
      allowedAttributes: ['regionCode'],
    },
    {
      name: 'Release',
      parentClass: 'Artifact',
      colorHex: '#D97706',
      description: 'Software release tag or versioned deployment artifact',
      allowedAttributes: ['tag', 'status'],
    },
    {
      name: 'Incident',
      parentClass: 'Event',
      colorHex: '#DC2626',
      description: 'Operational outage, alert, deviation, or failure event',
      allowedAttributes: ['severity', 'latency', 'status'],
    },
    {
      name: 'Artifact',
      parentClass: 'Artifact',
      colorHex: '#7C3AED',
      description: 'Document, ticket, contract, postmortem, or formal record',
      allowedAttributes: ['identifier', 'status', 'amount'],
    },
    {
      name: 'StateValue',
      parentClass: 'Attribute',
      colorHex: '#64748B',
      description: 'Qualitative operational state, metric, or status value',
      allowedAttributes: ['unit', 'polarity'],
    },
    {
      name: 'Entity',
      parentClass: 'Thing',
      colorHex: '#475569',
      description: 'General domain entity fallback',
      allowedAttributes: ['note'],
    },
  ],
  relationTypes: [
    {
      name: 'reported_on',
      domainClasses: ['Person', 'Organization'],
      rangeClasses: ['Service', 'Infrastructure', 'Incident', 'Artifact', 'Release', 'Location', 'Entity'],
      inverseName: 'reported_by',
      description: 'Actor authored an observation or alert about target entity',
    },
    {
      name: 'has_status',
      domainClasses: ['Service', 'Infrastructure', 'Incident', 'Release', 'Artifact', 'System'],
      rangeClasses: ['StateValue', 'Incident', 'Entity'],
      singleValued: true,
      description: 'Temporal operational status or condition of a subject entity',
    },
    {
      name: 'deployed_to',
      domainClasses: ['Release', 'Service', 'Artifact'],
      rangeClasses: ['Service', 'Infrastructure', 'Location', 'Organization'],
      inverseName: 'hosts_release',
      description: 'Version or service rolled out to a target runtime or location',
      mutuallyExclusiveWith: ['rolled_back_from'],
    },
    {
      name: 'rolled_back_to',
      domainClasses: ['Service', 'Release', 'Person', 'Infrastructure'],
      rangeClasses: ['Release', 'Service', 'Infrastructure'],
      description: 'Service reverted back to a prior stable release version',
      singleValued: true,
    },
    {
      name: 'rolled_back_from',
      domainClasses: ['Release', 'Service'],
      rangeClasses: ['Service', 'Infrastructure', 'Location'],
      description: 'Deployment revoked from target runtime',
      mutuallyExclusiveWith: ['deployed_to'],
    },
    {
      name: 'depends_on',
      domainClasses: ['Service', 'Infrastructure', 'Artifact'],
      rangeClasses: ['Service', 'Infrastructure', 'Artifact', 'Location'],
      inverseName: 'depended_on_by',
      description: 'Runtime or structural dependency between entities',
    },
    {
      name: 'caused_by',
      domainClasses: ['Incident', 'Service', 'Infrastructure'],
      rangeClasses: ['Infrastructure', 'Service', 'Release', 'Incident', 'Person', 'Artifact'],
      inverseName: 'root_cause_of',
      description: 'Root-cause attribution for an observed incident',
    },
    {
      name: 'assigned_to',
      domainClasses: ['Incident', 'Artifact', 'Service', 'Infrastructure'],
      rangeClasses: ['Person', 'Organization'],
      inverseName: 'owns_task',
      singleValued: true,
      description: 'Ownership or resolution responsibility for an item',
    },
    {
      name: 'located_in',
      domainClasses: ['Service', 'Infrastructure', 'Person', 'Organization', 'Incident'],
      rangeClasses: ['Location'],
      inverseName: 'contains_entity',
      description: 'Geographic or zone placement',
    },
    {
      name: 'approved',
      domainClasses: ['Person', 'Organization'],
      rangeClasses: ['Artifact', 'Release', 'Service'],
      inverseName: 'approved_by',
      description: 'Formal sign-off or authorization',
      mutuallyExclusiveWith: ['rejected'],
    },
    {
      name: 'rejected',
      domainClasses: ['Person', 'Organization'],
      rangeClasses: ['Artifact', 'Release', 'Service'],
      description: 'Formal rejection or block',
      mutuallyExclusiveWith: ['approved'],
    },
    {
      name: 'mentioned',
      domainClasses: ['Person', 'Organization'],
      rangeClasses: ['Person', 'Organization', 'Service', 'Infrastructure', 'Location', 'Release', 'Incident', 'Artifact', 'StateValue', 'Entity'],
      description: 'Participant referenced target entity in evidence',
    },
    {
      name: 'associated_with',
      domainClasses: ['*'],
      rangeClasses: ['*'],
      description: 'General contextual link established in same evidence entry',
    },
  ],
};

export function getEntityTypeSpec(
  ontology: OntologyVersionSpec,
  className: string
): OntologyEntityTypeSpec | undefined {
  return ontology.entityTypes.find(
    (t) => t.name.toLowerCase() === className.toLowerCase()
  );
}

export function getRelationTypeSpec(
  ontology: OntologyVersionSpec,
  predicate: string
): OntologyRelationTypeSpec | undefined {
  return ontology.relationTypes.find(
    (r) => r.name.toLowerCase() === predicate.toLowerCase()
  );
}

export function isDomainRangeCompatible(
  ontology: OntologyVersionSpec,
  predicate: string,
  sourceClass: string,
  targetClass: string
): { valid: boolean; reason?: string } {
  const rel = getRelationTypeSpec(ontology, predicate);
  if (!rel) {
    return {
      valid: false,
      reason: `Predicate "${predicate}" is not defined in ontology ${ontology.version}.`,
    };
  }

  const srcSpec = getEntityTypeSpec(ontology, sourceClass);
  const tgtSpec = getEntityTypeSpec(ontology, targetClass);
  const srcMatches =
    rel.domainClasses.includes('*') ||
    rel.domainClasses.includes(sourceClass) ||
    (srcSpec ? rel.domainClasses.includes(srcSpec.parentClass) : false);
  const tgtMatches =
    rel.rangeClasses.includes('*') ||
    rel.rangeClasses.includes(targetClass) ||
    (tgtSpec ? rel.rangeClasses.includes(tgtSpec.parentClass) : false);

  if (!srcMatches) {
    return {
      valid: false,
      reason: `Predicate "${predicate}" domain constraint violation: "${sourceClass}" not in [${rel.domainClasses.join(', ')}].`,
    };
  }
  if (!tgtMatches) {
    return {
      valid: false,
      reason: `Predicate "${predicate}" range constraint violation: "${targetClass}" not in [${rel.rangeClasses.join(', ')}].`,
    };
  }
  return { valid: true };
}
