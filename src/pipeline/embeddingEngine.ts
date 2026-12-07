import type { EntityNode, OntologyClass, PipelineState, ThreadMessage } from './types';

export type EmbeddingScope = 'nodes' | 'messages';
export type EmbeddingRuntime = 'sprite-vm' | 'gemini-embedding' | 'local-preview';

export interface EmbeddingCorpusItem {
  id: string;
  label: string;
  category: string;
  colorHex: string;
  text: string;
}

export interface ProjectedPoint {
  id: string;
  label: string;
  category: string;
  colorHex: string;
  x: number; // normalized [-1, 1]
  y: number; // normalized [-1, 1]
  norm: number;
}

export interface SimilarityPair {
  sourceId: string;
  sourceLabel: string;
  sourceCategory: string;
  targetId: string;
  targetLabel: string;
  targetCategory: string;
  score: number;
}

export interface QueryMatch {
  id: string;
  label: string;
  category: string;
  colorHex: string;
  score: number;
  snippet: string;
}

export function buildEmbeddingCorpus(
  state: PipelineState,
  messages: ThreadMessage[],
  scope: EmbeddingScope
): EmbeddingCorpusItem[] {
  if (scope === 'messages') {
    return messages.map((m) => ({
      id: m.id,
      label: `#${m.index + 1} ${m.sender}`,
      category: m.role || 'Participant',
      colorHex: '#2563eb',
      text: `${m.sender}${m.role ? ` (${m.role})` : ''}: ${m.text}`,
    }));
  }

  const edges = Object.values(state.edges);
  const classes: Record<string, OntologyClass> = state.classes;

  return Object.values(state.nodes).map((node: EntityNode) => {
    const relatedPredicates = edges
      .filter((e) => e.sourceId === node.id || e.targetId === node.id)
      .map((e) => {
        const otherId = e.sourceId === node.id ? e.targetId : e.sourceId;
        const otherLabel = state.nodes[otherId]?.label ?? otherId;
        return `${e.predicate.replace(/_/g, ' ')} ${otherLabel}`;
      })
      .slice(0, 8);

    const props = Object.entries(node.properties)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');

    const textParts = [
      `${node.label} (${node.className})`,
      node.aliases.length ? `aliases: ${node.aliases.join(', ')}` : '',
      props ? `attributes: ${props}` : '',
      relatedPredicates.length ? `relations: ${relatedPredicates.join('; ')}` : '',
    ].filter(Boolean);

    return {
      id: node.id,
      label: node.label,
      category: node.className,
      colorHex: classes[node.className]?.colorHex ?? '#475569',
      text: textParts.join(' | '),
    };
  });
}

export function computeLocalHashEmbedding(text: string, dims = 128): number[] {
  const vec = new Array<number>(dims).fill(0);
  const normalized = text.toLowerCase().replace(/[^a-z0-9\s_-]+/g, ' ').trim();
  if (!normalized) return vec;

  const tokens = normalized.split(/\s+/).filter(Boolean);
  const features: string[] = [];

  for (const tok of tokens) {
    features.push(`w:${tok}`);
    features.push(`w:${tok}`); // double weight for whole tokens
    if (tok.length >= 3) {
      for (let i = 0; i <= tok.length - 3; i++) {
        features.push(`c:${tok.slice(i, i + 3)}`);
      }
    }
  }
  for (let i = 0; i < tokens.length - 1; i++) {
    features.push(`b:${tokens[i]}_${tokens[i + 1]}`);
  }

  for (const feat of features) {
    let h1 = 2166136261;
    for (let i = 0; i < feat.length; i++) {
      h1 ^= feat.charCodeAt(i);
      h1 = Math.imul(h1, 16777619);
    }
    const idx = (h1 >>> 0) % dims;
    const sign = ((h1 >>> 1) & 1) === 0 ? 1 : -1;
    vec[idx] += sign;
  }

  let mag = 0;
  for (let i = 0; i < dims; i++) mag += vec[i] * vec[i];
  mag = Math.sqrt(mag);
  if (mag > 0) {
    for (let i = 0; i < dims; i++) vec[i] = Number((vec[i] / mag).toFixed(6));
  }
  return vec;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  if (denom === 0) return 0;
  return dot / denom;
}

function powerIterationPrincipalAxis(
  centered: number[][],
  dims: number,
  excludeAxis?: number[]
): number[] {
  const axis = new Array<number>(dims).fill(0);
  for (let d = 0; d < dims; d++) {
    axis[d] = Math.sin(d * 1.618 + (excludeAxis ? 2.3 : 0.7));
  }

  const normalize = (v: number[]) => {
    let norm = 0;
    for (let i = 0; i < v.length; i++) norm += v[i] * v[i];
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < v.length; i++) v[i] /= norm;
  };
  normalize(axis);

  for (let iter = 0; iter < 18; iter++) {
    const next = new Array<number>(dims).fill(0);
    for (const row of centered) {
      let proj = 0;
      for (let d = 0; d < dims; d++) proj += row[d] * axis[d];
      for (let d = 0; d < dims; d++) next[d] += row[d] * proj;
    }

    if (excludeAxis) {
      let overlap = 0;
      for (let d = 0; d < dims; d++) overlap += next[d] * excludeAxis[d];
      for (let d = 0; d < dims; d++) next[d] -= overlap * excludeAxis[d];
    }

    normalize(next);
    for (let d = 0; d < dims; d++) axis[d] = next[d];
  }

  return axis;
}

export function projectVectorsTo2D(
  items: EmbeddingCorpusItem[],
  vectors: number[][]
): ProjectedPoint[] {
  const count = Math.min(items.length, vectors.length);
  if (count === 0) return [];
  const alignedItems = items.slice(0, count);
  const alignedVectors = vectors.slice(0, count);
  const dims = alignedVectors[0]?.length ?? 0;
  if (dims === 0) {
    return alignedItems.map((item) => ({
      id: item.id,
      label: item.label,
      category: item.category,
      colorHex: item.colorHex,
      x: 0,
      y: 0,
      norm: 0,
    }));
  }

  if (count === 1) {
    return [
      {
        id: alignedItems[0].id,
        label: alignedItems[0].label,
        category: alignedItems[0].category,
        colorHex: alignedItems[0].colorHex,
        x: 0,
        y: 0,
        norm: Math.sqrt(alignedVectors[0].reduce((s, v) => s + v * v, 0)),
      },
    ];
  }

  const mean = new Array<number>(dims).fill(0);
  for (const vec of alignedVectors) {
    for (let d = 0; d < dims; d++) mean[d] += vec[d] ?? 0;
  }
  for (let d = 0; d < dims; d++) mean[d] /= count;

  const centered = alignedVectors.map((vec) => vec.map((v, d) => v - mean[d]));
  const pc1 = powerIterationPrincipalAxis(centered, dims);
  const pc2 = powerIterationPrincipalAxis(centered, dims, pc1);

  const rawCoords = centered.map((row) => {
    let x = 0;
    let y = 0;
    for (let d = 0; d < dims; d++) {
      x += row[d] * pc1[d];
      y += row[d] * pc2[d];
    }
    return { x, y };
  });

  const maxAbsX = Math.max(1e-6, ...rawCoords.map((c) => Math.abs(c.x)));
  const maxAbsY = Math.max(1e-6, ...rawCoords.map((c) => Math.abs(c.y)));

  return alignedItems.map((item, idx) => ({
    id: item.id,
    label: item.label,
    category: item.category,
    colorHex: item.colorHex,
    x: Number((rawCoords[idx].x / maxAbsX).toFixed(4)),
    y: Number((rawCoords[idx].y / maxAbsY).toFixed(4)),
    norm: Number(Math.sqrt(alignedVectors[idx].reduce((s, v) => s + v * v, 0)).toFixed(3)),
  }));
}

export function rankTopSimilarPairs(
  items: EmbeddingCorpusItem[],
  vectors: number[][],
  limit = 10
): SimilarityPair[] {
  const pairs: SimilarityPair[] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const score = cosineSimilarity(vectors[i], vectors[j]);
      pairs.push({
        sourceId: items[i].id,
        sourceLabel: items[i].label,
        sourceCategory: items[i].category,
        targetId: items[j].id,
        targetLabel: items[j].label,
        targetCategory: items[j].category,
        score: Number(score.toFixed(4)),
      });
    }
  }
  return pairs.sort((a, b) => b.score - a.score).slice(0, limit);
}

export function rankQueryMatches(
  queryVector: number[],
  items: EmbeddingCorpusItem[],
  vectors: number[][],
  limit = 8
): QueryMatch[] {
  return items
    .map((item, idx) => ({
      id: item.id,
      label: item.label,
      category: item.category,
      colorHex: item.colorHex,
      score: Number(cosineSimilarity(queryVector, vectors[idx]).toFixed(4)),
      snippet: item.text,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
