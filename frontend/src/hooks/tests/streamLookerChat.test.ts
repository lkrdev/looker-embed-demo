import { describe, it, expect, vi } from 'vitest';
import { seedLookerConversation, streamLookerChat } from '../../utils/streamLookerChat';

// Helper to create a mock ReadableStream that yields string chunks
function createMockStream(chunks: string[]) {
  let index = 0;
  const encoder = new TextEncoder();

  return {
    getReader: () => ({
      read: vi.fn().mockImplementation(async () => {
        if (index < chunks.length) {
          const value = encoder.encode(chunks[index++]);
          return { done: false, value };
        }
        return { done: true, value: undefined };
      }),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    }),
  };
}

describe('streamLookerChat', () => {
  it('should stream and parse newline-comma delimited JSON chunks correctly', async () => {
    const streamBody = createMockStream([
      '[\n{"id":"chunk1","text":"Hello"}\n,\r\n{"id":"chunk2","text":"World"}\n]',
    ]);

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      body: streamBody,
    });
    vi.stubGlobal('fetch', mockFetch);

    const mockSdk = {
      apiPath: '/api/4.0',
      authSession: {
        getToken: vi.fn().mockResolvedValue('test_jwt_token'),
      },
    };

    const messagesReceived: any[] = [];
    const result = await streamLookerChat({
      sdk: mockSdk,
      body: { conversation_id: 'conv_123', user_message: 'test' },
      onMessage: (chunk) => messagesReceived.push(chunk),
    });

    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/agents\/chat$/),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer test_jwt_token',
        }),
      })
    );
    expect(messagesReceived).toHaveLength(2);
    expect(messagesReceived[0]).toEqual({ id: 'chunk1', text: 'Hello' });
    expect(messagesReceived[1]).toEqual({ id: 'chunk2', text: 'World' });
    expect(result).toEqual(messagesReceived);
  });

  it('should buffer and assemble chunks split across multiple reader.read calls', async () => {
    const streamBody = createMockStream([
      '[{"id":"part',
      'ial","data":{"val":42}}]',
    ]);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      body: streamBody,
    }));

    const mockSdk = {
      apiPath: '/api/4.0',
    };

    const messagesReceived: any[] = [];
    const result = await streamLookerChat({
      sdk: mockSdk,
      body: { conversation_id: 'conv_123', user_message: 'split test' },
      onMessage: (chunk) => messagesReceived.push(chunk),
    });

    expect(messagesReceived).toHaveLength(1);
    expect(messagesReceived[0]).toEqual({ id: 'partial', data: { val: 42 } });
    expect(result).toEqual(messagesReceived);
  });

  it('should abort stream reading when abortSignal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    let cancelCalled = false;
    const streamBody = {
      getReader: () => ({
        read: vi.fn().mockImplementation(async () => {
          return { done: false, value: new TextEncoder().encode('{"id":"should_not_parse"}') };
        }),
        cancel: vi.fn().mockImplementation(async () => {
          cancelCalled = true;
        }),
        releaseLock: vi.fn(),
      }),
    };

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      body: streamBody,
    }));

    const mockSdk = {
      apiPath: '/api/4.0',
    };

    const messagesReceived: any[] = [];
    await streamLookerChat({
      sdk: mockSdk,
      body: { conversation_id: 'conv_123', user_message: 'abort test' },
      onMessage: (chunk) => messagesReceived.push(chunk),
      abortSignal: controller.signal,
    });

    expect(cancelCalled).toBe(true);
    expect(messagesReceived).toHaveLength(0);
  });

  it('requests /api/agents/chat?raw=true when raw is true', async () => {
    const streamBody = createMockStream(['data: {"id":"raw1"}\n\n']);
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, body: streamBody });
    vi.stubGlobal('fetch', mockFetch);

    await streamLookerChat({
      sdk: {},
      body: { conversation_id: 'conv_raw', user_message: 'hi' },
      raw: true,
      onMessage: vi.fn(),
    });

    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/agents\/chat\?raw=true$/),
      expect.any(Object)
    );
  });
});

describe('seedLookerConversation', () => {
  it('creates conversation, streams raw blocks with live status, persists messages, and returns id', async () => {
    const streamBody = createMockStream([
      'data: {"systemMessage":{"data":{"query":{"looker":{"model":"m","explore":"e"}}}}}\n\n',
      'data: {"systemMessage":{"text":{"parts":["Revenue by channel"]}}}\n\n',
    ]);
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, body: streamBody });
    vi.stubGlobal('fetch', mockFetch);

    const mockSdk: any = {
      ok: vi.fn((p) => p),
      authSession: { getToken: vi.fn().mockResolvedValue('tok_123') },
      create_conversation: vi.fn().mockResolvedValue({ id: 'conv_999' }),
      create_conversation_message: vi.fn().mockResolvedValue([]),
    };

    const statuses: string[] = [];
    const convId = await seedLookerConversation({
      sdk: mockSdk,
      question: 'Show share of revenue by channel.',
      agentId: 'ea126',
      language: 'Spanish',
      onStatus: (s) => statuses.push(s),
    });

    expect(convId).toBe('conv_999');
    expect(mockSdk.create_conversation).toHaveBeenCalledWith({
      agent_id: 'ea126',
      name: 'Show share of revenue by channel.',
    });
    const convArg = mockSdk.create_conversation.mock.calls[0][0];
    expect(convArg).not.toHaveProperty('category');

    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/agents\/chat\?raw=true$/),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          conversation_id: 'conv_999',
          user_message:
            'Show share of revenue by channel.\n\n[Instruction: Please respond in Spanish.]',
        }),
      })
    );

    expect(statuses).toEqual([
      'Creating conversation...',
      'Sending question to data agent...',
      'Running Looker query...',
      'Drafting final answer...',
      'Saving conversation to Looker...',
    ]);

    expect(mockSdk.create_conversation_message).toHaveBeenCalledTimes(1);
    const [persistedConvId, persistedBody] =
      mockSdk.create_conversation_message.mock.calls[0];
    expect(persistedConvId).toBe('conv_999');
    expect(persistedBody.messages).toHaveLength(3);
    expect(persistedBody.messages[0].type).toBe('user');
    expect(persistedBody.messages[0].message.userMessage.text).toBe(
      'Show share of revenue by channel.'
    );
  });

  it('rejects and skips persisting on upstream error block without system messages', async () => {
    const streamBody = createMockStream([
      'data: {"error":{"code":502,"message":"bad gateway"}}\n\n',
    ]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, body: streamBody }));

    const mockSdk: any = {
      ok: vi.fn((p) => p),
      authSession: { getToken: vi.fn().mockResolvedValue('tok_123') },
      create_conversation: vi.fn().mockResolvedValue({ id: 'conv_999' }),
      create_conversation_message: vi.fn().mockResolvedValue([]),
    };

    await expect(
      seedLookerConversation({
        sdk: mockSdk,
        question: 'Show share of revenue by channel.',
        agentId: 'ea126',
      })
    ).rejects.toThrow('bad gateway');

    expect(mockSdk.create_conversation_message).not.toHaveBeenCalled();
  });
});
