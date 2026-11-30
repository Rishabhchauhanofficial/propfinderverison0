import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { errorMessage, tourApi } from '../api/client.js';
import Loader from '../components/Loader.jsx';
import TourViewer from '../components/tour/TourViewer.jsx';
import { useToast } from '../context/ToastContext.jsx';
import '../components/tour/tour.css';

const sid = (x) => String(x);
const MAX_MB = 25;
const NOT_A_PANORAMA = "Use your phone's Panorama mode and turn a full circle, or upload a 2:1 photo sphere.";

/** Width/height of a picked file, read in the browser, so a normal photo is refused before a long upload. */
function imageRatio(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve(img.naturalWidth / img.naturalHeight);
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      resolve(null); // formats the browser cannot preview (e.g. HEIC): let the server decide
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

/** /dashboard/properties/:id/tour: the owner builds the 360° tour of a listing. */
export default function TourEditorPage() {
  const { id } = useParams();
  const toast = useToast();
  const [tour, setTour] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [currentId, setCurrentId] = useState(null);
  const [target, setTarget] = useState('');
  const [newName, setNewName] = useState('');
  const [progress, setProgress] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const viewerRef = useRef(null);
  const fileRef = useRef(null);

  useEffect(() => {
    let live = true;
    tourApi
      .get(id)
      .catch((e) => (e?.response?.status === 404 ? tourApi.create(id) : Promise.reject(e)))
      .then((t) => live && setTour(t))
      .catch((e) => live && setLoadError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [id]);

  const scenes = useMemo(() => tour?.scenes || [], [tour]);
  const current = scenes.find((s) => sid(s._id) === currentId) || scenes.find((s) => sid(s._id) === tour?.startSceneId) || scenes[0];
  const others = useMemo(() => scenes.filter((s) => current && sid(s._id) !== sid(current._id)), [scenes, current]);
  useEffect(() => {
    if (!others.some((s) => sid(s._id) === target)) setTarget(others[0] ? sid(others[0]._id) : '');
  }, [others, target]);

  /** Runs a change; the API answers with the whole tour. */
  async function run(fn, okMsg) {
    setError('');
    setBusy(true);
    try {
      const t = await fn();
      if (t) setTour(t);
      if (okMsg) toast.show(okMsg, 'success');
      return t;
    } catch (e) {
      setError(errorMessage(e));
      return null;
    } finally {
      setBusy(false);
    }
  }

  function onPlace({ sceneId, yaw, pitch }) {
    if (busy) return;
    if (!target) {
      setError('Add a second room first, so the arrow has somewhere to go.');
      return;
    }
    const to = scenes.find((s) => sid(s._id) === target);
    run(() => tourApi.addHotspot(tour._id, sceneId, { type: 'link', targetSceneId: target, yaw, pitch }), `Arrow to ${to?.name || 'the room'} added.`);
  }

  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    if (file.size > MAX_MB * 1024 * 1024) return setError(`The panorama must be ${MAX_MB}MB or smaller.`);
    const ratio = await imageRatio(file);
    if (ratio && ratio < 1.85) return setError(`This looks like a normal photo (${ratio.toFixed(2)}:1). ${NOT_A_PANORAMA}`);
    setProgress(0);
    try {
      const t = await tourApi.uploadScene(tour._id, file, newName.trim(), setProgress);
      setTour(t);
      const added = t.scenes.reduce((a, b) => (new Date(b.createdAt) > new Date(a.createdAt) ? b : a));
      toast.show(`${added.name} added.${t.scenes.length > 1 ? ' Now place arrows to connect it.' : ''}`, 'success');
      setNewName('');
      setCurrentId(sid(added._id));
      viewerRef.current?.loadScene(sid(added._id));
    } catch (err) {
      setError(errorMessage(err));
    }
    setProgress(null);
  }

  function saveStartView() {
    const v = viewerRef.current;
    if (!v || !current) return;
    const yaw = Math.max(-180, Math.min(180, v.getYaw()));
    const pitch = Math.max(-90, Math.min(90, v.getPitch()));
    const hfov = Math.max(30, Math.min(120, v.getHfov()));
    run(() => tourApi.updateScene(tour._id, current._id, { initialView: { yaw, pitch, hfov } }), `Starting view saved for ${current.name}.`);
  }

  async function togglePublish() {
    const publish = tour.status !== 'published';
    const t = await run(() => tourApi.update(tour._id, { status: publish ? 'published' : 'draft' }), publish ? 'Tour published on your listing.' : 'Tour unpublished.');
    t?.warnings?.forEach((w) => toast.show(w, 'info'));
  }

  if (loadError) {
    return (
      <div className="container section">
        <div className="empty-state">
          <h1>Tour unavailable</h1>
          <p className="alert alert--error">{loadError}</p>
          <Link to="/dashboard" className="btn btn--outline">Back to my listings</Link>
        </div>
      </div>
    );
  }
  if (!tour) {
    return (
      <div className="container section">
        <Loader label="Loading tour…" />
      </div>
    );
  }

  const published = tour.status === 'published';
  const lonely = scenes.length > 1 ? scenes.filter((s) => !s.hotspots.length) : [];

  return (
    <div className="container section">
      <Helmet>
        <title>360° Tour | nookdoor</title>
        <meta name="robots" content="noindex" />
      </Helmet>

      <header className="page-head">
        <p className="small"><Link to="/dashboard">← My listings</Link></p>
        <h1>360° Tour{tour.title ? `: ${tour.title}` : ''}</h1>
        <p className="muted">Add one panorama per room, then click a doorway in each room to place an arrow to the next one. Publish when it is ready.</p>
      </header>

      <div className="tour-editor">
        <div className="tour-editor__main">
          <div className="tour-stage">
            <TourViewer tour={tour} editable onPlace={onPlace} onSceneChange={setCurrentId} viewerRef={viewerRef} />
            {current && <div className="tour-stage__hint">{others.length ? 'Click a doorway to place an arrow · drag to turn' : 'Drag to turn · add another room to place arrows'}</div>}
          </div>
          {scenes.length > 0 && (
            <div className="tour-rooms" role="list" aria-label="Rooms">
              {scenes.map((s) => (
                <button key={s._id} type="button" role="listitem" className="tour-room" aria-current={current && sid(s._id) === sid(current._id)} onClick={() => viewerRef.current?.loadScene(sid(s._id))}>
                  <img src={s.thumbUrl} alt="" width="148" height="74" />
                  <span>{s.name}{sid(s._id) === tour.startSceneId ? ' · Start' : ''}</span>
                  <small>{s.hotspots.length} {s.hotspots.length === 1 ? 'arrow' : 'arrows'}</small>
                </button>
              ))}
            </div>
          )}
        </div>

        <aside className="tour-panel" aria-label="Tour settings">
          <section>
            <div className="tour-row tour-row--between">
              <h3>{published ? 'Published' : 'Draft'}</h3>
              <button type="button" className={`btn btn--sm ${published ? 'btn--outline' : 'btn--primary'}`} disabled={!scenes.length || busy} onClick={togglePublish}>
                {published ? 'Unpublish' : 'Publish tour'}
              </button>
            </div>
            {!scenes.length && <p className="small muted">Add at least one room to publish.</p>}
            {lonely.length > 0 && <p className="small muted">No arrows yet in {lonely.map((s) => s.name).join(', ')}. Visitors can still reach these rooms from the room strip.</p>}
          </section>

          {error && <p className="alert alert--error" role="alert">{error}</p>}

          {current && (
            <section>
              <h3>Arrows in {current.name}</h3>
              <label htmlFor="tour-target">Arrow leads to</label>
              <select id="tour-target" className="select" value={target} onChange={(e) => setTarget(e.target.value)} disabled={!others.length}>
                {!others.length && <option value="">Add another room first</option>}
                {others.map((s) => <option key={s._id} value={sid(s._id)}>{s.name}</option>)}
              </select>
              <ul className="tour-list">
                {current.hotspots.length === 0 && <li className="muted">No arrows yet. Click a doorway in the view to add one.</li>}
                {current.hotspots.map((h) => (
                  <li key={h._id}>
                    <span>→ {scenes.find((s) => sid(s._id) === h.targetSceneId)?.name || 'Info point'}</span>
                    <button type="button" className="link-btn" disabled={busy} onClick={() => run(() => tourApi.deleteHotspot(tour._id, current._id, h._id))}>Remove</button>
                  </li>
                ))}
              </ul>
              <div className="tour-row">
                <button type="button" className="btn btn--outline btn--sm" disabled={busy} onClick={saveStartView}>Use current view as starting view</button>
                {sid(current._id) !== tour.startSceneId && (
                  <button type="button" className="btn btn--outline btn--sm" disabled={busy} onClick={() => run(() => tourApi.update(tour._id, { startSceneId: sid(current._id) }), `${current.name} is now the first room.`)}>Start tour here</button>
                )}
              </div>
            </section>
          )}

          {scenes.length > 0 && (
            <section>
              <h3>Rooms</h3>
              <ul className="tour-list">
                {scenes.map((s, i) => (
                  <li key={s._id}>
                    <input
                      key={s.name}
                      className="input"
                      aria-label={`Name of room ${i + 1}`}
                      defaultValue={s.name}
                      maxLength={60}
                      onBlur={(e) => {
                        const name = e.target.value.trim();
                        if (name && name !== s.name) run(() => tourApi.updateScene(tour._id, s._id, { name }));
                        else e.target.value = s.name;
                      }}
                      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                    />
                    <span className="tour-row">
                      <button type="button" className="tour-icon-btn" aria-label={`Move ${s.name} up`} disabled={i === 0 || busy} onClick={() => run(() => tourApi.updateScene(tour._id, s._id, { order: i - 1 }))}>↑</button>
                      <button type="button" className="tour-icon-btn" aria-label={`Move ${s.name} down`} disabled={i === scenes.length - 1 || busy} onClick={() => run(() => tourApi.updateScene(tour._id, s._id, { order: i + 1 }))}>↓</button>
                      {confirmDelete === s._id ? (
                        <button type="button" className="link-btn text-bad" onClick={() => { setConfirmDelete(null); run(() => tourApi.deleteScene(tour._id, s._id), `${s.name} deleted.`); }}>Confirm</button>
                      ) : (
                        <button type="button" className="link-btn" aria-label={`Delete ${s.name}`} disabled={busy} onClick={() => setConfirmDelete(s._id)}>Delete</button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h3>Add a room</h3>
            <input className="input" placeholder="Room name, e.g. Balcony" aria-label="New room name" value={newName} maxLength={60} onChange={(e) => setNewName(e.target.value)} />
            <button type="button" className="tour-drop" disabled={progress !== null} onClick={() => fileRef.current?.click()}>
              {progress !== null ? (progress < 100 ? `Uploading… ${progress}%` : 'Processing panorama…') : 'Choose a panorama photo'}
            </button>
            {progress !== null && <div className="tour-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><span style={{ width: `${progress}%` }} /></div>}
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/avif" hidden onChange={onFile} />
            <p className="small muted">A phone panorama (full turn) or a 2:1 photo sphere, up to {MAX_MB}MB. Photos showing a phone number are refused.</p>
            <details className="tour-guide">
              <summary>How to shoot with your phone</summary>
              <ol>
                <li>Stand in the middle of the room and switch the camera to <b>Panorama</b> mode.</li>
                <li>Hold the phone upright at chest height. Lock exposure by long-pressing the screen.</li>
                <li>Turn slowly on the spot for a full circle, rotating the phone rather than walking around it.</li>
                <li>Keep people and pets out of the frame. Turn on all the lights.</li>
                <li>Repeat in every room, then connect the rooms with arrows.</li>
              </ol>
            </details>
          </section>
        </aside>
      </div>
    </div>
  );
}
