import React, { useState, useRef, useEffect } from 'react';
import { Send, Trash2, Square, Sparkles } from 'lucide-react';
import { useLingui } from '@lingui/react';
import { MessageTurn } from '../MessageBubble';
import { PageHeader } from '../../ui/PageHeader';
import { GoldenQueryChips } from '../../ui/GoldenQueryChips';
import { Agents as AgentsText } from '../../../config/Agents';
import { AgentsChatArea as AgentsChatAreaText } from '../../../config/AgentsChatArea';
import {
  GeminiEnterpriseModalText,
  getLocalizedAgentName,
} from '../../../config/GeminiEnterpriseModal';
import { usePortal } from '../../../context/PortalContext';
import { useGeAgentInfo } from '../../../hooks/useGeAgentInfo';
import styles from './AgentsChatArea.module.css';

interface AgentsChatAreaProps {
  messages: any[];
  onSendMessage: (text: string, agentId?: string) => void;
  onClearConversation: () => void;
  isChatting: boolean;
  activeConversationId: string | null;
  selectedAgentId?: string;
  onSelectAgent?: (agentId: string) => void;
  onStopStreaming?: () => void;
}

export const AgentsChatArea: React.FC<AgentsChatAreaProps> = ({
  messages,
  onSendMessage,
  onClearConversation,
  isChatting,
  activeConversationId,
  selectedAgentId,
  onSelectAgent,
  onStopStreaming,
}) => {
  const { i18n } = useLingui();
  const { setIsGeModalOpen } = usePortal();
  const { data: agentInfo } = useGeAgentInfo();
  const [inputText, setInputText] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  const prevMessagesLengthRef = useRef(messages.length);
  const prevActiveConvIdRef = useRef(activeConversationId);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const isNewMessage = messages.length > prevMessagesLengthRef.current;
    const isConvSwitch = activeConversationId !== prevActiveConvIdRef.current;

    prevMessagesLengthRef.current = messages.length;
    prevActiveConvIdRef.current = activeConversationId;

    if (isConvSwitch) {
      container.scrollTop = container.scrollHeight;
    } else if (isNewMessage) {
      const threshold = 120; // px from bottom
      const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight <= threshold;
      const lastMessage = messages[messages.length - 1];
      const isUserSent = lastMessage?.type === 'user' || lastMessage?.userMessage;

      if (isNearBottom || isUserSent) {
        container.scrollTo({
          top: container.scrollHeight,
          behavior: 'smooth',
        });
      }
    }
  }, [messages, activeConversationId]);

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim() || isChatting) return;
    onSendMessage(inputText, selectedAgentId);
    setInputText('');
  };

  const agents = agentInfo?.agents ?? [];
  const currentAgent =
    agents.find((a) => a.agent_id === selectedAgentId) || agents[0];
  const emptyPrompts =
    currentAgent?.prompts ?? agentInfo?.golden_queries ?? [];

  // Turn grouping logic: pair each User message with subsequent system/agent messages
  const turns: any[] = [];
  let i = 0;
  while (i < messages.length) {
    const current = messages[i];
    const type = current.type || (current.userMessage ? 'user' : 'system');

    if (type === 'user') {
      const userMsg = current;
      const steps: any[] = [];
      let finalResp: any = null;
      let j = i + 1;

      while (j < messages.length) {
        const next = messages[j];
        const nextType = next.type || (next.userMessage ? 'user' : 'system');
        if (nextType === 'user') break;

        const sys = next.message?.systemMessage || next.systemMessage || next;
        const textType = (sys?.text?.textType || sys?.textType || '').toUpperCase();
        const isExplicitFinal = textType === 'FINAL_RESPONSE';
        const isKnownIntermediary =
          textType === 'THOUGHT' ||
          textType === 'INTERMEDIARY' ||
          textType === 'PROGRESS';

        const hasTechnicalPayload = Boolean(
          sys?.schema ||
            sys?.data ||
            sys?.query ||
            sys?.chart ||
            sys?.vegaConfig ||
            next?.chart ||
            next?.vegaConfig
        );

        const hasTextContent = Boolean(
          sys?.text &&
            ((typeof sys.text === 'string' && sys.text.trim().length > 0) ||
              (Array.isArray(sys.text.parts) && sys.text.parts.join('').trim().length > 0) ||
              (typeof sys.text?.parts === 'string' && sys.text.parts.trim().length > 0))
        );

        const isLastMessageOfPrevTurn =
          j + 1 < messages.length &&
          (messages[j + 1].type === 'user' ||
            messages[j + 1].message?.userMessage ||
            messages[j + 1].userMessage);

        const isLastMessageOfCurrentTurn = j === messages.length - 1;

        const isFinal =
          isExplicitFinal ||
          (!isKnownIntermediary &&
            !hasTechnicalPayload &&
            hasTextContent &&
            (isLastMessageOfPrevTurn || (isLastMessageOfCurrentTurn && !isChatting)));

        if (isFinal && !finalResp) {
          finalResp = next;
        } else {
          steps.push(next);
        }
        j++;
      }
      turns.push({ userMessage: userMsg, intermediarySteps: steps, finalResponse: finalResp });
      i = j;
    } else {
      // System message without preceding user message in current window
      turns.push({ userMessage: null, intermediarySteps: [current], finalResponse: null });
      i++;
    }
  }

  const renderSendButton = () =>
    isChatting ? (
      <button
        type="button"
        onClick={onStopStreaming}
        style={{ backgroundColor: 'var(--error, #e53935)', color: 'var(--primary-foreground, #fff)', borderRadius: '50%', padding: '8px', display: 'flex', border: 'none', cursor: 'pointer' }}
        title="Stop generation"
      >
        <Square size={16} />
      </button>
    ) : (
      <button
        type="submit"
        disabled={!inputText.trim()}
        className={`${styles.agentsGeminiSendBtn} ${inputText.trim() ? styles.active : ''}`}
        title={i18n._(AgentsChatAreaText.SEND_MESSAGE)}
      >
        <Send size={16} />
      </button>
    );

  const showAgentPicker = agents.length > 1 && Boolean(onSelectAgent);

  const renderInputForm = (isEmptyHero = false) => (
    <div className={styles.agentsGeminiInputWrapper}>
      <form
        onSubmit={handleSend}
        className={isEmptyHero ? styles.agentsGeminiHeroPill : styles.agentsGeminiInputPill}
      >
        <input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder={i18n._(AgentsChatAreaText.INPUT_PLACEHOLDER)}
          disabled={isChatting}
          className={`${styles.agentsGeminiInputField} ${isEmptyHero ? styles.agentsGeminiHeroField : ''}`}
        />
        {isEmptyHero ? (
          <div className={styles.agentsHeroFooter}>
            {showAgentPicker && (
              <div
                className={styles.agentPickerGroup}
                role="radiogroup"
                aria-label={i18n._(GeminiEnterpriseModalText.LABEL_AGENT)}
              >
                {agents.map((ag) => {
                  const isSelected = currentAgent?.agent_id === ag.agent_id;
                  return (
                    <button
                      key={ag.agent_id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      className={`${styles.agentPickerBtn} ${
                        isSelected ? styles.agentPickerBtnActive : ''
                      }`}
                      onClick={() => onSelectAgent?.(ag.agent_id)}
                    >
                      {getLocalizedAgentName(i18n, ag.name)}
                    </button>
                  );
                })}
              </div>
            )}
            {renderSendButton()}
          </div>
        ) : (
          renderSendButton()
        )}
      </form>
    </div>
  );

  return (
    <div className={styles.agentsChatArea}>
      {/* Top Bar (Formatted as PageHeader matching other pages) */}
      <PageHeader
        title={i18n._(AgentsChatAreaText.PAGE_TITLE)}
        subtitle={i18n._(AgentsText.SUBTITLE)}
        className={styles.agentsChatPageHeader}
        actions={
          <div className={styles.headerActions}>
            {activeConversationId && (
              <button
                onClick={onClearConversation}
                className={styles.agentsClearBtn}
                title={i18n._(AgentsChatAreaText.CLEAR_CHAT)}
              >
                <Trash2 size={15} />
                <span>{i18n._(AgentsChatAreaText.CLEAR_CHAT)}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsGeModalOpen(true)}
              className={styles.geInstallBtn}
            >
              <Sparkles size={14} />
              <span>{i18n._(GeminiEnterpriseModalText.BTN_INSTALL_GE)}</span>
            </button>
          </div>
        }
      />

      {/* Center Greeting & Centered Input when empty */}
      {turns.length === 0 ? (
        <div className={styles.agentsGeminiEmptyContainer}>
          <div className={styles.agentsGeminiGreeting}>
            {i18n._(AgentsChatAreaText.GREETING)}
          </div>

          {renderInputForm(true)}

          {emptyPrompts.length > 0 && (
            <div className={styles.emptyPromptsSection}>
              <div className={styles.emptyPromptsHeader}>
                <span className={styles.emptyPromptsTitle}>
                  {i18n._(GeminiEnterpriseModalText.CHIPS_EMPTY_HEADER)}
                </span>
              </div>
              <GoldenQueryChips
                prompts={emptyPrompts}
                subtle
                onSelectPrompt={(q) => {
                  if (!isChatting) {
                    onSendMessage(q, currentAgent?.agent_id || selectedAgentId);
                  }
                }}
              />
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Messages Scroll Area */}
          <div ref={scrollRef} className={styles.agentsMessagesScroll}>
            {turns.map((turn, idx) => (
              <MessageTurn
                key={idx}
                userMessage={turn.userMessage}
                intermediarySteps={turn.intermediarySteps}
                finalResponse={turn.finalResponse}
                isActiveStream={isChatting && idx === turns.length - 1}
              />
            ))}
          </div>

          {/* Bottom Floating Input Pill when chatting */}
          <div className={styles.agentsBottomInputContainer}>
            {renderInputForm()}
          </div>
        </>
      )}
    </div>
  );
};
