// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useConversationalAnalytics } from '../useConversationalAnalytics';
import { LOOKER_ROUTES } from '../../config/constants';
import { getLocalizedAgentName } from '../../config/GeminiEnterpriseModal';

// Mock streamLookerChat so we can control streaming behavior predictably in tests
const mockStreamLookerChat = vi.fn();
vi.mock('../../utils/streamLookerChat', () => ({
  streamLookerChat: (...args: any[]) => mockStreamLookerChat(...args),
}));

// Mock PortalContext
const mockCreateConversation = vi.fn();
const mockAllConversationMessages = vi.fn();
const mockLookerBrowserSdk = {
  ok: vi.fn().mockImplementation((promise) => promise),
  create_conversation: mockCreateConversation,
  all_conversation_messages: mockAllConversationMessages,
  create_conversation_message: vi.fn().mockResolvedValue({}),
  get_conversation: vi.fn(),
};

vi.mock('../../context/PortalContext', () => ({
  usePortal: () => ({
    lookerBrowserSdk: mockLookerBrowserSdk,
    connectionState: 'connected',
    language: 'en',
    brand: 'test_brand',
  }),
}));

describe('useConversationalAnalytics hook', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    mockStreamLookerChat.mockReset();
    mockCreateConversation.mockResolvedValue({ id: 'conv_test_default', name: 'Default Conv' });
    mockAllConversationMessages.mockResolvedValue({ messages: [] });
  });

  it('should inject an optimistic user message immediately when sendMessage is called', async () => {
    mockStreamLookerChat.mockImplementation(async ({ onMessage }) => {
      onMessage({
        id: 'agent_chunk_1',
        type: 'system',
        message: {
          systemMessage: {
            text: { textType: 'FINAL_RESPONSE', parts: ['Hello from agent'] },
          },
        },
      });
      return [];
    });

    const { result } = renderHook(() => useConversationalAnalytics());

    await act(async () => {
      await result.current.sendMessage('Hello Agent');
    });

    expect(result.current.messages.length).toBeGreaterThanOrEqual(2);
    expect(result.current.messages[0].type).toBe('user');
    expect((result.current.messages[0].message as any).userMessage.text).toContain('Hello Agent');
  });

  it('should automatically bootstrap a new conversation if activeConversationId is null', async () => {
    mockCreateConversation.mockResolvedValue({ id: 'conv_bootstrap_999', name: 'Test Conv' });
    mockStreamLookerChat.mockResolvedValue([]);

    const { result } = renderHook(() => useConversationalAnalytics());

    await act(async () => {
      await result.current.sendMessage('First message');
    });

    expect(mockCreateConversation).toHaveBeenCalledTimes(1);
    expect(result.current.activeConversationId).toBe('conv_bootstrap_999');
  });

  it('should stop active streaming cleanly when stopStreaming is called', async () => {
    mockStreamLookerChat.mockImplementation(async ({ abortSignal }) => {
      return new Promise((resolve) => {
        if (abortSignal?.aborted) {
          resolve([]);
          return;
        }
        abortSignal?.addEventListener('abort', () => resolve([]));
      });
    });

    const { result } = renderHook(() => useConversationalAnalytics());

    let sendPromise: any;
    act(() => {
      sendPromise = result.current.sendMessage('Cancel me');
    });

    // Wait for the streamLookerChat call to have started so abortController is assigned
    await vi.waitFor(() => {
      expect(mockStreamLookerChat).toHaveBeenCalled();
    });

    // Trigger abort
    act(() => {
      result.current.stopStreaming?.();
    });

    await act(async () => {
      await sendPromise;
    });

    expect(result.current.isChatting).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('keeps selectedAgentId synced with selected conversation so follow-ups stay in-thread', async () => {
    mockCreateConversation.mockResolvedValue({
      id: 'conv_ecomm_1',
      name: 'Ecomm Chat',
      agent_id: 'agent_ecomm',
    });
    mockStreamLookerChat.mockResolvedValue([]);

    const { result } = renderHook(() => useConversationalAnalytics());

    await act(async () => {
      await result.current.createConversation('Ecomm Chat', 'agent_ecomm');
    });

    act(() => {
      result.current.setSelectedAgentId('agent_graph');
    });

    await act(async () => {
      await result.current.selectConversation('conv_ecomm_1');
    });

    expect(result.current.selectedAgentId).toBe('agent_ecomm');
  });
});

describe('Agent name localization and iframe routes', () => {
  it('strips trailing (Embed) suffix when looking up localized agent names', () => {
    const fakeI18n = { _: (d: any) => d.message ?? String(d) };
    expect(getLocalizedAgentName(fakeI18n, 'Ecomm Data Agent (Embed)')).toBe('Ecomm Data Agent');
    expect(getLocalizedAgentName(fakeI18n, 'BigQuery Graph Analytics (Embed)')).toBe('BigQuery Graph Analytics');
    expect(getLocalizedAgentName(fakeI18n, 'Custom Agent')).toBe('Custom Agent');
    expect(getLocalizedAgentName(fakeI18n, undefined)).toBe('');
    expect(getLocalizedAgentName(fakeI18n, null)).toBe('');
  });

  it('excludes non-iframe routes (/agents, /report-builder) from LOOKER_ROUTES', () => {
    expect(LOOKER_ROUTES).not.toContain('/agents');
    expect(LOOKER_ROUTES).not.toContain('/report-builder');
    expect(LOOKER_ROUTES).toContain('/dashboard');
    expect(LOOKER_ROUTES).toContain('/explore');
  });
});
