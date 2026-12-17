import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';

/** Picks the chat model from LLM_PROVIDER / LLM_MODEL. DeepSeek is the default. */
export function getModel(env = process.env): { model: LanguageModel; provider: string; modelId: string } {
  const provider = env.LLM_PROVIDER ?? 'deepseek';
  const modelId = env.LLM_MODEL ?? (provider === 'deepseek' ? 'deepseek-flash' : undefined);
  if (!modelId) throw new Error(`LLM_MODEL is required when LLM_PROVIDER=${provider}`);

  switch (provider) {
    case 'deepseek':
      return { provider, modelId, model: createDeepSeek({ apiKey: env.DEEPSEEK_API_KEY })(modelId) };
    case 'openai':
      return { provider, modelId, model: createOpenAI({ apiKey: env.OPENAI_API_KEY })(modelId) };
    case 'anthropic':
      return { provider, modelId, model: createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })(modelId) };
    case 'ollama':
      return {
        provider,
        modelId,
        model: createOpenAICompatible({
          name: 'ollama',
          baseURL: env.OLLAMA_BASE_URL ?? 'http://localhost:11434/v1',
        })(modelId),
      };
    default:
      throw new Error(`Unknown LLM_PROVIDER: ${provider}`);
  }
}
