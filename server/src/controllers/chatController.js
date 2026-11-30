import crypto from 'node:crypto';
import { Conversation } from '../models/index.js';
import { answer } from '../services/chatService.js';
import { approxLocation } from '../services/geoIpService.js';
import { badRequest, cleanText, isId, str, wrap } from '../utils/http.js';

const MAX_TURNS_STORED = 60;
const PAGE_KINDS = new Set(['home', 'search', 'property', 'project', 'locality', 'tools', 'post', 'dashboard', 'tour-editor', 'saved', 'compare', 'account', 'guide', 'other']);
const PAGE_FILTERS = ['listingType', 'city', 'locality', 'propertyType', 'commercial', 'bedrooms', 'minPrice', 'maxPrice'];

const validSession = (s) => /^[a-zA-Z0-9_-]{8,64}$/.test(String(s || ''));

async function loadConversation(req, sessionId) {
  // Signed-in users own their conversations; anonymous ones are keyed by the session id only.
  if (!req.userId) return Conversation.findOne({ user: null, sessionId });
  const own = await Conversation.findOne({ user: req.userId, sessionId });
  if (own) return own;
  // Signing in mid-conversation keeps the chat: the anonymous conversation becomes the user's.
  return Conversation.findOneAndUpdate({ user: null, sessionId }, { $set: { user: req.userId } }, { new: true });
}

/** The screen the user is on, as described by the client: { kind, title, filters, itemIds }. */
function cleanPage(p) {
  if (!p || typeof p !== 'object' || !PAGE_KINDS.has(p.kind)) return null;
  const filters = {};
  for (const k of PAGE_FILTERS) {
    const v = p.filters?.[k];
    if (v != null && v !== '' && String(v).length <= 80) filters[k] = String(v);
  }
  return {
    kind: p.kind,
    title: cleanText(p.title, 140),
    filters,
    itemIds: (Array.isArray(p.itemIds) ? p.itemIds : []).filter(isId).slice(0, 12),
  };
}

// Recent turns kept in the browser; used when the server has no copy (e.g. after a restart).
const clientHistory = (h) =>
  (Array.isArray(h) ? h : [])
    .filter((m) => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim())
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 1500) }));

// POST /api/chat  { message, sessionId, propertyId?, compareIds?[], page?, history?[] }  → text/event-stream
export async function chat(req, res) {
  const b = req.body || {};
  const message = cleanText(b.message, 1500);
  if (!message) return res.status(400).json({ error: 'Type a message.' });
  const sessionId = validSession(b.sessionId) ? b.sessionId : crypto.randomBytes(12).toString('hex');

  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  let closed = false;
  req.on('close', () => {
    closed = true;
  });
  const emit = (event, data) => {
    if (closed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    let convo = await loadConversation(req, sessionId);
    if (!convo) convo = new Conversation({ user: req.userId || null, sessionId, messages: [] });
    const history = convo.messages.length ? convo.messages.map((m) => ({ role: m.role, content: m.content })) : clientHistory(b.history);
    const lastCards = [...convo.messages].reverse().find((m) => m.role === 'assistant' && m.cards?.length)?.cards || [];

    const result = await answer(
      {
        message,
        history,
        propertyId: isId(b.propertyId) ? b.propertyId : null,
        compareIds: (Array.isArray(b.compareIds) ? b.compareIds : []).filter(isId).slice(0, 4),
        lastCardIds: lastCards.map((c) => c.id).filter(isId),
        user: req.user ? { id: req.userId, role: req.role, name: req.user.name } : null,
        page: cleanPage(b.page),
        locate: () => approxLocation(req),
      },
      emit
    );

    convo.contextPropertyId = isId(b.propertyId) ? b.propertyId : convo.contextPropertyId;
    convo.messages.push({ role: 'user', content: message });
    convo.messages.push({ role: 'assistant', content: result.text, cards: result.cards.slice(0, 6), citations: result.citations, source: result.source });
    if (convo.messages.length > MAX_TURNS_STORED) convo.messages = convo.messages.slice(-MAX_TURNS_STORED);
    await convo.save();
    emit('done', { sessionId, source: result.source });
  } catch (err) {
    console.error('[chat] error:', err.message);
    emit('error', { message: 'Sorry, something went wrong while answering. Please try again.' });
  } finally {
    res.end();
  }
}

export const history = wrap(async (req, res) => {
  const sessionId = str(req.query.sessionId);
  if (!validSession(sessionId)) throw badRequest('Invalid session');
  const convo = await loadConversation(req, sessionId);
  res.json({ sessionId, messages: convo?.messages || [] });
});

export const clear = wrap(async (req, res) => {
  const sessionId = str(req.query.sessionId);
  if (!validSession(sessionId)) throw badRequest('Invalid session');
  const filter = req.userId ? { user: req.userId, sessionId } : { user: null, sessionId };
  await Conversation.deleteOne(filter);
  res.json({ ok: true });
});
