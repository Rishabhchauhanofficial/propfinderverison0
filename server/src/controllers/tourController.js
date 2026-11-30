import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import Property from '../models/Property.js';
import VirtualTour from '../models/VirtualTour.js';
import { Upload } from '../models/index.js';
import { processPanorama } from '../services/panorama.js';
import { scanImage } from '../services/phoneScan.js';
import { UPLOADS_DIR, sniff } from './uploadController.js';
import { HttpError, audit, badRequest, cleanText, forbidden, isId, notFound, wrap } from '../utils/http.js';

/*
 * 360° virtual tours: one per listing, rooms from phone panoramas, arrows between rooms.
 * Reads are public once published (and the listing is live); every write is owner or admin only.
 * Panoramas are stored like listing photos (server/uploads, served at /uploads/tours/...) and are
 * scanned for phone numbers the same way.
 */

const TOUR_DIR = path.join(UPLOADS_DIR, 'tours');
fs.mkdirSync(TOUR_DIR, { recursive: true });

const MAX_SCENES = 40;
const MAX_HOTSPOTS = 30;
const SCAN_UNAVAILABLE = 'We could not check this photo for phone numbers right now. Please try again in a minute.';

const panoramaUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 1 } }).single('panorama');

const canEdit = (req, ownerId) => Boolean(req.userId) && (req.role === 'admin' || String(ownerId) === req.userId);
const sid = (x) => String(x);

/** A number in [min, max], or a 400. */
function within(v, min, max, what) {
  const n = Number(v);
  if (v === null || v === '' || !Number.isFinite(n) || n < min || n > max) throw badRequest(`${what} must be between ${min} and ${max}.`);
  return n;
}

/** Tour JSON with rooms in their display order. */
function view(tour) {
  const t = typeof tour.toObject === 'function' ? tour.toObject() : tour;
  return { ...t, scenes: [...(t.scenes || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) };
}

async function loadForWrite(req) {
  if (!isId(req.params.tourId)) throw notFound('Tour not found.');
  const tour = await VirtualTour.findById(req.params.tourId);
  if (!tour) throw notFound('Tour not found.');
  if (!canEdit(req, tour.owner)) throw forbidden('You can only edit tours of your own listings.');
  return tour;
}

/** Cards and search read property.hasVirtualTour; keep it true only while a tour is published with rooms. */
async function syncPropertyFlag(tour) {
  const has = tour.status === 'published' && tour.scenes.length > 0;
  await Property.updateOne({ _id: tour.property }, { $set: { hasVirtualTour: has } });
}

/** Renumber orders 0..n-1 after a delete or move, so "up/down" always works. */
function renumber(tour) {
  [...tour.scenes].sort((a, b) => a.order - b.order).forEach((s, i) => {
    s.order = i;
  });
}

function removeFiles(urls) {
  for (const url of urls) {
    const m = /^\/uploads\/tours\/([\w.-]+)$/.exec(url || '');
    if (m) fs.rm(path.join(TOUR_DIR, m[1]), { force: true }, () => {});
  }
  Upload.deleteMany({ url: { $in: urls } }).catch(() => {});
}

const sceneFiles = (scene) => [scene.panoramaUrl, scene.thumbUrl];

/** Used when a listing is deleted: its tour and the panorama files go too. */
export async function deleteTourOf(propertyId) {
  const tour = await VirtualTour.findOne({ property: propertyId });
  if (!tour) return;
  removeFiles(tour.scenes.flatMap(sceneFiles));
  await tour.deleteOne();
}

/* ---------------- read ---------------- */

// GET /api/properties/:propertyId/tour — published tours are public; drafts only for the owner/admin.
export const getTour = wrap(async (req, res) => {
  if (!isId(req.params.propertyId)) throw notFound('No tour for this property.');
  const tour = await VirtualTour.findOne({ property: req.params.propertyId }).lean();
  if (!tour) throw notFound('No tour for this property.');
  if (!canEdit(req, tour.owner)) {
    const property = await Property.findById(tour.property).select('status').lean();
    if (tour.status !== 'published' || property?.status !== 'active') throw notFound('No tour for this property.');
  }
  res.json(view(tour));
});

/* ---------------- create / update ---------------- */

// POST /api/properties/:propertyId/tour — creates the draft tour (or returns the existing one).
export const createTour = wrap(async (req, res) => {
  if (!isId(req.params.propertyId)) throw notFound('Property not found.');
  const property = await Property.findById(req.params.propertyId).select('owner title').lean();
  if (!property) throw notFound('Property not found.');
  if (!canEdit(req, property.owner)) throw forbidden('You can only add a tour to your own listing.');
  const existing = await VirtualTour.findOne({ property: property._id });
  if (existing) return res.json(view(existing));
  const tour = await VirtualTour.create({ property: property._id, owner: property.owner, title: cleanText(property.title, 120) });
  await audit(req, 'tour.create', 'property', property._id);
  return res.status(201).json(view(tour));
});

// PATCH /api/tours/:tourId — { title, startSceneId, status }
export const updateTour = wrap(async (req, res) => {
  const tour = await loadForWrite(req);
  const { title, startSceneId, status } = req.body || {};
  if (title !== undefined) tour.title = cleanText(title, 120);
  if (startSceneId !== undefined) {
    if (!tour.scenes.id(String(startSceneId))) throw badRequest('Start room not found in this tour.');
    tour.startSceneId = String(startSceneId);
  }
  const warnings = [];
  if (status !== undefined) {
    if (!['draft', 'published'].includes(status)) throw badRequest('Invalid status.');
    if (status === 'published' && tour.scenes.length === 0) throw badRequest('Add at least one room before publishing.');
    tour.status = status;
    if (status === 'published' && tour.scenes.length > 1) {
      const lonely = tour.scenes.filter((s) => !s.hotspots.length).map((s) => s.name);
      if (lonely.length) warnings.push(`No arrows yet in ${lonely.join(', ')}. Visitors can still reach these rooms from the room strip.`);
    }
  }
  await tour.save();
  await syncPropertyFlag(tour);
  if (status !== undefined) await audit(req, `tour.${tour.status === 'published' ? 'publish' : 'unpublish'}`, 'property', tour.property);
  res.json({ ...view(tour), warnings });
});

/* ---------------- rooms ---------------- */

// POST /api/tours/:tourId/scenes — multipart: panorama (file), name, haov (optional)
export function addScene(req, res, next) {
  panoramaUpload(req, res, async (err) => {
    try {
      if (err) throw badRequest(err.code === 'LIMIT_FILE_SIZE' ? 'The panorama must be 25MB or smaller.' : err.message);
      const tour = await loadForWrite(req);
      if (!req.file) throw badRequest('Choose a panorama photo to upload.');
      const type = sniff(req.file.buffer);
      if (!type || !type.mime.startsWith('image/') || type.mime === 'image/gif') throw badRequest('Only image files (JPG, PNG, WebP or AVIF) are allowed.');
      if (tour.scenes.length >= MAX_SCENES) throw badRequest(`A tour can have up to ${MAX_SCENES} rooms.`);
      const name = cleanText(req.body?.name, 60) || `Room ${tour.scenes.length + 1}`;

      const { panorama, thumb, width, height, projection } = await processPanorama(req.file.buffer, { haov: req.body?.haov });
      // Same rule as listing photos: contact goes through nookdoor, so no phone numbers in pictures.
      const scan = await scanImage(panorama);
      if (scan.status === 'error') throw new HttpError(503, SCAN_UNAVAILABLE);
      if (scan.status === 'phone-found') throw new HttpError(422, `This photo shows a phone number (${scan.found.join(', ')}). Remove it and upload again.`);

      const base = `${tour._id}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
      const files = [
        { name: `${base}.jpg`, buf: panorama },
        { name: `${base}_thumb.jpg`, buf: thumb },
      ];
      for (const f of files) fs.writeFileSync(path.join(TOUR_DIR, f.name), f.buf);
      const [panoramaUrl, thumbUrl] = files.map((f) => `/uploads/tours/${f.name}`);
      await Upload.insertMany(
        files.map((f, i) => ({ name: `tours/${f.name}`, url: i ? thumbUrl : panoramaUrl, kind: 'image', owner: req.userId, originalName: cleanText(req.file.originalname, 100), mime: 'image/jpeg', size: f.buf.length, scan }))
      );

      tour.scenes.push({ name, panoramaUrl, thumbUrl, width, height, projection, order: tour.scenes.length });
      const scene = tour.scenes[tour.scenes.length - 1];
      if (!tour.startSceneId) tour.startSceneId = sid(scene._id);
      await tour.save();
      res.status(201).json(view(tour));
    } catch (e) {
      next(e);
    }
  });
}

// PATCH /api/tours/:tourId/scenes/:sceneId — { name, initialView: { yaw, pitch, hfov }, order }
export const updateScene = wrap(async (req, res) => {
  const tour = await loadForWrite(req);
  const scene = tour.scenes.id(req.params.sceneId);
  if (!scene) throw notFound('Room not found.');
  const { name, initialView, order } = req.body || {};
  if (name !== undefined) scene.name = cleanText(name, 60) || scene.name;
  if (initialView) {
    scene.initialView = {
      yaw: within(initialView.yaw ?? 0, -180, 180, 'Yaw'),
      pitch: within(initialView.pitch ?? 0, -90, 90, 'Pitch'),
      hfov: within(initialView.hfov ?? 100, 30, 120, 'Zoom'),
    };
  }
  if (order !== undefined) {
    // Move the room to that position; the others shift around it.
    const to = Math.round(within(order, 0, tour.scenes.length - 1, 'Position'));
    const list = [...tour.scenes].sort((a, b) => a.order - b.order).filter((s) => !s._id.equals(scene._id));
    list.splice(to, 0, scene);
    list.forEach((s, i) => {
      s.order = i;
    });
  }
  await tour.save();
  res.json(view(tour));
});

// DELETE /api/tours/:tourId/scenes/:sceneId — also removes arrows into the room and fixes the start room.
export const deleteScene = wrap(async (req, res) => {
  const tour = await loadForWrite(req);
  const id = String(req.params.sceneId);
  const scene = tour.scenes.id(id);
  if (!scene) throw notFound('Room not found.');
  const files = sceneFiles(scene);
  scene.deleteOne();
  tour.scenes.forEach((s) => {
    s.hotspots = s.hotspots.filter((h) => h.targetSceneId !== id);
  });
  renumber(tour);
  if (tour.startSceneId === id) {
    const first = [...tour.scenes].sort((a, b) => a.order - b.order)[0];
    tour.startSceneId = first ? sid(first._id) : undefined;
  }
  if (tour.scenes.length === 0) tour.status = 'draft';
  await tour.save();
  await syncPropertyFlag(tour);
  removeFiles(files);
  res.json(view(tour));
});

/* ---------------- arrows ---------------- */

// POST /api/tours/:tourId/scenes/:sceneId/hotspots — { type: 'link', targetSceneId, yaw, pitch } or { type: 'info', title, text, yaw, pitch }
export const addHotspot = wrap(async (req, res) => {
  const tour = await loadForWrite(req);
  const scene = tour.scenes.id(req.params.sceneId);
  if (!scene) throw notFound('Room not found.');
  const b = req.body || {};
  const type = b.type === 'info' ? 'info' : 'link';
  if (b.type !== undefined && !['link', 'info'].includes(b.type)) throw badRequest('Invalid arrow type.');
  if (scene.hotspots.length >= MAX_HOTSPOTS) throw badRequest(`A room can have up to ${MAX_HOTSPOTS} arrows.`);
  const spot = { type, yaw: within(b.yaw, -180, 180, 'Yaw'), pitch: within(b.pitch, -90, 90, 'Pitch') };
  if (type === 'link') {
    const target = String(b.targetSceneId || '');
    if (!tour.scenes.id(target)) throw badRequest('Target room not found in this tour.');
    if (target === String(req.params.sceneId)) throw badRequest('An arrow cannot point to the same room.');
    spot.targetSceneId = target;
  } else {
    spot.title = cleanText(b.title, 80);
    spot.text = cleanText(b.text, 500);
    if (!spot.title && !spot.text) throw badRequest('Add a title or text for the info point.');
  }
  scene.hotspots.push(spot);
  await tour.save();
  res.status(201).json(view(tour));
});

// DELETE /api/tours/:tourId/scenes/:sceneId/hotspots/:hotspotId
export const deleteHotspot = wrap(async (req, res) => {
  const tour = await loadForWrite(req);
  const scene = tour.scenes.id(req.params.sceneId);
  const spot = scene && scene.hotspots.id(req.params.hotspotId);
  if (!spot) throw notFound('Arrow not found.');
  spot.deleteOne();
  await tour.save();
  res.json(view(tour));
});

/* ---------------- views ---------------- */

// POST /api/tours/:tourId/view — counts a view of a published tour (rate-limited, no auth).
export const countView = wrap(async (req, res) => {
  if (isId(req.params.tourId)) await VirtualTour.updateOne({ _id: req.params.tourId, status: 'published' }, { $inc: { views: 1 } });
  res.status(204).end();
});
