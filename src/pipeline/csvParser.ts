import type { ThreadDataset, ThreadMessage } from './types';

export interface CsvColumnMapping {
  sender: number;
  text: number;
  timestamp: number; // -1 if none
  threadId: number; // -1 if none
  role: number; // -1 if none
  messageId: number; // -1 if none
  replyTo: number; // -1 if none
}

export interface ParsedCsvPreview {
  headers: string[];
  rows: string[][];
  mapping: CsvColumnMapping;
}

export interface ThreadAndNeedleOptions {
  baseTitle?: string;
  domain?: string;
  mode?: 'split_threads' | 'weave_single';
}

export const BLANK_CSV_TEMPLATE = 'timestamp,sender,thread_id,reply_to,text\n';

/**
 * RFC-4180 compliant CSV parser handling quoted fields, escaped quotes, and multiline cells.
 */
export function parseCsvMatrix(rawCsv: string): { headers: string[]; rows: string[][] } {
  const cleaned = rawCsv.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    return { headers: [], rows: [] };
  }

  const allRows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        allRows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        allRows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  currentRow.push(currentField.trim());
  if (currentRow.some((cell) => cell.length > 0)) {
    allRows.push(currentRow);
  }

  if (allRows.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = allRows[0];
  const rows = allRows.slice(1).map((row) => {
    const padded = [...row];
    while (padded.length < headers.length) padded.push('');
    return padded;
  });

  return { headers, rows };
}

function findHeaderIndex(headers: string[], candidates: string[]): number {
  const normalized = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''));
  for (const candidate of candidates) {
    const exact = normalized.indexOf(candidate);
    if (exact !== -1) return exact;
  }
  for (const candidate of candidates) {
    const partial = normalized.findIndex((h) => h.includes(candidate));
    if (partial !== -1) return partial;
  }
  return -1;
}

export function detectCsvColumns(headers: string[], rows: string[][]): CsvColumnMapping {
  let sender = findHeaderIndex(headers, [
    'sender',
    'author',
    'from',
    'user',
    'username',
    'speaker',
    'participant',
    'name',
  ]);
  let text = findHeaderIndex(headers, [
    'text',
    'message',
    'body',
    'content',
    'transcript',
    'comment',
    'msg',
    'utterance',
    'description',
  ]);
  const timestamp = findHeaderIndex(headers, [
    'timestamp',
    'sent_at',
    'created_at',
    'datetime',
    'date',
    'time',
    'ts',
  ]);
  const threadId = findHeaderIndex(headers, [
    'thread_id',
    'thread',
    'conversation_id',
    'conversation',
    'channel',
    'ticket_id',
    'case_id',
    'subject',
    'topic',
  ]);
  const role = findHeaderIndex(headers, ['role', 'title', 'department', 'team']);
  const messageId = findHeaderIndex(headers, ['message_id', 'msg_id', 'id', 'uuid']);
  const replyTo = findHeaderIndex(headers, ['reply_to', 'in_reply_to', 'parent_id', 'parent']);

  // Fallback heuristics if headers are non-standard
  if (text === -1 && headers.length > 0) {
    let bestIdx = headers.length - 1;
    let bestAvgLen = -1;
    for (let col = 0; col < headers.length; col++) {
      if (col === sender || col === timestamp || col === threadId || col === messageId || col === replyTo) {
        continue;
      }
      const avg =
        rows.reduce((sum, r) => sum + (r[col]?.length ?? 0), 0) / Math.max(1, rows.length);
      if (avg > bestAvgLen) {
        bestAvgLen = avg;
        bestIdx = col;
      }
    }
    text = bestIdx;
  }

  if (sender === -1 && headers.length > 1) {
    for (let col = 0; col < headers.length; col++) {
      if (col !== text && col !== timestamp && col !== threadId && col !== messageId && col !== replyTo) {
        sender = col;
        break;
      }
    }
  }

  return { sender, text, timestamp, threadId, role, messageId, replyTo };
}

export function previewCsv(rawCsv: string): ParsedCsvPreview {
  const { headers, rows } = parseCsvMatrix(rawCsv);
  const mapping = detectCsvColumns(headers, rows);
  return { headers, rows, mapping };
}

function parseSortableTimestamp(raw: string, fallbackOrder: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallbackOrder;

  if (/^\d{10,13}$/.test(trimmed)) {
    const num = Number(trimmed);
    return trimmed.length === 10 ? num * 1000 : num;
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return parsedDate;
  }

  // Handle HH:MM or HH:MM:SS
  const hhmm = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AP]M))?$/i);
  if (hhmm) {
    let hours = Number(hhmm[1]);
    const mins = Number(hhmm[2]);
    const secs = Number(hhmm[3] ?? 0);
    const ampm = hhmm[4]?.toUpperCase();
    if (ampm === 'PM' && hours < 12) hours += 12;
    if (ampm === 'AM' && hours === 12) hours = 0;
    return hours * 3600 + mins * 60 + secs;
  }

  return fallbackOrder;
}

function formatDisplayTime(raw: string, index: number): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    const mins = 9 * 60 + index * 3;
    return `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  }
  const isoTime = trimmed.match(/T(\d{2}:\d{2})/);
  if (isoTime) return isoTime[1];
  const hhmm = trimmed.match(/\b(\d{1,2}:\d{2}(?:\s?[AP]M)?)\b/i);
  if (hhmm) return hhmm[1];
  return trimmed.slice(0, 16);
}

interface RawRecord {
  rowIndex: number;
  threadKey: string;
  sender: string;
  role?: string;
  rawTimestamp: string;
  sortKey: number;
  text: string;
  messageId?: string;
  replyTo?: string;
}

/**
 * Needles a thread's records into a coherent sequential narrative:
 * - Chronologically sorted by timestamp
 * - Reply chains (`replyTo` -> `messageId`) stitched smoothly in conversation order
 */
function needleThreadRecords(records: RawRecord[]): RawRecord[] {
  const byTime = [...records].sort((a, b) => a.sortKey - b.sortKey || a.rowIndex - b.rowIndex);
  const byId = new Map<string, RawRecord>();
  for (const r of byTime) {
    if (r.messageId) byId.set(r.messageId, r);
  }

  // Build parent -> sorted children map for reply-chain weaving when replyTo links exist
  const hasAnyReplyLink = byTime.some((r) => r.replyTo && byId.has(r.replyTo));
  if (!hasAnyReplyLink) {
    return byTime;
  }

  const childrenMap = new Map<string, RawRecord[]>();
  const roots: RawRecord[] = [];
  for (const r of byTime) {
    if (r.replyTo && byId.has(r.replyTo) && r.replyTo !== r.messageId) {
      const list = childrenMap.get(r.replyTo) ?? [];
      list.push(r);
      childrenMap.set(r.replyTo, list);
    } else {
      roots.push(r);
    }
  }

  const visited = new Set<RawRecord>();
  const ordered: RawRecord[] = [];

  const visit = (rec: RawRecord) => {
    if (visited.has(rec)) return;
    visited.add(rec);
    ordered.push(rec);
    const children = childrenMap.get(rec.messageId ?? '') ?? [];
    children.sort((a, b) => a.sortKey - b.sortKey || a.rowIndex - b.rowIndex);
    for (const child of children) {
      visit(child);
    }
  };

  for (const root of roots) {
    visit(root);
  }
  for (const r of byTime) {
    visit(r);
  }
  return ordered;
}

export function threadAndNeedleFromMatrix(
  headers: string[],
  rows: string[][],
  mappingOverride?: Partial<CsvColumnMapping>,
  options: ThreadAndNeedleOptions = {}
): ThreadDataset[] {
  if (headers.length === 0 || rows.length === 0) return [];

  const detected = detectCsvColumns(headers, rows);
  const mapping: CsvColumnMapping = { ...detected, ...mappingOverride };

  if (mapping.text < 0 || mapping.text >= headers.length) {
    return [];
  }

  const records: RawRecord[] = [];
  rows.forEach((row, idx) => {
    const text = (row[mapping.text] ?? '').trim();
    if (!text) return;

    const sender =
      mapping.sender >= 0 && row[mapping.sender]?.trim()
        ? row[mapping.sender].trim()
        : `Participant`;
    const role = mapping.role >= 0 && row[mapping.role]?.trim() ? row[mapping.role].trim() : undefined;
    const rawTimestamp = mapping.timestamp >= 0 ? (row[mapping.timestamp] ?? '').trim() : '';
    const threadKey =
      options.mode === 'weave_single'
        ? options.baseTitle?.trim() || 'CSV Thread'
        : mapping.threadId >= 0 && row[mapping.threadId]?.trim()
          ? row[mapping.threadId].trim()
          : options.baseTitle?.trim() || 'CSV Thread';
    const messageId =
      mapping.messageId >= 0 && row[mapping.messageId]?.trim()
        ? row[mapping.messageId].trim()
        : undefined;
    const replyTo =
      mapping.replyTo >= 0 && row[mapping.replyTo]?.trim() ? row[mapping.replyTo].trim() : undefined;

    records.push({
      rowIndex: idx,
      threadKey,
      sender,
      role,
      rawTimestamp,
      sortKey: parseSortableTimestamp(rawTimestamp, idx),
      text,
      messageId,
      replyTo,
    });
  });

  if (records.length === 0) return [];

  const groups = new Map<string, RawRecord[]>();
  for (const rec of records) {
    const list = groups.get(rec.threadKey) ?? [];
    list.push(rec);
    groups.set(rec.threadKey, list);
  }

  const datasets: ThreadDataset[] = [];
  const timestampSalt = Date.now();
  let groupIndex = 0;

  for (const [threadKey, groupRecords] of groups.entries()) {
    const needled = needleThreadRecords(groupRecords);
    const idLookup = new Map<string, RawRecord>();
    needled.forEach((r) => {
      if (r.messageId) idLookup.set(r.messageId, r);
    });

    const messages: ThreadMessage[] = needled.map((rec, idx) => {
      const parentRec = rec.replyTo ? idLookup.get(rec.replyTo) : undefined;
      const bodyWithContext =
        parentRec && parentRec.sender !== rec.sender
          ? `${rec.text}`
          : rec.text;

      return {
        id: `csv-${timestampSalt}-${groupIndex}-${idx + 1}`,
        index: idx,
        sender: rec.sender,
        role: rec.role ?? (parentRec ? `Re: ${parentRec.sender}` : undefined),
        timestamp: formatDisplayTime(rec.rawTimestamp, idx),
        text: bodyWithContext,
      };
    });

    const title =
      groups.size === 1 && options.baseTitle?.trim()
        ? options.baseTitle.trim()
        : threadKey.replace(/[-_]+/g, ' ');

    datasets.push({
      id: `csv-${timestampSalt}-${groupIndex}`,
      title,
      domain: options.domain?.trim() || 'CSV Ingestion',
      description: `Threaded and chronologically needled ${messages.length} messages from CSV (${threadKey}).`,
      messages,
    });
    groupIndex++;
  }

  return datasets;
}

export function threadAndNeedleCsv(
  rawCsv: string,
  mappingOverride?: Partial<CsvColumnMapping>,
  options: ThreadAndNeedleOptions = {}
): ThreadDataset[] {
  const { headers, rows } = parseCsvMatrix(rawCsv);
  return threadAndNeedleFromMatrix(headers, rows, mappingOverride, options);
}
