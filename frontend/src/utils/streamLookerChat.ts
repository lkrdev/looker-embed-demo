import type { Looker40SDK } from '@looker/sdk';
import { API_BASE_URL } from '../config/constants';

export interface StreamLookerChatOptions {
  sdk: any;
  body: Record<string, any>;
  onMessage: (chunk: any) => void;
  abortSignal?: AbortSignal;
  raw?: boolean;
}

/**
 * Extracts complete top-level JSON objects (`{ ... }`) from a streaming buffer,
 * safely respecting JSON string literals and escaped characters.
 */
function extractCompleteJsonObjects(buffer: string): { blocks: any[]; remaining: string } {
  const blocks: any[] = [];
  let remaining = buffer;

  while (true) {
    const startIndex = remaining.indexOf('{');
    if (startIndex === -1) {
      break;
    }

    let depth = 0;
    let inString = false;
    let escaped = false;
    let foundEnd = -1;

    for (let i = startIndex; i < remaining.length; i++) {
      const char = remaining[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === '\\' && inString) {
        escaped = true;
        continue;
      }
      if (char === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (char === '{') depth++;
        else if (char === '}') {
          depth--;
          if (depth === 0) {
            foundEnd = i;
            break;
          }
        }
      }
    }

    if (foundEnd !== -1) {
      const candidate = remaining.slice(startIndex, foundEnd + 1);
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          blocks.push(parsed);
        }
        remaining = remaining.slice(foundEnd + 1);
      } catch (e) {
        remaining = remaining.slice(startIndex + 1);
      }
    } else {
      remaining = remaining.slice(startIndex);
      break;
    }
  }

  return { blocks, remaining };
}

/**
 * Streams chat responses from `/conversational_analytics/chat` using authenticated Looker transport (`sdk.authStream`).
 * Decodes streamed chunks in real time over `ReadableStream` and immediately invokes `onMessage` for every JSON chunk.
 */
export async function streamLookerChat({
  sdk,
  body,
  onMessage,
  abortSignal,
  raw,
}: StreamLookerChatOptions): Promise<any[]> {
  const accumulated: any[] = [];

  let token: string | undefined;
  if (sdk.authSession && typeof sdk.authSession.getToken === 'function') {
    token = await sdk.authSession.getToken();
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json, */*',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const url = `${API_BASE_URL}/api/agents/chat${raw ? '?raw=true' : ''}`;
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    credentials: 'include',
    signal: abortSignal,
  });

  if (!response.ok) {
    throw new Error(`Chat stream failed (${response.status}): ${response.statusText}`);
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new Error('ReadableStream is not supported on this response.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      if (abortSignal?.aborted) {
        await reader.cancel();
        break;
      }

      const { done, value } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: true });
      }

      const { blocks, remaining } = extractCompleteJsonObjects(buffer);
      buffer = remaining;

      for (const block of blocks) {
        accumulated.push(block);
        onMessage(block);
      }

      if (done) {
        const trimmed = buffer.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              accumulated.push(parsed);
              onMessage(parsed);
            }
          } catch (e) {
            // ignore trailing incomplete or invalid text
          }
        }
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  return accumulated;
}

export type CaSeedingStatus =
  | 'creating'
  | 'sending'
  | 'analyzing_schema'
  | 'processing_results'
  | 'running_query'
  | 'running_analysis'
  | 'generating_chart'
  | 'reasoning'
  | 'drafting_answer'
  | 'saving'
  | 'opening';

export interface SeedLookerConversationOptions {
  sdk: Looker40SDK;
  question: string;
  agentId: string;
  language?: string;
  onStatus?: (status: CaSeedingStatus) => void;
}

function unwrapSystemMessage(block: any): Record<string, any> | null {
  if (!block || typeof block !== 'object') return null;
  const msg = block.message && typeof block.message === 'object' ? block.message : block;
  const sys = msg.systemMessage ?? msg.system_message;
  return sys && typeof sys === 'object' ? sys : null;
}

function statusForCaBlock(block: any): CaSeedingStatus | null {
  const sys = unwrapSystemMessage(block);
  if (!sys) return null;
  if (sys.schema) return 'analyzing_schema';
  const data = sys.data;
  if (data && typeof data === 'object') {
    if (
      'exploreUrl' in data ||
      'fields' in data ||
      'dimensions' in data ||
      (data.query?.looker && typeof data.query.looker === 'object' && 'exploreUrl' in data.query.looker)
    ) {
      return 'analyzing_schema';
    }
    if (data.result) return 'processing_results';
    if (data.query || data.generatedSql || data.generated_sql) {
      return 'running_query';
    }
  }
  if (sys.analysis) return 'running_analysis';
  if (sys.chart) return 'generating_chart';
  const text = sys.text;
  if (text && typeof text === 'object') {
    const textType = text.textType ?? text.text_type;
    if (textType === 'THOUGHT' || textType === 'PROGRESS') {
      return 'reasoning';
    }
    if (Array.isArray(text.parts) && text.parts.length > 0) {
      return 'drafting_answer';
    }
  }
  return null;
}

export async function seedLookerConversation({
  sdk,
  question,
  agentId,
  language,
  onStatus,
}: SeedLookerConversationOptions): Promise<string> {
  const trimmedQuestion = question.trim();
  const effectiveText =
    language && language !== 'English'
      ? `${trimmedQuestion}\n\n[Instruction: Please respond in ${language}.]`
      : trimmedQuestion;

  let lastStatus: CaSeedingStatus | null = null;
  const emitStatus = (status: CaSeedingStatus) => {
    if (status === lastStatus) return;
    lastStatus = status;
    onStatus?.(status);
  };

  emitStatus('creating');
  const conv = await sdk.ok(
    sdk.create_conversation({
      agent_id: agentId,
      name: trimmedQuestion.slice(0, 80),
    })
  );
  const convId = String(conv?.id || '');
  if (!convId) {
    throw new Error('Empty Looker conversation ID.');
  }

  emitStatus('sending');
  const blocks: any[] = [];
  let streamError: string | null = null;

  await streamLookerChat({
    sdk,
    raw: true,
    body: { conversation_id: convId, user_message: effectiveText },
    onMessage: (block) => {
      if (block?.error && typeof block.error === 'object') {
        streamError = String(
          block.error.message || 'Looker Conversational Analytics chat failed.'
        );
        if (!unwrapSystemMessage(block)) return;
      }
      blocks.push(block);
      const status = statusForCaBlock(block);
      if (status) emitStatus(status);
    },
  });

  const hasSystemMsg = blocks.some((b) => unwrapSystemMessage(b) !== null);
  if (streamError && !hasSystemMsg) {
    throw new Error(streamError);
  }

  emitStatus('saving');
  await sdk.ok(
    sdk.create_conversation_message(convId, {
      messages: [
        {
          type: 'user',
          message: {
            timestamp: new Date().toISOString(),
            userMessage: { text: trimmedQuestion },
          },
        },
        ...blocks.map((b) => ({
          type: b.type || (b.userMessage ? 'user' : 'system'),
          message: b.message || b,
        })),
      ],
    })
  );

  return convId;
}
