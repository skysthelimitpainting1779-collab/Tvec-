import fs from 'fs';
import path from 'path';
import { Database, type Connection, type ParamValue } from '@relate/relate';
import { buildRelateSyncStatements } from '../pipeline/cypherExporter.ts';
import type { PipelineState } from '../pipeline/types.ts';

export interface RelateDbSummary {
  name: string;
  filename: string;
  sizeBytes: number;
  nodeCount: number;
  relationshipCount: number;
  classCount: number;
}

export interface RelateSyncResponse {
  database: string;
  nodesCreated: number;
  relationshipsCreated: number;
  classesSynced: number;
  predicatesSynced: number;
  bookmark: string | null;
  elapsedMs: number;
}

export interface RelateQueryResponse {
  database: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  counters: Record<string, number>;
  queryType: string;
  elapsedMs: number;
  bookmark: string | null;
  graph: {
    nodes: Array<{ id: string; labels: string[]; properties: Record<string, unknown> }>;
    relationships: Array<{ id: string; type: string; startId: string; endId: string; properties: Record<string, unknown> }>;
  };
}

export interface RelateIntrospectionResponse {
  database: string;
  nodeCount: number;
  relationshipCount: number;
  classes: Array<{ name: string; parentClass: string; instanceCount: number }>;
  relationshipTypes: Array<{ type: string; count: number }>;
  sampleNodes: Array<{ id: string; label: string; className: string; mentionCount: number }>;
}

export function sanitizeRelateDbName(raw?: string): string {
  const cleaned = (raw ?? 'ontothread')
    .toLowerCase()
    .replace(/\.rl$/i, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return cleaned.length >= 2 ? cleaned : 'ontothread';
}

function serializeRelateValue(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (typeof val === 'bigint') {
    return val >= BigInt(Number.MIN_SAFE_INTEGER) && val <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(val)
      : val.toString();
  }
  if (Array.isArray(val)) {
    return val.map(serializeRelateValue);
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (obj.kind === 'node') {
      return {
        kind: 'node',
        elementId: obj.elementId,
        labels: obj.labels,
        properties: serializeRelateValue(obj.properties),
      };
    }
    if (obj.kind === 'relationship') {
      return {
        kind: 'relationship',
        elementId: obj.elementId,
        type: obj.type,
        startElementId: obj.startElementId,
        endElementId: obj.endElementId,
        properties: serializeRelateValue(obj.properties),
      };
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = serializeRelateValue(v);
    }
    return out;
  }
  return val;
}

export class RelateManager {
  private readonly baseDir: string;
  private readonly openDbs = new Map<string, Database>();

  constructor(
    baseDir = process.env.ONTOTHREAD_RELATE_DIR
      ? path.resolve(process.env.ONTOTHREAD_RELATE_DIR)
      : path.resolve(process.cwd(), '.ontothread-relate')
  ) {
    this.baseDir = baseDir;
    fs.mkdirSync(this.baseDir, { recursive: true });
    this.getOrOpenDatabase('ontothread');
  }

  private getDbFilePath(name: string): string {
    const safe = sanitizeRelateDbName(name);
    return path.join(this.baseDir, `${safe}.rl`);
  }

  getOrOpenDatabase(rawName?: string): { name: string; db: Database; filePath: string } {
    const name = sanitizeRelateDbName(rawName);
    const filePath = this.getDbFilePath(name);
    let db = this.openDbs.get(name);
    if (!db) {
      db = Database.open(filePath);
      db.checkpoint();
      this.openDbs.set(name, db);
    }
    return { name, db, filePath };
  }

  private countDbStats(name: string): { nodeCount: number; relationshipCount: number; classCount: number } {
    const { db } = this.getOrOpenDatabase(name);
    const conn = db.connect();
    const nRes = conn.query('MATCH (n) RETURN count(n) AS c');
    const rRes = conn.query('MATCH ()-[r]->() RETURN count(r) AS c');
    const cRes = conn.query('MATCH (c:OntologyClass) RETURN count(c) AS c');
    return {
      nodeCount: Number(nRes.rows[0]?.c ?? 0),
      relationshipCount: Number(rRes.rows[0]?.c ?? 0),
      classCount: Number(cRes.rows[0]?.c ?? 0),
    };
  }

  listDatabases(): RelateDbSummary[] {
    fs.mkdirSync(this.baseDir, { recursive: true });
    const files = fs
      .readdirSync(this.baseDir)
      .filter((f) => f.endsWith('.rl'))
      .sort((a, b) => (a === 'ontothread.rl' ? -1 : b === 'ontothread.rl' ? 1 : a.localeCompare(b)));

    if (files.length === 0) {
      this.getOrOpenDatabase('ontothread');
      return this.listDatabases();
    }

    return files.map((filename) => {
      const name = filename.replace(/\.rl$/i, '');
      const fullPath = path.join(this.baseDir, filename);
      const stat = fs.statSync(fullPath);
      const counts = this.countDbStats(name);
      return {
        name,
        filename,
        sizeBytes: stat.size,
        ...counts,
      };
    });
  }

  createDatabase(rawName: string): RelateDbSummary {
    const safe = sanitizeRelateDbName(rawName);
    const filePath = this.getDbFilePath(safe);
    const alreadyExists = fs.existsSync(filePath) || this.openDbs.has(safe);
    if (alreadyExists) {
      throw new Error(`Relate database "${safe}" already exists.`);
    }
    this.getOrOpenDatabase(safe);
    const stat = fs.statSync(filePath);
    return {
      name: safe,
      filename: `${safe}.rl`,
      sizeBytes: stat.size,
      nodeCount: 0,
      relationshipCount: 0,
      classCount: 0,
    };
  }

  syncState(
    rawName: string,
    state: PipelineState,
    threadTitle: string,
    replaceExisting = true
  ): RelateSyncResponse {
    const t0 = performance.now();
    const { name, db } = this.getOrOpenDatabase(rawName);
    const conn: Connection = db.connect();

    const statements = buildRelateSyncStatements(state, threadTitle);
    let nodesCreated = 0;
    let relationshipsCreated = 0;

    conn.begin();
    try {
      if (replaceExisting) {
        conn.query('MATCH (n) DETACH DELETE n');
      }
      for (const stmt of statements) {
        const res = conn.query(stmt.cypher, stmt.params as Record<string, ParamValue>);
        nodesCreated += res.stats.nodes_created;
        relationshipsCreated += res.stats.relationships_created;
      }
      const bookmark = conn.commit();
      db.checkpoint();
      return {
        database: name,
        nodesCreated,
        relationshipsCreated,
        classesSynced: Object.keys(state.classes).length,
        predicatesSynced: Object.keys(state.predicates).length,
        bookmark,
        elapsedMs: Number((performance.now() - t0).toFixed(2)),
      };
    } catch (err) {
      try {
        conn.rollback();
      } catch {
        // Ignore rollback errors after failed statement
      }
      throw err;
    }
  }

  executeQuery(
    rawName: string,
    cypher: string,
    params: Record<string, ParamValue> = {}
  ): RelateQueryResponse {
    const trimmed = cypher.trim();
    if (!trimmed) {
      throw new Error('Cypher query cannot be empty.');
    }

    const { name, db } = this.getOrOpenDatabase(rawName);
    const conn = db.connect();
    const result = conn.query(trimmed, params);
    const summary = result.consume();
    const g = result.graph();

    const c = summary.counters;
    const mutated =
      c.nodes_created > 0 ||
      c.nodes_deleted > 0 ||
      c.relationships_created > 0 ||
      c.relationships_deleted > 0 ||
      c.properties_set > 0 ||
      c.labels_added > 0 ||
      c.labels_removed > 0;
    if (mutated) {
      db.checkpoint();
    }

    return {
      database: name,
      columns: result.columns,
      rows: result.rows.map((r) => serializeRelateValue(r) as Record<string, unknown>),
      counters: {
        nodes_created: c.nodes_created,
        nodes_deleted: c.nodes_deleted,
        relationships_created: c.relationships_created,
        relationships_deleted: c.relationships_deleted,
        properties_set: c.properties_set,
      },
      queryType: summary.queryType,
      elapsedMs: Number(summary.elapsedMs.toFixed(2)),
      bookmark: summary.bookmark,
      graph: {
        nodes: g.nodes.map((n) => ({
          id: n.elementId,
          labels: n.labels,
          properties: serializeRelateValue(n.properties) as Record<string, unknown>,
        })),
        relationships: g.relationships.map((r) => ({
          id: r.elementId,
          type: r.type,
          startId: r.startElementId,
          endId: r.endElementId,
          properties: serializeRelateValue(r.properties) as Record<string, unknown>,
        })),
      },
    };
  }

  checkpoint(rawName: string): { database: string; sizeBytes: number } {
    const { name, db, filePath } = this.getOrOpenDatabase(rawName);
    db.checkpoint();
    const stat = fs.statSync(filePath);
    return { database: name, sizeBytes: stat.size };
  }

  checkpointAll(): void {
    for (const db of this.openDbs.values()) {
      try {
        db.checkpoint();
      } catch {
        // Best-effort checkpoint during shutdown
      }
    }
  }

  deleteDatabase(rawName: string): { deleted: string } {
    const safe = sanitizeRelateDbName(rawName);
    if (safe === 'ontothread') {
      throw new Error('The default "ontothread.rl" database cannot be deleted.');
    }
    const filePath = this.getDbFilePath(safe);
    if (!fs.existsSync(filePath) && !this.openDbs.has(safe)) {
      throw new Error(`Relate database "${safe}" does not exist.`);
    }
    this.openDbs.delete(safe);
    for (const entry of fs.readdirSync(this.baseDir)) {
      if (entry === `${safe}.rl` || entry.startsWith(`${safe}.rl.`)) {
        fs.rmSync(path.join(this.baseDir, entry), { force: true });
      }
    }
    return { deleted: safe };
  }

  introspect(rawName: string): RelateIntrospectionResponse {
    const { name, db } = this.getOrOpenDatabase(rawName);
    const conn = db.connect();

    const counts = this.countDbStats(name);
    const classRes = conn.query(
      'MATCH (c:OntologyClass) RETURN c.name AS name, c.parentClass AS parentClass, c.instanceCount AS instanceCount ORDER BY c.instanceCount DESC'
    );
    const relRes = conn.query(
      'MATCH (:Entity)-[r]->(:Entity) RETURN type(r) AS type, count(r) AS count ORDER BY count DESC'
    );
    const nodeRes = conn.query(
      'MATCH (n:Entity) RETURN n.id AS id, n.label AS label, n.className AS className, n.mentionCount AS mentionCount ORDER BY n.mentionCount DESC LIMIT 30'
    );

    return {
      database: name,
      nodeCount: counts.nodeCount,
      relationshipCount: counts.relationshipCount,
      classes: classRes.rows.map((r) => ({
        name: String(r.name ?? ''),
        parentClass: String(r.parentClass ?? 'Thing'),
        instanceCount: Number(r.instanceCount ?? 0),
      })),
      relationshipTypes: relRes.rows.map((r) => ({
        type: String(r.type ?? ''),
        count: Number(r.count ?? 0),
      })),
      sampleNodes: nodeRes.rows.map((r) => ({
        id: String(r.id ?? ''),
        label: String(r.label ?? ''),
        className: String(r.className ?? 'Entity'),
        mentionCount: Number(r.mentionCount ?? 1),
      })),
    };
  }
}
