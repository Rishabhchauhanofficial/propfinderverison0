import { useEffect, useRef, useState } from 'react';
import { getMarketing } from '../api/client.js';
import { formatINR, propertyPath } from '../utils/format.js';

/*
 * Share a listing on social media. Each network gets the listing link tagged with UTM parameters
 * (utm_source=<network>, utm_medium=social, utm_campaign=listing_share) so visits show up per
 * network in analytics. The caption comes from the listing's marketing copy (AI-written when an AI
 * key is set) and can be edited before sharing. Instagram has no web share link: copy the caption
 * and post it from the app.
 */
const NETWORKS = [
  ['whatsapp', 'WhatsApp', (url, text) => `https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`],
  ['facebook', 'Facebook', (url) => `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`],
  ['x', 'X (Twitter)', (url, text) => `https://twitter.com/intent/tweet?text=${encodeURIComponent(text.slice(0, 230))}&url=${encodeURIComponent(url)}`],
  ['linkedin', 'LinkedIn', (url) => `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`],
  ['telegram', 'Telegram', (url, text) => `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`],
  ['pinterest', 'Pinterest', (url, text, image) => `https://pinterest.com/pin/create/button/?url=${encodeURIComponent(url)}&description=${encodeURIComponent(text.slice(0, 480))}${image ? `&media=${encodeURIComponent(image)}` : ''}`],
  ['email', 'Email', (url, text, _image, title) => `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(`${text}\n\n${url}`)}`],
];

const tagged = (base, source) => `${base}?utm_source=${source}&utm_medium=social&utm_campaign=listing_share`;
const absolute = (u) => (!u ? '' : /^https?:/.test(u) ? u : `${window.location.origin}${u.startsWith('/') ? '' : '/'}${u}`);

export default function ShareMenu({ property }) {
  const [open, setOpen] = useState(false);
  const [caption, setCaption] = useState('');
  const [state, setState] = useState('');
  const ref = useRef(null);
  const base = `${window.location.origin}${propertyPath(property)}`;
  const image = absolute(property.images?.[0]);
  const where = [property.locality, property.city].filter(Boolean).join(', ');
  const placeNamed = property.locality && property.title.toLowerCase().includes(property.locality.toLowerCase());
  const fallback = `${property.title} – ${formatINR(property.price, property.listingType)}${where && !placeNamed ? ` in ${where}` : ''}. Photos, price insights and RERA status on nookdoor.`;

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next && !caption) {
      setCaption(fallback);
      setState('Writing caption…');
      try {
        const m = await getMarketing(property._id || property.id);
        if (m?.socialCaption) setCaption(m.socialCaption);
        setState('');
      } catch {
        setState('');
      }
    }
  }

  const copy = async (text, done) => {
    try {
      await navigator.clipboard.writeText(text);
      setState(done);
    } catch {
      setState('Copy failed: select the text and copy it.');
    }
  };

  return (
    <span className="share-menu" ref={ref}>
      <button type="button" className="btn btn--outline btn--sm" aria-expanded={open} onClick={toggle}>Share</button>
      {open && (
        <div className="share-menu__panel" role="dialog" aria-label={`Share ${property.title}`}>
          <label className="small">
            Caption
            <textarea className="input" rows={4} value={caption} maxLength={600} onChange={(e) => setCaption(e.target.value)} />
          </label>
          <div className="share-menu__nets">
            {NETWORKS.map(([key, label, build]) => (
              <a key={key} className={`share-net share-net--${key}`} href={build(tagged(base, key), caption, image, property.title)} target="_blank" rel="noopener noreferrer">
                {label}
              </a>
            ))}
          </div>
          <div className="share-menu__copy">
            <button type="button" className="link-btn small" onClick={() => copy(tagged(base, 'copy'), 'Link copied.')}>Copy link</button>
            <button type="button" className="link-btn small" onClick={() => copy(`${caption}\n${tagged(base, 'instagram')}`, 'Caption copied: paste it in Instagram.')}>Copy for Instagram</button>
            {typeof navigator !== 'undefined' && navigator.share && (
              <button type="button" className="link-btn small" onClick={() => navigator.share({ title: property.title, text: caption, url: tagged(base, 'native') }).catch(() => {})}>More…</button>
            )}
          </div>
          {state && <p className="tiny muted" role="status">{state}</p>}
        </div>
      )}
    </span>
  );
}
