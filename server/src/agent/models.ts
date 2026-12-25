import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import { config } from '../config.js';

export function getGoogleModel(tier: 'fast' | 'smart'): LanguageModelV4 {
  if (!config.GOOGLE_GENERATIVE_AI_API_KEY) {
    throw new Error('GOOGLE_GENERATIVE_AI_API_KEY is not configured.');
  }
  const google = createGoogleGenerativeAI({
    apiKey: config.GOOGLE_GENERATIVE_AI_API_KEY,
  });
  const modelId = tier === 'smart' ? config.LLM_MODEL_SMART : config.LLM_MODEL_FAST;
  return google(modelId);
}

export function getOpenRouterFallbackModel(): LanguageModelV4 | null {
  if (!config.OPENROUTER_API_KEY || !config.OPENROUTER_MODEL) {
    return null;
  }
  const openrouter = createOpenRouter({
    apiKey: config.OPENROUTER_API_KEY,
  });
  return openrouter(config.OPENROUTER_MODEL);
}

export function shouldUseSmartModel(params: {
  stepNumber: number;
  hadToolError: boolean;
  userMessage: string;
}): boolean {
  if (params.stepNumber >= 2) return true;
  if (params.hadToolError) return true;
  const editSignals = params.userMessage.match(
    /\b(and|also|plus|swap|replace|remove|change|make it)\b/gi,
  );
  return (editSignals?.length ?? 0) >= 2;
}
