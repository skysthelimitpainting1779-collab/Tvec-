import { canonicalizeKey, findMatchingNodeId } from './ontologyEngine.ts';
import type {
  ExtractedEntityCandidate,
  ExtractedRelationCandidate,
  ExtractionDelta,
  PipelineState,
  ThreadMessage,
} from './types.ts';

interface PatternRule {
  regex: RegExp;
  className: string;
  parentClass: string;
}

const TOKEN_RULES: PatternRule[] = [
  { regex: /\b(v\d+\.\d+(?:\.\d+)?)\b/g, className: 'Release', parentClass: 'Artifact' },
  {
    regex: /\b(EU-West|EU-East|US-East|US-West|APAC|EMEA|LATAM)\b/g,
    className: 'Location',
    parentClass: 'Place',
  },
  {
    regex: /\b([A-Z][a-zA-Z0-9]+(?:-[A-Z0-9][a-zA-Z0-9]*)+)\b/g,
    className: 'System',
    parentClass: 'System',
  },
  {
    regex: /\b((?:Invoice|Ticket|Case|Order|Project|Protocol|Contract|Batch|Request|Account)-[A-Z0-9-]+|#[A-Z0-9-]{2,})\b/g,
    className: 'Artifact',
    parentClass: 'Artifact',
  },
];

function classifyToken(token: string, contextText: string): { className: string; parentClass: string } {
  const lower = token.toLowerCase();
  const ctx = contextText.toLowerCase();

  if (/^v\d+\.\d+/.test(token)) return { className: 'Release', parentClass: 'Artifact' };
  if (/^(eu-|us-|apac|emea|latam)/i.test(token)) {
    return { className: 'Location', parentClass: 'Place' };
  }
  if (/port|plant|corridor|office|warehouse|store|city|hq/i.test(lower)) {
    return { className: 'Location', parentClass: 'Place' };
  }
  if (/cache|redis|db|vault|kafka|postgres|mysql|cluster|bucket|aws|server|database/i.test(lower)) {
    return { className: 'Infrastructure', parentClass: 'System' };
  }
  if (/api|service|gateway|portal|app|platform|crm|erp|calendar|slack|zoom|teams|notion|figma|github|jira|tiktok|instagram|snapchat|uber|venmo|zelle|paypal/i.test(lower)) {
    return { className: 'Service', parentClass: 'System' };
  }
  if (/deviation|incident|issue|alert|spike|timeout|outage|bug/i.test(lower)) {
    return { className: 'Incident', parentClass: 'Event' };
  }
  if (/biomarker/i.test(lower)) {
    return { className: 'Biomarker', parentClass: 'BiologicalEntity' };
  }
  if (/batch|aliquot|shipment|package/i.test(lower)) {
    return { className: 'Sample', parentClass: 'Material' };
  }
  if (/protocol|term-sheet|agreement|contract|invoice|ticket|case|order|report|dossier|postmortem|pull-request|form|doc|plan/i.test(lower)) {
    return { className: 'Artifact', parentClass: 'Artifact' };
  }
  if (/corp|inc|llc|ltd|team|dept|department|group|legal|finance|accounting|sales|support|committee|agency|bank|clinic|lab|company/i.test(lower)) {
    return { className: 'Organization', parentClass: 'Actor' };
  }
  if (/escrow|account|budget|fund/i.test(lower)) {
    return { className: 'FinancialAccount', parentClass: 'Asset' };
  }
  if (ctx.includes(`${lower} submitted`) || ctx.includes(`${lower} approved`) || ctx.includes(`${lower} reported`)) {
    return { className: 'Organization', parentClass: 'Actor' };
  }
  return { className: 'Entity', parentClass: 'Entity' };
}

const PROPER_NOUN_PAIR_RE = /\b((?:Dr\.\s+)?[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/g;

const NON_ENTITY_PHRASE_START_RE =
  /^(The|This|That|These|Those|What|Why|When|Where|Which|Who|How|If|In|On|At|For|To|From|With|Without|By|About|Before|After|Under|Over|Between|Through|Your|Our|My|His|Her|Their|Its|Most|Many|Some|Every|All|No|Not|Usually|Always|Never|Just|Only|Even|Still|Also|Next|Good|Bad|Real|Fast|Slow|New|Old|Tell|Ask|Get|Make|Build|Built|Do|Does|Did|Can|Could|Should|Would|Will|Like|Explained|Skills|Concurrent|Alert|Confirmed|Submitted|Cleared|Rerouting|Flagged|Verified|Escalated|Approved|Assigned|Great|Open)\b/;

const NON_PERSON_SECOND_WORD_RE =
  /\b(People|Person|Things|Thing|Version|Terms|Comparisons|Comparison|Truth|Line|Achievement|Level|Matters|Proved|Yourself|Hired|Means|Fast|Both|One|This|That|These|Those|You|Your|Usually|Actually)\b/;

const RELATION_PATTERNS: Array<{
  regex: RegExp;
  predicate: string;
  description: string;
}> = [
  { regex: /rolled out to|deployed to/i, predicate: 'deployed_to', description: 'Deployment target relationship' },
  { regex: /shares|shared/i, predicate: 'shares_dependency', description: 'Shared runtime dependency' },
  { regex: /depends on|reads from/i, predicate: 'depends_on', description: 'Service or data dependency' },
  { regex: /rollback.*to|rolled back to/i, predicate: 'rolled_back_to', description: 'Version rollback target' },
  { regex: /assigned to/i, predicate: 'assigned_to', description: 'Task or incident ownership' },
  { regex: /root cause/i, predicate: 'caused_by', description: 'Root cause attribution' },
  { regex: /transferred.*to/i, predicate: 'transferred_to', description: 'Physical or logical transfer destination' },
  { regex: /acquire|bidding on/i, predicate: 'targets_acquisition', description: 'Acquisition or bid target' },
  { regex: /approved|sign off/i, predicate: 'approved', description: 'Formal approval or sign-off' },
  { regex: /submitted/i, predicate: 'submitted', description: 'Document or proposal submission' },
  { regex: /reported/i, predicate: 'reported', description: 'Event or incident reporting' },
  { regex: /governed by/i, predicate: 'governed_by', description: 'Legal or compliance governance' },
];

export function runLocalExtraction(
  message: ThreadMessage,
  currentState: PipelineState
): ExtractionDelta {
  const entities: ExtractedEntityCandidate[] = [];
  const seenNames = new Set<string>();

  const addCandidate = (
    name: string,
    className: string,
    parentClass: string,
    properties: Record<string, string> = {}
  ) => {
    const clean = name.trim();
    if (!clean || seenNames.has(clean.toLowerCase())) return;
    seenNames.add(clean.toLowerCase());

    // Check if matches an existing node to preserve canonical label & class
    const existingId = findMatchingNodeId(currentState.nodes, clean);
    if (existingId) {
      const existing = currentState.nodes[existingId];
      entities.push({
        canonicalName: existing.label,
        className: existing.className,
        aliases: clean !== existing.label ? [clean] : [],
        properties,
        mentionSpan: clean,
      });
      return;
    }

    entities.push({
      canonicalName: clean,
      className,
      parentClass,
      aliases: [],
      properties,
      mentionSpan: clean,
    });
  };

  // 1. Sender as Person
  addCandidate(
    message.sender,
    'Person',
    'Actor',
    message.role ? { role: message.role } : {}
  );

  // 2. Hyphenated / version / structured identifiers
  for (const rule of TOKEN_RULES) {
    rule.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = rule.regex.exec(message.text)) !== null) {
      const token = match[1];
      const inferred = classifyToken(token, message.text);
      addCandidate(token, inferred.className, inferred.parentClass);
    }
  }

  // 3. Multi-word Proper Nouns (organizations, people, systems)
  PROPER_NOUN_PAIR_RE.lastIndex = 0;
  let pnMatch: RegExpExecArray | null;
  while ((pnMatch = PROPER_NOUN_PAIR_RE.exec(message.text)) !== null) {
    const phrase = pnMatch[1];
    // Skip partial matches that immediately lead into a hyphenated identifier (e.g. "Submitted Clearance-Form-22B")
    const afterChar = message.text[pnMatch.index + phrase.length];
    if (afterChar === '-') continue;
    const inferred = classifyToken(phrase, message.text);
    // Skip common sentence-leading Title Case headings/fragments unless explicitly domain-typed (e.g. "Google Calendar", "The Acme Corp")
    if (NON_ENTITY_PHRASE_START_RE.test(phrase)) {
      if (
        inferred.className === 'Entity' ||
        /^(The|This|That|Before|After|In|If|What|Why|When|How|Your|Our)\s+(This|That|You|Your|Simple|Normal|Real|Honest|Bottom|Speed|Money|Security|Complexity|Skill)\b/i.test(
          phrase
        )
      ) {
        continue;
      }
    }
    if (inferred.className === 'Entity' && NON_PERSON_SECOND_WORD_RE.test(phrase)) {
      continue;
    }
    const finalClass =
      inferred.className === 'Entity'
        ? phrase.startsWith('Dr.')
          ? 'Person'
          : /Service|Gateway|Lab|General|Capital|Logistics|Maritime|Committee|Law/i.test(phrase)
            ? 'Organization'
            : 'Person'
        : inferred.className;
    addCandidate(phrase, finalClass, finalClass === 'Person' ? 'Actor' : inferred.parentClass);
  }

  // 4. Metric property attachment (latency, CPU, amount)
  const latencyMatch = message.text.match(/(\d[\d,]*ms)/i);
  const cpuMatch = message.text.match(/(\d{1,3}%)\s*(?:cpu|variance)?/i);
  const moneyMatch = message.text.match(/(\$\d+(?:\.\d+)?[MBK]?)/i);
  if (latencyMatch && entities[1]) {
    entities[1].properties = { ...entities[1].properties, observedLatency: latencyMatch[1] };
  }
  if (cpuMatch && entities[1]) {
    entities[1].properties = { ...entities[1].properties, observedMetric: cpuMatch[1] };
  }
  if (moneyMatch && entities[1]) {
    entities[1].properties = { ...entities[1].properties, amount: moneyMatch[1] };
  }

  // 5. Extract relations between non-sender entities or sender -> entity
  const relations: ExtractedRelationCandidate[] = [];
  const mentionedObjects = entities.slice(1);

  if (mentionedObjects.length >= 2) {
    for (let i = 0; i < mentionedObjects.length - 1; i++) {
      const src = mentionedObjects[i];
      const tgt = mentionedObjects[i + 1];
      let matchedPred = 'associated_with';
      let matchedDesc = 'Contextual co-occurrence in message thread';

      for (const pat of RELATION_PATTERNS) {
        if (pat.regex.test(message.text)) {
          matchedPred = pat.predicate;
          matchedDesc = pat.description;
          break;
        }
      }

      relations.push({
        sourceName: src.canonicalName,
        targetName: tgt.canonicalName,
        predicate: matchedPred,
        predicateDescription: matchedDesc,
        confidence: 0.78,
        evidence: message.text,
      });
    }
  }

  if (mentionedObjects.length >= 1) {
    const firstObj = mentionedObjects[0];
    const senderAction =
      /approved|sign off/i.test(message.text)
        ? 'approved'
        : /submitted/i.test(message.text)
          ? 'submitted'
          : /reported|alert|confirmed/i.test(message.text)
            ? 'reported_on'
            : 'mentioned';

    relations.push({
      sourceName: message.sender,
      targetName: firstObj.canonicalName,
      predicate: canonicalizeKey(senderAction),
      predicateDescription: `Message participant ${senderAction.replace(/_/g, ' ')} target entity`,
      confidence: 0.85,
      evidence: message.text,
    });
  }

  return {
    messageId: message.id,
    stepIndex: message.index,
    engine: 'local',
    summary: `Extracted ${entities.length} entities and ${relations.length} relationships from ${message.sender}'s message.`,
    entities,
    relations,
  };
}
