import { createContext, useCallback, useContext, useMemo, useState } from 'react';

/*
 * Lets pages tell the assistant what the user is looking at: the open property (`contextProperty`)
 * and, for pages with more to say such as search results, `pageContext` = { path, kind, title, filters, itemIds }.
 * Whether the widget is open survives a page reload (sessionStorage).
 */
const ChatContext = createContext(null);
const OPEN_KEY = 'nd_chat_open';

const readOpen = () => {
  try {
    return window.sessionStorage.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
};

export function ChatProvider({ children }) {
  const [contextProperty, setContextProperty] = useState(null); // { id, title }
  const [pageContext, setPageContext] = useState(null);
  const [open, setOpenState] = useState(readOpen);
  const [pendingMessage, setPendingMessage] = useState('');

  const setOpen = useCallback((v) => {
    setOpenState(v);
    try {
      window.sessionStorage.setItem(OPEN_KEY, v ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  }, []);

  const ask = useCallback(
    (message) => {
      setPendingMessage(message);
      setOpen(true);
    },
    [setOpen]
  );

  const value = useMemo(
    () => ({ contextProperty, setContextProperty, pageContext, setPageContext, open, setOpen, pendingMessage, setPendingMessage, ask }),
    [contextProperty, pageContext, open, setOpen, pendingMessage, ask]
  );
  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat() {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChat must be used inside <ChatProvider>');
  return ctx;
}

/** What kind of screen a path is, for the assistant. */
export function pageKindOf(pathname) {
  const p = pathname || '/';
  if (p === '/') return 'home';
  if (/^\/dashboard\/properties\/[^/]+\/tour/.test(p)) return 'tour-editor';
  if (p.startsWith('/dashboard')) return 'dashboard';
  if (p === '/post' || /^\/property\/[^/]+\/edit/.test(p)) return 'post';
  if (/^\/(home-loans|property-value-calculator|rent-receipt-generator|emi-calculator)/.test(p)) return 'tools';
  if (p.startsWith('/projects')) return 'project';
  if (p.startsWith('/locality/')) return 'locality';
  if (p.startsWith('/saved')) return 'saved';
  if (p.startsWith('/compare')) return 'compare';
  if (/^\/(profile|login|register|forgot-password|reset-password)/.test(p)) return 'account';
  if (/^\/(rera|methodology|contact|assistant)/.test(p)) return 'guide';
  if (/^\/(buy|rent|commercial|search)(\/|$)/.test(p) || /-for-(sale|rent)(-in-|$)/.test(p)) return 'search';
  return 'other';
}
