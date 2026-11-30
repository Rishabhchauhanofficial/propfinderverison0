/*
 * Which AI provider SEO uses. Settings → aiProvider:
 *   auto      the first provider with a key (AI_PROVIDER's first, then Anthropic, OpenAI, Gemini)
 *   anthropic | openai | gemini   that provider (needs its key)
 *   none      never use AI; rule-based copy only
 */
import { complete, DEFAULT_MODELS, llmProvider, parseJsonObject } from '../llmService.js';
import { secret } from './settings.js';

const KEY_OF = { anthropic: 'anthropicKey', openai: 'openaiKey', gemini: 'geminiKey' };

export function aiConfig(settings) {
  const choice = settings?.aiProvider || 'auto';
  if (choice === 'none') return null;
  const order = choice === 'auto' ? [...new Set([llmProvider(), 'anthropic', 'openai', 'gemini'])].filter((p) => KEY_OF[p]) : [choice];
  for (const provider of order) {
    const apiKey = secret(settings, KEY_OF[provider]);
    if (apiKey) return { provider, apiKey, model: settings.aiModel || DEFAULT_MODELS[provider] };
  }
  return null;
}

/** JSON completion with the SEO provider. Throws when no provider is configured. */
export async function aiJson(settings, system, user, { maxTokens = 1500 } = {}) {
  const cfg = aiConfig(settings);
  if (!cfg) throw new Error('No AI provider configured for SEO');
  const raw = await complete(system, [{ role: 'user', content: user }], { maxTokens, json: true, ...cfg });
  return { data: parseJsonObject(raw), provider: cfg.provider, model: cfg.model };
}
