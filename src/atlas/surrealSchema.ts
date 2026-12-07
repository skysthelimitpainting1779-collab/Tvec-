import path from 'path';
import fs from 'fs';
import { Surreal } from 'surrealdb';
import { createNodeEngines } from '@surrealdb/node';

export const ATLAS_SURREAL_DDL = `
-- 1. Ledger Metadata & Failure Recovery Journal
DEFINE TABLE IF NOT EXISTS atlas_ledger_meta SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON atlas_ledger_meta TYPE string;
DEFINE FIELD IF NOT EXISTS schema_version ON atlas_ledger_meta TYPE int;
DEFINE FIELD IF NOT EXISTS ontology_version ON atlas_ledger_meta TYPE string;
DEFINE FIELD IF NOT EXISTS virtual_clock_seq ON atlas_ledger_meta TYPE int;
DEFINE FIELD IF NOT EXISTS last_committed_message_seq ON atlas_ledger_meta TYPE int;
DEFINE FIELD IF NOT EXISTS tx_journal_status ON atlas_ledger_meta TYPE string;
DEFINE FIELD IF NOT EXISTS active_tx_id ON atlas_ledger_meta TYPE option<string>;
DEFINE FIELD IF NOT EXISTS updated_at ON atlas_ledger_meta TYPE string;
DEFINE INDEX IF NOT EXISTS idx_meta_ws ON atlas_ledger_meta FIELDS workspace_id UNIQUE;

-- 2. Versioned Ontology Registry
DEFINE TABLE IF NOT EXISTS ontology_version SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON ontology_version TYPE string;
DEFINE FIELD IF NOT EXISTS version ON ontology_version TYPE string;
DEFINE FIELD IF NOT EXISTS semver ON ontology_version TYPE string;
DEFINE FIELD IF NOT EXISTS entity_types ON ontology_version TYPE array<object> FLEXIBLE;
DEFINE FIELD IF NOT EXISTS relation_types ON ontology_version TYPE array<object> FLEXIBLE;
DEFINE FIELD IF NOT EXISTS created_at ON ontology_version TYPE string;
DEFINE INDEX IF NOT EXISTS idx_onto_ver ON ontology_version FIELDS workspace_id, version UNIQUE;

-- 3. Perspectives (Isolated Subjective / Account Namespaces)
DEFINE TABLE IF NOT EXISTS perspective SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON perspective TYPE string;
DEFINE FIELD IF NOT EXISTS perspective_id ON perspective TYPE string;
DEFINE FIELD IF NOT EXISTS label ON perspective TYPE string;
DEFINE FIELD IF NOT EXISTS kind ON perspective TYPE string;
DEFINE FIELD IF NOT EXISTS isolation_mode ON perspective TYPE string;
DEFINE FIELD IF NOT EXISTS created_at ON perspective TYPE string;
DEFINE INDEX IF NOT EXISTS idx_persp_ws ON perspective FIELDS workspace_id, perspective_id UNIQUE;

-- 4. Immutable Source Evidence Ledger (Append-Only; Engine-Enforced Guard)
DEFINE TABLE IF NOT EXISTS evidence_entry SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON evidence_entry TYPE string;
DEFINE FIELD IF NOT EXISTS message_id ON evidence_entry TYPE string;
DEFINE FIELD IF NOT EXISTS seq ON evidence_entry TYPE int;
DEFINE FIELD IF NOT EXISTS sender ON evidence_entry TYPE string;
DEFINE FIELD IF NOT EXISTS role ON evidence_entry TYPE option<string>;
DEFINE FIELD IF NOT EXISTS timestamp_label ON evidence_entry TYPE string;
DEFINE FIELD IF NOT EXISTS raw_text ON evidence_entry TYPE string;
DEFINE FIELD IF NOT EXISTS sha256 ON evidence_entry TYPE string;
DEFINE FIELD IF NOT EXISTS perspective_id ON evidence_entry TYPE string;
DEFINE FIELD IF NOT EXISTS thread_id ON evidence_entry TYPE string;
DEFINE FIELD IF NOT EXISTS immutable ON evidence_entry TYPE bool DEFAULT true;
DEFINE FIELD IF NOT EXISTS created_at ON evidence_entry TYPE string;
DEFINE INDEX IF NOT EXISTS idx_ev_seq ON evidence_entry FIELDS workspace_id, seq UNIQUE;
DEFINE INDEX IF NOT EXISTS idx_ev_msg ON evidence_entry FIELDS workspace_id, message_id UNIQUE;
DEFINE EVENT IF NOT EXISTS immutable_guard ON TABLE evidence_entry WHEN $event = 'UPDATE' OR $event = 'DELETE' THEN {
  THROW 'evidence_entry is immutable in ATLAS analytical ledger';
};

-- 5. Exact, Overlapping, Color-Coded Semantic Annotations
DEFINE TABLE IF NOT EXISTS annotation SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON annotation TYPE string;
DEFINE FIELD IF NOT EXISTS annotation_id ON annotation TYPE string;
DEFINE FIELD IF NOT EXISTS evidence_seq ON annotation TYPE int;
DEFINE FIELD IF NOT EXISTS message_id ON annotation TYPE string;
DEFINE FIELD IF NOT EXISTS perspective_id ON annotation TYPE string;
DEFINE FIELD IF NOT EXISTS ontology_version ON annotation TYPE string;
DEFINE FIELD IF NOT EXISTS start_offset ON annotation TYPE int;
DEFINE FIELD IF NOT EXISTS end_offset ON annotation TYPE int;
DEFINE FIELD IF NOT EXISTS exact_span ON annotation TYPE string;
DEFINE FIELD IF NOT EXISTS entity_type ON annotation TYPE string;
DEFINE FIELD IF NOT EXISTS color_hex ON annotation TYPE string;
DEFINE FIELD IF NOT EXISTS canonical_hint ON annotation TYPE string;
DEFINE FIELD IF NOT EXISTS confidence ON annotation TYPE float;
DEFINE FIELD IF NOT EXISTS uncertainty ON annotation TYPE float;
DEFINE FIELD IF NOT EXISTS overlapping_with ON annotation TYPE array<string>;
DEFINE FIELD IF NOT EXISTS status ON annotation TYPE string;
DEFINE FIELD IF NOT EXISTS created_at ON annotation TYPE string;
DEFINE INDEX IF NOT EXISTS idx_ann_ws_id ON annotation FIELDS workspace_id, annotation_id UNIQUE;
DEFINE INDEX IF NOT EXISTS idx_ann_seq ON annotation FIELDS workspace_id, perspective_id, evidence_seq;

-- 6. Stable Semantic Entities (Perspective-Scoped)
DEFINE TABLE IF NOT EXISTS semantic_entity SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON semantic_entity TYPE string;
DEFINE FIELD IF NOT EXISTS entity_id ON semantic_entity TYPE string;
DEFINE FIELD IF NOT EXISTS perspective_id ON semantic_entity TYPE string;
DEFINE FIELD IF NOT EXISTS canonical_name ON semantic_entity TYPE string;
DEFINE FIELD IF NOT EXISTS entity_type ON semantic_entity TYPE string;
DEFINE FIELD IF NOT EXISTS parent_type ON semantic_entity TYPE string;
DEFINE FIELD IF NOT EXISTS ontology_version ON semantic_entity TYPE string;
DEFINE FIELD IF NOT EXISTS aliases ON semantic_entity TYPE array<string>;
DEFINE FIELD IF NOT EXISTS attributes ON semantic_entity TYPE object FLEXIBLE;
DEFINE FIELD IF NOT EXISTS confidence ON semantic_entity TYPE float;
DEFINE FIELD IF NOT EXISTS uncertainty ON semantic_entity TYPE float;
DEFINE FIELD IF NOT EXISTS first_seen_seq ON semantic_entity TYPE int;
DEFINE FIELD IF NOT EXISTS last_seen_seq ON semantic_entity TYPE int;
DEFINE FIELD IF NOT EXISTS mention_count ON semantic_entity TYPE int;
DEFINE FIELD IF NOT EXISTS status ON semantic_entity TYPE string;
DEFINE FIELD IF NOT EXISTS merged_into ON semantic_entity TYPE option<string>;
DEFINE INDEX IF NOT EXISTS idx_ent_ws_id ON semantic_entity FIELDS workspace_id, entity_id UNIQUE;
DEFINE INDEX IF NOT EXISTS idx_ent_persp ON semantic_entity FIELDS workspace_id, perspective_id, first_seen_seq;

-- 7. Versioned Attributed Propositions (Never Overwritten Silently)
DEFINE TABLE IF NOT EXISTS proposition SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON proposition TYPE string;
DEFINE FIELD IF NOT EXISTS prop_id ON proposition TYPE string;
DEFINE FIELD IF NOT EXISTS perspective_id ON proposition TYPE string;
DEFINE FIELD IF NOT EXISTS subject_entity_id ON proposition TYPE string;
DEFINE FIELD IF NOT EXISTS predicate ON proposition TYPE string;
DEFINE FIELD IF NOT EXISTS object_entity_id ON proposition TYPE option<string>;
DEFINE FIELD IF NOT EXISTS object_literal ON proposition TYPE option<string>;
DEFINE FIELD IF NOT EXISTS claim_key ON proposition TYPE string;
DEFINE FIELD IF NOT EXISTS claim_text ON proposition TYPE string;
DEFINE FIELD IF NOT EXISTS polarity ON proposition TYPE string;
DEFINE FIELD IF NOT EXISTS confidence ON proposition TYPE float;
DEFINE FIELD IF NOT EXISTS uncertainty ON proposition TYPE float;
DEFINE FIELD IF NOT EXISTS evidence_seq ON proposition TYPE int;
DEFINE FIELD IF NOT EXISTS evidence_sha256 ON proposition TYPE string;
DEFINE FIELD IF NOT EXISTS valid_from_seq ON proposition TYPE int;
DEFINE FIELD IF NOT EXISTS valid_to_seq ON proposition TYPE option<int>;
DEFINE FIELD IF NOT EXISTS ontology_version ON proposition TYPE string;
DEFINE FIELD IF NOT EXISTS interpretation_version ON proposition TYPE int;
DEFINE FIELD IF NOT EXISTS status ON proposition TYPE string;
DEFINE FIELD IF NOT EXISTS superseded_by ON proposition TYPE option<string>;
DEFINE FIELD IF NOT EXISTS supersedes ON proposition TYPE option<string>;
DEFINE FIELD IF NOT EXISTS depends_on_props ON proposition TYPE array<string>;
DEFINE FIELD IF NOT EXISTS derived_from_annotations ON proposition TYPE array<string>;
DEFINE FIELD IF NOT EXISTS created_at ON proposition TYPE string;
DEFINE INDEX IF NOT EXISTS idx_prop_id ON proposition FIELDS workspace_id, prop_id UNIQUE;
DEFINE INDEX IF NOT EXISTS idx_prop_claim ON proposition FIELDS workspace_id, claim_key;

-- 8. Typed Graph Relations (Authoritative SurrealDB Graph Edges)
DEFINE TABLE IF NOT EXISTS relates_to TYPE RELATION IN semantic_entity OUT semantic_entity SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON relates_to TYPE string;
DEFINE FIELD IF NOT EXISTS edge_id ON relates_to TYPE string;
DEFINE FIELD IF NOT EXISTS perspective_id ON relates_to TYPE string;
DEFINE FIELD IF NOT EXISTS source_entity_id ON relates_to TYPE string;
DEFINE FIELD IF NOT EXISTS target_entity_id ON relates_to TYPE string;
DEFINE FIELD IF NOT EXISTS predicate ON relates_to TYPE string;
DEFINE FIELD IF NOT EXISTS prop_id ON relates_to TYPE string;
DEFINE FIELD IF NOT EXISTS evidence_seq ON relates_to TYPE int;
DEFINE FIELD IF NOT EXISTS valid_from_seq ON relates_to TYPE int;
DEFINE FIELD IF NOT EXISTS valid_to_seq ON relates_to TYPE option<int>;
DEFINE FIELD IF NOT EXISTS weight ON relates_to TYPE int;
DEFINE FIELD IF NOT EXISTS confidence ON relates_to TYPE float;
DEFINE FIELD IF NOT EXISTS uncertainty ON relates_to TYPE float;
DEFINE FIELD IF NOT EXISTS status ON relates_to TYPE string;
DEFINE FIELD IF NOT EXISTS ontology_version ON relates_to TYPE string;
DEFINE INDEX IF NOT EXISTS idx_rel_edge ON relates_to FIELDS workspace_id, edge_id UNIQUE;

DEFINE TABLE IF NOT EXISTS evidenced_by TYPE RELATION IN proposition OUT evidence_entry SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON evidenced_by TYPE string;
DEFINE FIELD IF NOT EXISTS evidence_seq ON evidenced_by TYPE int;

DEFINE TABLE IF NOT EXISTS supersedes_rel TYPE RELATION IN proposition OUT proposition SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON supersedes_rel TYPE string;
DEFINE FIELD IF NOT EXISTS seq ON supersedes_rel TYPE int;

DEFINE TABLE IF NOT EXISTS depends_on_rel TYPE RELATION IN proposition OUT proposition SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON depends_on_rel TYPE string;
DEFINE FIELD IF NOT EXISTS seq ON depends_on_rel TYPE int;

DEFINE TABLE IF NOT EXISTS contradicts_rel TYPE RELATION IN proposition OUT proposition SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON contradicts_rel TYPE string;
DEFINE FIELD IF NOT EXISTS seq ON contradicts_rel TYPE int;
DEFINE FIELD IF NOT EXISTS conflict_id ON contradicts_rel TYPE string;

-- 9. Mutation Decisions & Conflict Resolution Registry
DEFINE TABLE IF NOT EXISTS decision_record SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS proposal_id ON decision_record TYPE string;
DEFINE FIELD IF NOT EXISTS workspace_id ON decision_record TYPE string;
DEFINE FIELD IF NOT EXISTS perspective_id ON decision_record TYPE string;
DEFINE FIELD IF NOT EXISTS evidence_seq ON decision_record TYPE int;
DEFINE FIELD IF NOT EXISTS ontology_version ON decision_record TYPE string;
DEFINE FIELD IF NOT EXISTS state_version ON decision_record TYPE int;
DEFINE FIELD IF NOT EXISTS decision ON decision_record TYPE string;
DEFINE FIELD IF NOT EXISTS decision_reason ON decision_record TYPE string;
DEFINE FIELD IF NOT EXISTS validator_report ON decision_record TYPE object FLEXIBLE;
DEFINE FIELD IF NOT EXISTS decided_at_seq ON decision_record TYPE int;
DEFINE FIELD IF NOT EXISTS created_at ON decision_record TYPE string;
DEFINE INDEX IF NOT EXISTS idx_dec_prop ON decision_record FIELDS workspace_id, proposal_id UNIQUE;

DEFINE TABLE IF NOT EXISTS conflict_case SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS conflict_id ON conflict_case TYPE string;
DEFINE FIELD IF NOT EXISTS workspace_id ON conflict_case TYPE string;
DEFINE FIELD IF NOT EXISTS perspective_id ON conflict_case TYPE string;
DEFINE FIELD IF NOT EXISTS claim_key ON conflict_case TYPE string;
DEFINE FIELD IF NOT EXISTS prop_a_id ON conflict_case TYPE string;
DEFINE FIELD IF NOT EXISTS prop_b_id ON conflict_case TYPE string;
DEFINE FIELD IF NOT EXISTS reason ON conflict_case TYPE string;
DEFINE FIELD IF NOT EXISTS detected_at_seq ON conflict_case TYPE int;
DEFINE FIELD IF NOT EXISTS status ON conflict_case TYPE string;
DEFINE FIELD IF NOT EXISTS resolution_note ON conflict_case TYPE option<string>;
DEFINE FIELD IF NOT EXISTS resolved_at_seq ON conflict_case TYPE option<int>;
DEFINE INDEX IF NOT EXISTS idx_conf_id ON conflict_case FIELDS workspace_id, conflict_id UNIQUE;

-- 10. Incremental Relationship Wiki Snapshots (Temporal-Keyed)
DEFINE TABLE IF NOT EXISTS wiki_page SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS workspace_id ON wiki_page TYPE string;
DEFINE FIELD IF NOT EXISTS page_key ON wiki_page TYPE string;
DEFINE FIELD IF NOT EXISTS entity_id ON wiki_page TYPE string;
DEFINE FIELD IF NOT EXISTS entity_label ON wiki_page TYPE string;
DEFINE FIELD IF NOT EXISTS entity_type ON wiki_page TYPE string;
DEFINE FIELD IF NOT EXISTS perspective_id ON wiki_page TYPE string;
DEFINE FIELD IF NOT EXISTS compiled_at_seq ON wiki_page TYPE int;
DEFINE FIELD IF NOT EXISTS summary_markdown ON wiki_page TYPE string;
DEFINE FIELD IF NOT EXISTS active_facts ON wiki_page TYPE array<object> FLEXIBLE;
DEFINE FIELD IF NOT EXISTS historical_revisions ON wiki_page TYPE array<object> FLEXIBLE;
DEFINE FIELD IF NOT EXISTS open_conflicts ON wiki_page TYPE array<object> FLEXIBLE;
DEFINE FIELD IF NOT EXISTS uncertainty_notes ON wiki_page TYPE array<string>;
DEFINE FIELD IF NOT EXISTS evidence_citations ON wiki_page TYPE array<int>;
DEFINE INDEX IF NOT EXISTS idx_wiki_key ON wiki_page FIELDS workspace_id, page_key UNIQUE;

-- 11. Failure-Recovery Transaction Journal
DEFINE TABLE IF NOT EXISTS tx_journal SCHEMAFULL;
DEFINE FIELD IF NOT EXISTS tx_id ON tx_journal TYPE string;
DEFINE FIELD IF NOT EXISTS workspace_id ON tx_journal TYPE string;
DEFINE FIELD IF NOT EXISTS seq ON tx_journal TYPE int;
DEFINE FIELD IF NOT EXISTS phase ON tx_journal TYPE string;
DEFINE FIELD IF NOT EXISTS payload_sha256 ON tx_journal TYPE string;
DEFINE FIELD IF NOT EXISTS error_note ON tx_journal TYPE option<string>;
DEFINE FIELD IF NOT EXISTS started_at ON tx_journal TYPE string;
DEFINE FIELD IF NOT EXISTS completed_at ON tx_journal TYPE option<string>;
DEFINE INDEX IF NOT EXISTS idx_tx_id ON tx_journal FIELDS workspace_id, tx_id UNIQUE;
`;

export type SurrealAuthLevel = 'root' | 'namespace' | 'database';

export interface SurrealConnectionOptions {
  endpoint?: string;
  namespace?: string;
  database?: string;
  dataDir?: string;
  token?: string;
  username?: string;
  password?: string;
  authLevel?: SurrealAuthLevel;
}

export interface ResolvedSurrealConnectionPlan {
  endpoint: string;
  namespace: string;
  database: string;
  mode: 'memory' | 'surrealkv' | 'remote';
  displayTarget: string;
  authMode: 'none' | 'token' | 'credentials';
  authLevel?: SurrealAuthLevel;
}

function cleanEnvValue(value: string | undefined, placeholder: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed === placeholder) return undefined;
  return trimmed;
}

export function resolveSurrealConnectionPlan(
  opts: SurrealConnectionOptions = {}
): ResolvedSurrealConnectionPlan {
  const namespace =
    opts.namespace?.trim() ||
    cleanEnvValue(process.env.SURREALDB_NAMESPACE, 'MY_SURREALDB_NAMESPACE') ||
    'atlas';
  const database =
    opts.database?.trim() ||
    cleanEnvValue(process.env.SURREALDB_DATABASE, 'MY_SURREALDB_DATABASE') ||
    'metagraph';
  const envEndpoint = cleanEnvValue(process.env.SURREALDB_URL, 'MY_SURREALDB_URL');

  let endpoint = opts.endpoint?.trim();
  if (!endpoint) {
    if (envEndpoint) {
      endpoint = envEndpoint;
    } else {
      const dir = opts.dataDir
        ? path.resolve(opts.dataDir)
        : path.resolve(process.cwd(), '.ontothread-surrealdb');
      fs.mkdirSync(dir, { recursive: true });
      endpoint = `surrealkv://${dir}`;
    }
  }

  let mode: ResolvedSurrealConnectionPlan['mode'] = 'remote';
  let displayTarget = endpoint;
  if (endpoint.startsWith('mem://')) {
    mode = 'memory';
    displayTarget = 'mem://';
  } else if (endpoint.startsWith('surrealkv://')) {
    mode = 'surrealkv';
    displayTarget = '.ontothread-surrealdb';
  } else {
    try {
      const parsed = new URL(endpoint);
      displayTarget = `${parsed.protocol}//${parsed.host}`;
    } catch {
      displayTarget = 'remote-surrealdb';
    }
  }

  const token = opts.token?.trim() || cleanEnvValue(process.env.SURREALDB_TOKEN, 'MY_SURREALDB_TOKEN');
  const username =
    opts.username?.trim() || cleanEnvValue(process.env.SURREALDB_USER, 'MY_SURREALDB_USER');
  const password =
    opts.password?.trim() || cleanEnvValue(process.env.SURREALDB_PASS, 'MY_SURREALDB_PASS');
  const rawLevel =
    opts.authLevel ?? (process.env.SURREALDB_AUTH_LEVEL?.trim().toLowerCase() as SurrealAuthLevel | undefined);
  const authLevel: SurrealAuthLevel | undefined =
    rawLevel === 'root' || rawLevel === 'namespace' || rawLevel === 'database' ? rawLevel : undefined;

  return {
    endpoint,
    namespace,
    database,
    mode,
    displayTarget,
    authMode: token ? 'token' : username && password ? 'credentials' : 'none',
    authLevel,
  };
}

export async function connectAtlasSurreal(
  opts: SurrealConnectionOptions = {}
): Promise<Surreal> {
  const plan = resolveSurrealConnectionPlan(opts);
  const token = opts.token?.trim() || cleanEnvValue(process.env.SURREALDB_TOKEN, 'MY_SURREALDB_TOKEN');
  const username =
    opts.username?.trim() || cleanEnvValue(process.env.SURREALDB_USER, 'MY_SURREALDB_USER');
  const password =
    opts.password?.trim() || cleanEnvValue(process.env.SURREALDB_PASS, 'MY_SURREALDB_PASS');

  const connectWithAuth = async (
    authentication?:
      | string
      | { username: string; password: string }
      | { namespace: string; username: string; password: string }
      | { namespace: string; database: string; username: string; password: string }
  ): Promise<Surreal> => {
    const db = new Surreal({ engines: createNodeEngines() });
    try {
      await db.connect(plan.endpoint, {
        namespace: plan.namespace,
        database: plan.database,
        ...(authentication ? { authentication } : {}),
      });
      await db.use({ namespace: plan.namespace, database: plan.database });
      await db.query(ATLAS_SURREAL_DDL).collect();
      return db;
    } catch (err) {
      await db.close().catch(() => undefined);
      throw err;
    }
  };

  if (token) {
    return connectWithAuth(token);
  }

  if (username && password) {
    if (plan.authLevel === 'database') {
      return connectWithAuth({
        namespace: plan.namespace,
        database: plan.database,
        username,
        password,
      });
    }
    if (plan.authLevel === 'namespace') {
      return connectWithAuth({
        namespace: plan.namespace,
        username,
        password,
      });
    }
    if (plan.authLevel === 'root') {
      return connectWithAuth({ username, password });
    }

    // Try root -> namespace -> database automatically when auth level isn't pinned
    const candidates = [
      { username, password },
      { namespace: plan.namespace, username, password },
      { namespace: plan.namespace, database: plan.database, username, password },
    ];
    let lastErr: unknown;
    for (const candidate of candidates) {
      try {
        return await connectWithAuth(candidate);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('SurrealDB authentication failed.');
  }

  return connectWithAuth();
}
