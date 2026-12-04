import { msg } from "@lingui/core/macro";
import type { CaSeedingStatus } from "../utils/streamLookerChat";

export const GlobalLookerContainer = {
  LOADING_CONTENT: msg`Loading Looker Content...`,
  WARMBOOTING_SESSION: msg`Warmbooting Looker Session...`,
  EMBED_ERROR_PREFIX: msg`Embed Error:`,
  RETRY: msg`Retry`,
  SESSION_ERROR: msg`Looker embed session could not be established.`,
};

export const SEEDING_STATUS_MESSAGES: Record<CaSeedingStatus, any> = {
  creating: msg`Creating conversation...`,
  sending: msg`Sending question to data agent...`,
  analyzing_schema: msg`Analyzing Explore schema...`,
  processing_results: msg`Processing query results...`,
  running_query: msg`Running Looker query...`,
  running_analysis: msg`Running Python analysis...`,
  generating_chart: msg`Generating visualization...`,
  reasoning: msg`Reasoning through your question...`,
  drafting_answer: msg`Drafting final answer...`,
  saving: msg`Saving conversation to Looker...`,
  opening: msg`Opening conversation...`,
};
