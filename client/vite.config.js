import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Express API (and its SEO routes) served by the backend.
const API_TARGET = process.env.API_TARGET || 'http://localhost:5000';
const proxy = Object.fromEntries(['/api', '/uploads', '/sitemap.xml', '/sitemaps', '/robots.txt', '/llms.txt', '/indexnow-key.txt'].map((p) => [p, { target: API_TARGET, changeOrigin: true }]));

// In development, put the same per-page title, meta tags and JSON-LD into index.html that the
// Express server adds in production (server/src/services/seo/render.js), so view-source matches:
// head tags and the readable page content inside #root.
const seoHead = () => ({
    name: 'propfinder-seo-head',
    apply: 'serve',
    transformIndexHtml: {
        order: 'pre',
        async handler(html, ctx) {
            try {
                const res = await fetch(`${API_TARGET}/api/seo/head?path=${encodeURIComponent(ctx.originalUrl || ctx.path)}`, { signal: AbortSignal.timeout(3000) });
                if (!res.ok) return html;
                const { title, tags, body } = await res.json();
                let out = html;
                if (title) out = out.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${title.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</title>`);
                if (tags) out = out.replace(/<meta\s+name="description"[\s\S]*?\/?>/i, '').replace('</head>', () => `    ${tags}\n  </head>`);
                // Readable page content for crawlers that do not run JavaScript (the app replaces it).
                if (body) out = out.replace('<div id="root"></div>', () => `<div id="root">${body}</div>`);
                return out;
            } catch {
                return html; // API not running: plain index.html
            }
        },
    },
});

export default defineConfig({
    plugins: [react(), seoHead()],
    server: { port: 5173, proxy },
    preview: { port: 4173, proxy },
    build: {
        rollupOptions: {
            output: {
                manualChunks: {
                    react: ['react', 'react-dom', 'react-router-dom', 'react-helmet-async'],
                    map: ['leaflet', 'react-leaflet'],
                },
            },
        },
    },
    test: {
        environment: 'jsdom',
        setupFiles: ['./src/test/setup.js'],
        css: false,
    },
});