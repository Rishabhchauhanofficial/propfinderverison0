import { useEffect, useRef, useState } from 'react';
import { tourApi } from '../../api/client.js';
import TourViewer from './TourViewer.jsx';
import './tour.css';

const sid = (x) => String(x);

/**
 * "360° Tour" section of a listing page. Renders nothing unless the listing has a published tour.
 * Loaded lazily (and only when property.hasVirtualTour), so the viewer library ships only with tours.
 */
export default function PropertyTour({ propertyId }) {
  const [tour, setTour] = useState(null);
  const [current, setCurrent] = useState(null);
  const viewerRef = useRef(null);
  const tracked = useRef(false);

  useEffect(() => {
    let live = true;
    setTour(null);
    tourApi
      .get(propertyId)
      .then((t) => {
        if (!live || t.status !== 'published' || !t.scenes?.length) return;
        setTour(t);
        if (!tracked.current) {
          tracked.current = true;
          tourApi.trackView(t._id);
        }
      })
      .catch(() => {}); // no tour: nothing to show
    return () => {
      live = false;
    };
  }, [propertyId]);

  if (!tour) return null;
  const scene = tour.scenes.find((s) => sid(s._id) === current);
  const rooms = tour.scenes.length;

  return (
    <section className="panel" aria-labelledby="tour-title">
      <div className="tour-section__head">
        <h2 id="tour-title" className="panel__title">360° Tour</h2>
        <span className="small muted">{rooms} {rooms === 1 ? 'room' : 'rooms'} · drag to look around{rooms > 1 ? ', tap the arrows to walk' : ''}</span>
      </div>
      <div className="tour-stage">
        <TourViewer tour={tour} onSceneChange={setCurrent} viewerRef={viewerRef} />
        {scene && <div className="tour-stage__badge">{scene.name}</div>}
      </div>
      {rooms > 1 && (
        <div className="tour-rooms" role="list" aria-label="Rooms">
          {tour.scenes.map((s) => (
            <button key={s._id} type="button" role="listitem" className="tour-room" aria-current={sid(s._id) === current} onClick={() => viewerRef.current?.loadScene(sid(s._id))}>
              <img src={s.thumbUrl} alt="" loading="lazy" width="148" height="74" />
              <span>{s.name}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
