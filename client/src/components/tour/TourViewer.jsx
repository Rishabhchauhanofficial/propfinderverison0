import { useEffect, useRef } from 'react';
import 'pannellum/build/pannellum.css';
import 'pannellum/build/pannellum.js'; // sets window.pannellum
import './tour.css';

/*
 * 360° viewer (Pannellum). Rooms are scenes, arrows are scene hotspots. The viewer is created once per
 * tour; added/removed rooms and arrows are synced into it (addScene / addHotSpot / removeHotSpot) so the
 * view does not jump while the owner edits. Only pages that show a tour import this file (lazy chunks).
 */

const sid = (x) => String(x);
export const normYaw = (y) => ((((y + 180) % 360) + 360) % 360) - 180;

function arrowTooltip(div, label) {
  div.innerHTML =
    '<span class="tour-hs__ring"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg></span><span class="tour-hs__label"></span>';
  div.querySelector('.tour-hs__label').textContent = label;
  div.setAttribute('title', label);
}
function infoTooltip(div, { title, text }) {
  div.innerHTML = '<span class="tour-hs__ring tour-hs__ring--info">i</span><span class="tour-hs__label"><b></b><br><span></span></span>';
  div.querySelector('b').textContent = title || '';
  div.querySelector('.tour-hs__label span').textContent = text || '';
}

function labelFor(h, tour) {
  const target = tour.scenes.find((s) => sid(s._id) === h.targetSceneId);
  return `Go to ${target ? target.name : 'next room'}`;
}
function toHotspot(h, tour) {
  if (h.type === 'info') {
    return { id: sid(h._id), pitch: h.pitch, yaw: h.yaw, cssClass: 'tour-hs', createTooltipFunc: infoTooltip, createTooltipArgs: { title: h.title, text: h.text } };
  }
  return { id: sid(h._id), pitch: h.pitch, yaw: h.yaw, type: 'scene', sceneId: h.targetSceneId, cssClass: 'tour-hs', createTooltipFunc: arrowTooltip, createTooltipArgs: labelFor(h, tour) };
}
function toScene(s, tour) {
  const c = {
    title: s.name,
    panorama: s.panoramaUrl,
    yaw: s.initialView?.yaw ?? 0,
    pitch: s.initialView?.pitch ?? 0,
    hfov: s.initialView?.hfov ?? 100,
    hotSpots: (s.hotspots || []).map((h) => toHotspot(h, tour)),
  };
  // Phone panorama strip: 360° wide, not tall. Never show the black outside the photo.
  // avoidShowingBackground needs the pitch limits (Pannellum does not derive them from vaov; without
  // them the zoom becomes NaN and the view is blank). A strip narrower than 360° also limits yaw.
  if (s.projection?.type === 'partial') {
    const { haov, vaov } = s.projection;
    Object.assign(c, { haov, vaov, vOffset: 0, avoidShowingBackground: true, minHfov: 40, minPitch: -vaov / 2, maxPitch: vaov / 2 });
    if (haov < 360) Object.assign(c, { minYaw: -haov / 2, maxYaw: haov / 2 });
  }
  return c;
}
function buildConfig(tour) {
  const scenes = {};
  tour.scenes.forEach((s) => {
    scenes[sid(s._id)] = toScene(s, tour);
  });
  const first = tour.scenes.some((s) => sid(s._id) === tour.startSceneId) ? tour.startSceneId : sid(tour.scenes[0]._id);
  return {
    default: { firstScene: first, sceneFadeDuration: 700, autoLoad: true, autoRotate: -2, autoRotateInactivityDelay: 8000, compass: false, showFullscreenCtrl: true, showControls: true },
    scenes,
  };
}
// { sceneId: { hotspotId: signature } }: what is in the viewer, to sync changes without recreating it.
function snapshot(tour) {
  const out = {};
  tour.scenes.forEach((s) => {
    const m = {};
    (s.hotspots || []).forEach((h) => {
      m[sid(h._id)] = `${h.targetSceneId}|${h.yaw}|${h.pitch}|${h.type === 'info' ? `${h.title}${h.text}` : labelFor(h, tour)}`;
    });
    out[sid(s._id)] = m;
  });
  return out;
}

/**
 * tour           tour JSON from the API
 * editable       clicks (not drags) on the panorama call onPlace({ sceneId, yaw, pitch })
 * onSceneChange  (sceneId) => void
 * viewerRef      receives the Pannellum viewer (getYaw, getPitch, getHfov, loadScene…)
 */
export default function TourViewer({ tour, editable = false, onPlace, onSceneChange, viewerRef, className = '' }) {
  const el = useRef(null);
  const v = useRef(null);
  const rendered = useRef({});
  const cb = useRef({});
  cb.current = { onPlace, onSceneChange, editable };
  const hasScenes = Boolean(tour?.scenes?.length);

  useEffect(() => {
    if (!hasScenes || !el.current) return undefined;
    const viewer = window.pannellum.viewer(el.current, buildConfig(tour));
    v.current = viewer;
    if (viewerRef) viewerRef.current = viewer;
    rendered.current = snapshot(tour);
    viewer.on('scenechange', (id) => cb.current.onSceneChange?.(id));
    viewer.on('load', () => cb.current.onSceneChange?.(viewer.getScene()));
    return () => {
      viewer.destroy();
      v.current = null;
      if (viewerRef) viewerRef.current = null;
    };
  }, [tour?._id, hasScenes]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const viewer = v.current;
    if (!viewer || !tour) return;
    const prev = rendered.current;
    const next = snapshot(tour);
    tour.scenes.forEach((s) => {
      const id = sid(s._id);
      if (!prev[id]) viewer.addScene(id, toScene(s, tour));
    });
    Object.keys(prev).forEach((id) => {
      if (next[id]) return;
      if (viewer.getScene() === id && tour.scenes[0]) {
        viewer.loadScene(sid(tour.scenes[0]._id));
        setTimeout(() => viewer.removeScene(id), 1200);
      } else viewer.removeScene(id);
    });
    tour.scenes.forEach((s) => {
      const id = sid(s._id);
      if (!prev[id]) return; // a new scene was added with its arrows
      const before = prev[id];
      const after = next[id];
      Object.keys(before).forEach((hid) => before[hid] !== after[hid] && viewer.removeHotSpot(hid, id));
      (s.hotspots || []).forEach((h) => {
        const hid = sid(h._id);
        if (before[hid] !== after[hid]) viewer.addHotSpot(toHotspot(h, tour), id);
      });
    });
    rendered.current = next;
  }, [tour]);

  // Click to place an arrow; a drag (turning the view) or a click on an arrow/control does not.
  useEffect(() => {
    const node = el.current;
    if (!node) return undefined;
    let down = null;
    const onDown = (e) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e) => {
      const c = cb.current;
      if (!c.editable || !down || !v.current) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved > 6 || e.target.closest('.pnlm-hotspot-base, .pnlm-controls, .pnlm-controls-container')) return;
      const [pitch, yaw] = v.current.mouseEventToCoords(e);
      c.onPlace?.({ sceneId: v.current.getScene(), pitch: Number(pitch.toFixed(2)), yaw: Number(normYaw(yaw).toFixed(2)) });
    };
    node.addEventListener('pointerdown', onDown, true);
    node.addEventListener('pointerup', onUp, true);
    return () => {
      node.removeEventListener('pointerdown', onDown, true);
      node.removeEventListener('pointerup', onUp, true);
    };
  }, [hasScenes]);

  if (!hasScenes) return <div className={`tour-viewer tour-viewer--empty ${className}`}>Add a room to start the tour.</div>;
  return <div ref={el} className={`tour-viewer${editable ? ' is-editing' : ''} ${className}`} role="application" aria-label="360° view. Drag to look around." />;
}
