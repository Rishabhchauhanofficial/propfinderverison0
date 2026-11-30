import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { chatHistory, clearChat, errorMessage, requestVisit, streamChat } from '../../api/client.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useShortlist } from '../../context/ShortlistContext.jsx';
import { pageKindOf, useChat } from '../../context/ChatContext.jsx';
import { formatINR, propertyPath } from '../../utils/format.js';
import { SHOW_DEMO_LABELS } from '../ui.jsx';

const SESSION_KEY = 'pf_chat_session';
const CACHE_PREFIX = 'nd_chat_cache_';
const CACHE_TURNS = 30;
const STARTERS = {
  default: ['Find a 3 BHK flat in Gurgaon under ₹4 crore', 'Should I buy commercial or residential property?', 'EMI for ₹50 lakh at 8.5% for 20 years', 'How do I add a 360° tour to my listing?'],
  property: ['What is the EMI for this property?', 'Is the RERA registration verified?', 'Are there good schools within 3 km?', 'Is this priced higher than similar listings?', 'Arrange a site visit'],
  search: ['Which of these is the best value?', 'Show only ready-to-move homes', 'Should I buy commercial or residential here?', 'What should I verify before paying a booking amount?'],
  'tour-editor': ['How do I take a good panorama?', 'How do I place arrows between rooms?', 'Why was my photo refused?'],
  post: ['What photos should I add?', 'Do I need a RERA number?', 'How do I add a 360° tour?'],
  dashboard: ['Show my leads', 'Show my listings', 'How do I add a 360° tour?', 'How do I pause a listing?'],
  tools: ['How much loan can I get with ₹1 lakh salary?', 'EMI for ₹50 lakh at 8.5% for 20 years', 'What documents do banks need for a home loan?'],
  project: ['What should I check before booking in a new project?', 'Explain RERA registration', 'EMI for ₹80 lakh at 8.5% for 20 years'],
};

const COOKIE = 'nd_chat_sid';
const VALID_ID = /^[a-zA-Z0-9_-]{8,64}$/;
const readCookie = () => document.cookie.split('; ').find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) || '';

/** Conversation id, kept in localStorage and a first-party cookie so a reload or new tab continues the same chat. */
function sessionId() {
  let id = '';
  try {
    id = window.localStorage.getItem(SESSION_KEY) || '';
  } catch {
    /* storage blocked */
  }
  if (!VALID_ID.test(id)) id = readCookie();
  if (!VALID_ID.test(id)) id = `s${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  try {
    window.localStorage.setItem(SESSION_KEY, id);
  } catch {
    /* storage blocked */
  }
  document.cookie = `${COOKIE}=${id}; path=/; max-age=${60 * 60 * 24 * 30}; samesite=lax`;
  return id;
}

// Messages cached in the browser so the chat is back instantly after a reload, buttons included.
function readCache(sid) {
  try {
    const v = JSON.parse(window.localStorage.getItem(CACHE_PREFIX + sid) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function writeCache(sid, messages) {
  try {
    const keep = messages.filter((m) => m.content && !m.error).slice(-CACHE_TURNS).map((m) => ({ ...m, last: undefined }));
    window.localStorage.setItem(CACHE_PREFIX + sid, JSON.stringify(keep));
  } catch {
    /* storage full or blocked */
  }
}

/*
 * Minimal, safe markdown: **bold**, _italic_, "- " bullets, line breaks and links to nookdoor pages
 * ([label](/path)). Links elsewhere show as plain text and bare web addresses are dropped.
 * No HTML is ever injected.
 */
function inline(text) {
  const parts = String(text)
    .replace(/\[([^\]]+)\]\((?!\/(?!\/))[^)]*\)/g, '$1')
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, '')
    .split(/(\[[^\]]+\]\(\/[^)\s]*\)|\*\*[^*]+\*\*|_[^_]+_)/g);
  return parts.map((p, i) => {
    const link = p.match(/^\[([^\]]+)\]\((\/[^)\s]*)\)$/);
    if (link) return <Link key={i} to={link[2]}>{link[1]}</Link>;
    if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={i}>{p.slice(2, -2)}</strong>;
    if (/^_[^_]+_$/.test(p)) return <em key={i}>{p.slice(1, -1)}</em>;
    return <Fragment key={i}>{p}</Fragment>;
  });
}

export function Markdown({ text }) {
  const lines = String(text || '').split('\n');
  const out = [];
  let list = [];
  const flush = () => {
    if (list.length) out.push(<ul key={`ul-${out.length}`}>{list.map((l, i) => <li key={i}>{inline(l)}</li>)}</ul>);
    list = [];
  };
  for (const line of lines) {
    const m = line.match(/^\s*[-•*]\s+(.*)$/);
    if (m) list.push(m[1]);
    else {
      flush();
      if (line.trim()) out.push(<p key={`p-${out.length}`}>{inline(line)}</p>);
    }
  }
  flush();
  return <div className="md">{out}</div>;
}

function PropertyMini({ c }) {
  return (
    <Link to={propertyPath(c)} className="chat-card">
      {c.image ? <img src={c.image} alt="" loading="lazy" /> : <span className="chat-card__ph" />}
      <span className="chat-card__body">
        <strong>{formatINR(c.price, c.listingType)}</strong>
        <span className="chat-card__title">{c.title}</span>
        <span className="tiny muted">
          {c.locality}, {c.city}
          {SHOW_DEMO_LABELS && c.isDemo ? ' · Demo' : ''}
        </span>
      </span>
    </Link>
  );
}

function VisitForm({ propertyId, requiresAuth }) {
  const { user } = useAuth();
  const [when, setWhen] = useState('');
  const [note, setNote] = useState('');
  const [state, setState] = useState({ status: 'idle', msg: '' });
  if (requiresAuth && !user) {
    return (
      <div className="chat-action">
        <Link className="btn btn--primary btn--sm" to={`/login?redirect=${encodeURIComponent(window.location.pathname)}`}>Sign in to request a visit</Link>
      </div>
    );
  }
  if (state.status === 'done') return <p className="chat-action chat-action--ok">{state.msg}</p>;
  const min = new Date(Date.now() + 60 * 60000).toISOString().slice(0, 16);
  return (
    <form
      className="chat-action chat-visit"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!when) return setState({ status: 'error', msg: 'Pick a date and time.' });
        setState({ status: 'busy', msg: '' });
        try {
          const r = await requestVisit({ propertyId, scheduledAt: new Date(when).toISOString(), note });
          setState({ status: 'done', msg: r.message });
        } catch (err) {
          setState({ status: 'error', msg: errorMessage(err) });
        }
      }}
    >
      <label className="small">
        Preferred date & time
        <input className="input" type="datetime-local" min={min} value={when} onChange={(e) => setWhen(e.target.value)} required />
      </label>
      <input className="input" placeholder="Note for the lister (optional)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
      <button className="btn btn--primary btn--sm" type="submit" disabled={state.status === 'busy'}>
        {state.status === 'busy' ? 'Sending…' : 'Request site visit'}
      </button>
      {state.status === 'error' && <span className="field-error">{state.msg}</span>}
    </form>
  );
}

function Message({ m, onSuggest }) {
  if (m.role === 'user') return <div className="msg msg--user">{m.content}</div>;
  return (
    <div className={`msg msg--bot${m.error ? ' msg--error' : ''}`}>
      {m.content ? <Markdown text={m.content} /> : <span className="typing" aria-label="Assistant is typing"><i /><i /><i /></span>}
      {m.cards?.length > 0 && (
        <div className="chat-cards">
          {m.cards.map((c) => (
            <PropertyMini key={c.id} c={c} />
          ))}
        </div>
      )}
      {m.actions?.map((a, i) =>
        a.type === 'link' ? (
          <Link key={i} to={a.href} className="chat-link">{a.label} →</Link>
        ) : a.type === 'site-visit' ? (
          <VisitForm key={i} propertyId={a.propertyId} requiresAuth={a.requiresAuth} />
        ) : null
      )}
      {m.citations?.length > 0 && (
        <details className="chat-sources">
          <summary>Sources ({m.citations.length})</summary>
          <ul>
            {m.citations.map((c, i) => (
              <li key={i}>
                <span className="tiny chat-src-type">{c.type === 'kb' ? 'Guide' : c.type}</span>{' '}
                {c.href?.startsWith('/') ? <Link to={c.href}>{c.label}</Link> : c.label}
              </li>
            ))}
          </ul>
        </details>
      )}
      {m.suggestions?.length > 0 && m.last && (
        <div className="chat-suggest">
          {m.suggestions.map((s) => (
            <button key={s} type="button" className="chip" onClick={() => onSuggest(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Conversational assistant. `contextProperty` = { id, title } scopes questions to a listing.
 */
export default function ChatPanel({ contextProperty, initialMessage, onInitialConsumed, variant = 'widget' }) {
  const { user } = useAuth();
  const { compare } = useShortlist();
  const { pageContext } = useChat();
  const { pathname } = useLocation();
  const sid = useRef(sessionId());
  const [messages, setMessages] = useState(() => readCache(sid.current));
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadedHistory, setLoadedHistory] = useState(false);
  const scroller = useRef(null);
  const abortRef = useRef(null);

  // The screen the user is on: what a page reported (search results), else the open property, else the path.
  const page =
    pageContext?.path === pathname
      ? pageContext
      : contextProperty
        ? { kind: 'property', title: contextProperty.title }
        : { kind: pageKindOf(pathname), title: document.title };

  // After logout the conversation is forgotten on this device: start a fresh one.
  const signedIn = useRef(Boolean(user));
  useEffect(() => {
    if (signedIn.current && !user) {
      sid.current = sessionId();
      setMessages([]);
    }
    signedIn.current = Boolean(user);
  }, [user]);

  useEffect(() => {
    let cancelled = false;
    chatHistory(sid.current)
      .then((d) => {
        if (cancelled) return;
        const server = (d.messages || []).slice(-CACHE_TURNS).map((m) => ({ role: m.role, content: m.content, cards: m.cards, citations: m.citations, source: m.source }));
        // The browser copy keeps buttons and suggestions; the server's wins only when it has more.
        setMessages((cached) => (server.length > cached.length ? server : cached));
      })
      .catch(() => {})
      .finally(() => !cancelled && setLoadedHistory(true));
    return () => {
      cancelled = true;
      abortRef.current?.();
    };
  }, [user]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    if (!busy) writeCache(sid.current, messages);
  }, [messages, busy]);

  const send = useCallback(
    (text) => {
      const message = String(text || '').trim();
      if (!message || busy) return;
      setInput('');
      setBusy(true);
      setMessages((prev) => [...prev.map((m) => ({ ...m, last: false })), { role: 'user', content: message }, { role: 'assistant', content: '', last: true }]);
      const patchLast = (fn) =>
        setMessages((prev) => {
          const next = [...prev];
          next[next.length - 1] = fn(next[next.length - 1]);
          return next;
        });
      const history = messages.filter((m) => m.content && !m.error).slice(-8).map((m) => ({ role: m.role, content: m.content }));
      abortRef.current = streamChat(
        {
          message,
          sessionId: sid.current,
          propertyId: contextProperty?.id,
          compareIds: compare.map((c) => c.id),
          page: { kind: page.kind, title: page.title, filters: page.filters, itemIds: page.itemIds },
          history,
        },
        {
          onMeta: (meta) => patchLast((m) => ({ ...m, cards: meta.cards, actions: meta.actions, citations: meta.citations, suggestions: meta.suggestions })),
          onDelta: (t, { replace } = {}) => patchLast((m) => ({ ...m, content: replace ? t : m.content + t })),
          onDone: (d) => {
            patchLast((m) => ({ ...m, source: d?.source }));
            setBusy(false);
          },
          onError: (err) => {
            patchLast((m) => ({ ...m, error: true, content: m.content || `${err.message} You can still search listings from the Buy and Rent pages.` }));
            setBusy(false);
          },
        }
      );
    },
    [busy, contextProperty, compare, messages, page.kind, page.title, page.filters, page.itemIds]
  );

  useEffect(() => {
    if (initialMessage && loadedHistory) {
      send(initialMessage);
      onInitialConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialMessage, loadedHistory]);

  async function reset() {
    abortRef.current?.();
    await clearChat(sid.current).catch(() => {});
    writeCache(sid.current, []);
    setMessages([]);
    setBusy(false);
  }

  return (
    <div className={`chat chat--${variant}`}>
      {contextProperty && (
        <div className="chat__context small">
          Asking about <strong>{contextProperty.title}</strong>
        </div>
      )}
      <div className="chat__messages" ref={scroller} aria-live="polite">
        {messages.length === 0 && (
          <div className="chat__welcome">
            <p>
              <strong>Hi{user?.name ? ` ${user.name.split(' ')[0]}` : ''}! I’m the nookdoor assistant.</strong> Ask me anything about buying, renting or selling property: I find listings on nookdoor, work out EMIs and loan eligibility, compare homes, explain RERA and walk you through posting a property or adding a 360° tour.
            </p>
            <p className="small muted">Listing details come from nookdoor; general answers are guidance, not legal or financial advice.</p>
            <div className="chat-suggest">
              {(STARTERS[page.kind] || STARTERS.default).map((s) => (
                <button key={s} type="button" className="chip" onClick={() => send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <Message key={i} m={m} onSuggest={send} />
        ))}
      </div>
      <form
        className="chat__input"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <label className="sr-only" htmlFor={`chat-input-${variant}`}>Message the assistant</label>
        <input
          id={`chat-input-${variant}`}
          className="input"
          placeholder={page.kind === 'property' ? 'Ask about this property…' : 'Ask about property, EMI, listings…'}
          value={input}
          maxLength={1500}
          onChange={(e) => setInput(e.target.value)}
          disabled={busy}
        />
        <button className="btn btn--primary" type="submit" disabled={busy || !input.trim()} aria-label="Send">
          {busy ? '…' : '➤'}
        </button>
      </form>
      <div className="chat__foot tiny muted">
        <button type="button" className="link-btn tiny" onClick={reset}>New conversation</button>
        <span>Answers may be incomplete — verify important details.</span>
      </div>
    </div>
  );
}
