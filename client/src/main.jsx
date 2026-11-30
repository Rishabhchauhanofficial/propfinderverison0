import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import 'leaflet/dist/leaflet.css';
import './styles.css';
import './theme.css';
import './ui.css';

import App from './App.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { ToastProvider } from './context/ToastContext.jsx';
import { ShortlistProvider } from './context/ShortlistContext.jsx';
import { ChatProvider } from './context/ChatContext.jsx';

// The server puts this page's meta tags and JSON-LD in the HTML for crawlers (data-ssr);
// from here on react-helmet manages the head, so drop them to avoid duplicates.
document.querySelectorAll('[data-ssr]').forEach((n) => n.remove());

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <HelmetProvider>
      <BrowserRouter>
        <AuthProvider>
          <ToastProvider>
            <ShortlistProvider>
              <ChatProvider>
                <App />
              </ChatProvider>
            </ShortlistProvider>
          </ToastProvider>
        </AuthProvider>
      </BrowserRouter>
    </HelmetProvider>
  </StrictMode>
);
