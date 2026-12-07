import type { ThreadMessage } from './types';

const TIMESTAMP_PREFIX_RE =
  /^[\[(]?(\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AP]M)?|\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2})[\])]?\s*(?:[-–—]\s*)?(.+)$/i;

const SENDER_BODY_RE = /^([^:]{1,48}?)(?:\s*\(([^)]{1,32})\))?\s*:\s*(.+)$/;

function padTime(index: number): string {
  const baseMinutes = 9 * 60 + index * 3;
  const hh = String(Math.floor(baseMinutes / 60) % 24).padStart(2, '0');
  const mm = String(baseMinutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function parseRawThreadText(rawText: string, threadIdPrefix = 'custom'): ThreadMessage[] {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return [];
  }

  // Support JSON array input
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as Array<{
        sender?: string;
        author?: string;
        role?: string;
        timestamp?: string;
        time?: string;
        text?: string;
        message?: string;
        body?: string;
      }>;
      if (Array.isArray(parsed)) {
        const result: ThreadMessage[] = [];
        parsed.forEach((item, idx) => {
          const text = (item.text ?? item.message ?? item.body ?? '').trim();
          if (!text) return;
          const sender = (item.sender ?? item.author ?? `Participant ${idx + 1}`).trim();
          result.push({
            id: `${threadIdPrefix}-msg-${result.length + 1}`,
            index: result.length,
            sender,
            role: item.role?.trim() || undefined,
            timestamp: (item.timestamp ?? item.time ?? padTime(result.length)).trim(),
            text,
          });
        });
        if (result.length > 0) {
          return result;
        }
      }
    } catch {
      // Fall through to line-based parser
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const messages: ThreadMessage[] = [];

  for (const line of lines) {
    let timestamp = padTime(messages.length);
    let remainder = line;

    const tsMatch = line.match(TIMESTAMP_PREFIX_RE);
    if (tsMatch) {
      timestamp = tsMatch[1].trim();
      remainder = tsMatch[2].trim();
    }

    const senderMatch = remainder.match(SENDER_BODY_RE);
    if (senderMatch) {
      const sender = senderMatch[1].trim();
      const role = senderMatch[2]?.trim() || undefined;
      const body = senderMatch[3].trim();
      if (body) {
        messages.push({
          id: `${threadIdPrefix}-msg-${messages.length + 1}`,
          index: messages.length,
          sender,
          role,
          timestamp,
          text: body,
        });
        continue;
      }
    }

    // Continuation or unattributed line
    if (messages.length > 0 && !tsMatch) {
      const prev = messages[messages.length - 1];
      prev.text = `${prev.text} ${remainder}`;
    } else {
      messages.push({
        id: `${threadIdPrefix}-msg-${messages.length + 1}`,
        index: messages.length,
        sender: 'Participant',
        timestamp,
        text: remainder,
      });
    }
  }

  return messages;
}
