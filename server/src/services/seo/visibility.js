/*
 * AI visibility: does an AI assistant with web search use nookdoor when someone asks it, say,
 * "buy property in Delhi"?
 *
 * Each check puts the question to the assistant's API with its web-search tool switched on, the
 * same way the consumer apps answer, and records the sources it used and whether nookdoor was
 * mentioned or cited. Answers vary between runs and between users; the history shows the trend.
 *   gemini   Gemini API + Google Search grounding  (GEMINI_API_KEY)
 *   claude   Claude API + web search tool           (ANTHROPIC_API_KEY)
 *   chatgpt  OpenAI Responses API + web search      (OPENAI_API_KEY)
 * Run by an admin on demand only: each check is a paid search call on the provider's side.
 * Until the site is public on its own domain, no assistant can find it.
 */
import Anthropic from '@anthropic-ai/sdk';
import { AiVisibilityCheck } from '../../models/seo.js';
import { getSettings, secret, siteUrl } from './settings.js';
import { placeStats } from '../exploreService.js';

const TIMEOUT_MS = Number(process.env.AI_VISIBILITY_TIMEOUT_MS) || 90000;
export const ENGINES = ['gemini', 'claude', 'chatgpt'];
const KEY = { gemini: ['geminiKey', 'GEMINI_API_KEY'], claude: ['anthropicKey', 'ANTHROPIC_API_KEY'], chatgpt: ['openaiKey', 'OPENAI_API_KEY'] };
const MODEL = {
  gemini: () => process.env.GEMINI_SEARCH_MODEL || 'gemini-3.5-flash-lite',
  claude: () => process.env.ANTHROPIC_SEARCH_MODEL || 'claude-sonnet-5-5',
  chatgpt: () => process.env.OPENAI_SEARCH_MODEL || 'gpt-5-mini',
};

// Manual checks may use the site-wide keys (unlike background SEO jobs, they run only when asked).
const keyFor = (s, engine) => secret(s, KEY[engine][0]) || process.env[KEY[engine][1]] || '';

export async function availableEngines() {
  const s = await getSettings();
  return ENGINES.map((e) => ({ engine: e, ready: Boolean(keyFor(s, e)), model: MODEL[e](), needs: KEY[e][1] }));
}

export const ourHost = () => {
  try {
    return new URL(siteUrl()).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};
const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};
const isOurs = (domain) => {
  const h = ourHost();
  const d = String(domain || '').toLowerCase().replace(/^www\./, '');
  return Boolean(d) && (d === h || d.endsWith(`.${h}`) || /(^|\.)nookdoor\./.test(d));
};

/** Gemini: grounding sources carry the site name as title and a Google redirect as uri. */
async function askGemini(key, query) {
  const model = MODEL.gemini();
  const res = await fetch(`${process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com'}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: query }] }], tools: [{ google_search: {} }] }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini ${res.status} ${data.error?.status || ''}: ${String(data.error?.message || '').slice(0, 160)}`.trim());
  const cand = data.candidates?.[0];
  const text = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  const sources = (cand?.groundingMetadata?.groundingChunks || [])
    .map((c) => c.web)
    .filter(Boolean)
    .map((w) => ({ domain: /\./.test(w.title || '') && !/\s/.test(w.title) ? w.title.toLowerCase().replace(/^www\./, '') : hostOf(w.uri), title: w.title || '', url: w.uri || '' }));
  return { model, text, sources };
}

/** Claude: web_search results, with the ones its answer cites first. */
async function askClaude(key, query) {
  const model = MODEL.claude();
  const client = new Anthropic({ apiKey: key, timeout: TIMEOUT_MS, maxRetries: 1, ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}) });
  const msg = await client.messages.create({
    model,
    max_tokens: 1500,
    messages: [{ role: 'user', content: query }],
    tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3, user_location: { type: 'approximate', country: 'IN' } }],
  });
  let text = '';
  const cited = [];
  const found = [];
  for (const block of msg.content || []) {
    if (block.type === 'text') {
      text += block.text;
      for (const c of block.citations || []) if (c.url) cited.push({ url: c.url, title: c.title || '' });
    }
    if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
      for (const r of block.content) if (r.type === 'web_search_result') found.push({ url: r.url, title: r.title || '' });
    }
  }
  const seen = new Set();
  const sources = [...cited, ...found].filter((s) => !seen.has(s.url) && seen.add(s.url)).map((s) => ({ domain: hostOf(s.url), title: s.title, url: s.url }));
  return { model, text, sources };
}

/** ChatGPT: OpenAI Responses API with the web_search tool; sources are url_citation annotations. */
async function askChatGpt(key, query) {
  const model = MODEL.chatgpt();
  const res = await fetch(`${process.env.OPENAI_BASE_URL || 'https://api.openai.com'}/v1/responses`, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, input: query, tools: [{ type: 'web_search', user_location: { type: 'approximate', country: 'IN' } }] }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${String(data.error?.message || '').slice(0, 160)}`.trim());
  let text = '';
  const sources = [];
  for (const item of data.output || []) {
    if (item.type !== 'message') continue;
    for (const c of item.content || []) {
      if (c.type !== 'output_text') continue;
      text += c.text || '';
      for (const a of c.annotations || []) if (a.type === 'url_citation' && a.url && !sources.some((s) => s.url === a.url)) sources.push({ domain: hostOf(a.url), title: a.title || '', url: a.url });
    }
  }
  return { model, text, sources };
}

const ASK = { gemini: askGemini, claude: askClaude, chatgpt: askChatGpt };

/** Run one question on one engine and save the result. */
export async function checkVisibility(query, engine) {
  const s = await getSettings();
  const key = keyFor(s, engine);
  const q = String(query || '').trim().slice(0, 200);
  if (!key) return AiVisibilityCheck.create({ query: q, engine, model: MODEL[engine](), error: `${KEY[engine][1]} is not set` });
  try {
    const r = await ASK[engine](key, q);
    const sources = r.sources.slice(0, 20);
    const rank = sources.findIndex((x) => isOurs(x.domain) || isOurs(hostOf(x.url)));
    const host = ourHost();
    const mentioned = /nookdoor/i.test(r.text) || (host && !/^localhost$/.test(host) && r.text.toLowerCase().includes(host));
    return AiVisibilityCheck.create({ query: q, engine, model: r.model, mentioned, cited: rank >= 0, citedRank: rank >= 0 ? rank + 1 : null, sources, answer: r.text.slice(0, 1500) });
  } catch (err) {
    const message = err instanceof Anthropic.APIError ? `Claude ${err.status}: ${String(err.message).slice(0, 160)}` : err.message;
    return AiVisibilityCheck.create({ query: q, engine, model: MODEL[engine](), error: String(message).slice(0, 300) });
  }
}

/** Questions worth tracking: buy, rent and sell searches for the cities with the most listings. */
export async function suggestedQueries(limit = 12) {
  const cities = (await placeStats()).filter((p) => p.cityLike).sort((a, b) => b.count - a.count).slice(0, 4);
  const out = [];
  for (const c of cities) out.push(`buy property in ${c.name}`, `flats for rent in ${c.name}`, `sell property in ${c.name}`);
  out.push('best website to buy property in India');
  return [...new Set(out)].slice(0, limit);
}

/** Latest result per question and engine, plus how often nookdoor was cited over the last runs. */
export async function visibilityReport() {
  const rows = await AiVisibilityCheck.find().sort({ createdAt: -1 }).limit(1000).lean();
  const byKey = new Map();
  for (const r of rows) {
    const k = `${r.query.toLowerCase()}|${r.engine}`;
    const e = byKey.get(k) || { query: r.query, engine: r.engine, latest: r, runs: 0, cited: 0, mentioned: 0 };
    if (!r.error) {
      e.runs += 1;
      e.cited += r.cited ? 1 : 0;
      e.mentioned += r.mentioned ? 1 : 0;
    }
    byKey.set(k, e);
  }
  // Which other sites the assistants rely on for these questions.
  const competitors = new Map();
  for (const r of rows.slice(0, 300)) for (const s of r.sources || []) if (s.domain && !isOurs(s.domain)) competitors.set(s.domain, (competitors.get(s.domain) || 0) + 1);
  return {
    host: ourHost(),
    items: [...byKey.values()],
    competitors: [...competitors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([domain, count]) => ({ domain, count })),
  };
}
