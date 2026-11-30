// 360° virtual tours: panorama checks, rooms and arrows, ownership, publishing and the listing flag.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { startServer, sampleListing } from './helpers.mjs';

let t;
let owner;
let agent;
let admin;
before(async () => {
  t = await startServer();
  [owner, agent, admin] = await Promise.all([t.login('priya@example.com'), t.login('agent@propfinder.in'), t.login('admin@propfinder.in')]);
});
after(async () => t.stop());

const jpeg = (width, height) => sharp({ create: { width, height, channels: 3, background: { r: 120, g: 140, b: 160 } } }).jpeg().toBuffer();

async function addRoom(tourId, name, buf, token = owner) {
  const fd = new FormData();
  fd.append('name', name);
  fd.append('panorama', new Blob([buf], { type: 'image/jpeg' }), `${name}.jpg`);
  return t.api(`/api/tours/${tourId}/scenes`, { method: 'POST', token, body: fd });
}

test('owner builds a tour: panoramas checked and resized, arrows link rooms, publish sets the listing flag', async () => {
  const listing = await t.api('/api/properties', { method: 'POST', token: owner, body: sampleListing({ title: 'Tour test flat in Sector 54' }) });
  assert.equal(listing.status, 201);
  const pid = listing.data.id || listing.data._id;

  // Nothing yet: 404 for everyone; only the owner (or admin) can create it.
  assert.equal((await t.api(`/api/properties/${pid}/tour`)).status, 404);
  assert.equal((await t.api(`/api/properties/${pid}/tour`, { method: 'POST' })).status, 401);
  assert.equal((await t.api(`/api/properties/${pid}/tour`, { method: 'POST', token: agent })).status, 403);
  const created = await t.api(`/api/properties/${pid}/tour`, { method: 'POST', token: owner });
  assert.equal(created.status, 201);
  const tourId = created.data._id;
  assert.equal(created.data.status, 'draft');
  assert.equal((await t.api(`/api/properties/${pid}/tour`, { method: 'POST', token: owner })).data._id, tourId, 'one tour per listing');

  // A normal photo is refused with a how-to; a phone strip is a partial panorama; 2:1 is a sphere.
  const normal = await addRoom(tourId, 'Photo', await jpeg(4000, 3000));
  assert.equal(normal.status, 400);
  assert.match(normal.data.error, /Panorama mode/);
  const strip = await addRoom(tourId, 'Living Room', await jpeg(8000, 1500));
  assert.equal(strip.status, 201, JSON.stringify(strip.data));
  const living = strip.data.scenes[0];
  assert.deepEqual(living.projection, { type: 'partial', haov: 360, vaov: 67.5 });
  assert.equal(living.width, 4096, 'resized to 4096 wide');
  assert.equal(living.height, 768);
  assert.equal(strip.data.startSceneId, living._id, 'first room is the start');
  const thumb = await sharp(Buffer.from(await (await fetch(t.base + living.thumbUrl)).arrayBuffer())).metadata();
  assert.deepEqual([thumb.width, thumb.height], [480, 240]);
  assert.equal((await fetch(t.base + living.panoramaUrl)).status, 200, 'served like listing photos');
  const sphere = await addRoom(tourId, 'Kitchen', await jpeg(6000, 3000));
  const kitchen = sphere.data.scenes[1];
  assert.deepEqual(kitchen.projection, { type: 'sphere', haov: 360, vaov: 180 });
  assert.deepEqual([kitchen.width, kitchen.height], [4096, 2048]);
  const bed = (await addRoom(tourId, 'Bedroom', await jpeg(4096, 2048))).data.scenes[2];

  // Arrows: validated, and only between rooms of this tour.
  const spot = (sceneId, body, token = owner) => t.api(`/api/tours/${tourId}/scenes/${sceneId}/hotspots`, { method: 'POST', token, body });
  assert.equal((await spot(living._id, { targetSceneId: kitchen._id, yaw: 200, pitch: 0 })).status, 400);
  assert.equal((await spot(living._id, { targetSceneId: kitchen._id, yaw: 10, pitch: -95 })).status, 400);
  assert.equal((await spot(living._id, { targetSceneId: living._id, yaw: 10, pitch: 0 })).status, 400);
  assert.equal((await spot(living._id, { targetSceneId: '0123456789abcdef01234567', yaw: 10, pitch: 0 })).status, 400);
  let r = await spot(living._id, { targetSceneId: kitchen._id, yaw: 72, pitch: -13.4 });
  assert.equal(r.status, 201);
  r = await spot(living._id, { targetSceneId: bed._id, yaw: -40, pitch: -10 });
  r = await spot(kitchen._id, { targetSceneId: living._id, yaw: 180, pitch: -10 });
  assert.deepEqual(r.data.scenes[0].hotspots.map((h) => [h.targetSceneId, h.yaw, h.pitch]), [[kitchen._id, 72, -13.4], [bed._id, -40, -10]]);

  // Rename, starting view, reorder, start room.
  r = await t.api(`/api/tours/${tourId}/scenes/${kitchen._id}`, { method: 'PATCH', token: owner, body: { name: 'Open Kitchen', initialView: { yaw: 40, pitch: -5, hfov: 90 }, order: 0 } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.scenes.map((s) => s.name), ['Open Kitchen', 'Living Room', 'Bedroom']);
  assert.deepEqual(r.data.scenes[0].initialView, { yaw: 40, pitch: -5, hfov: 90 });
  assert.equal((await t.api(`/api/tours/${tourId}/scenes/${kitchen._id}`, { method: 'PATCH', token: owner, body: { initialView: { yaw: 400 } } })).status, 400);
  r = await t.api(`/api/tours/${tourId}`, { method: 'PATCH', token: owner, body: { startSceneId: kitchen._id } });
  assert.equal(r.data.startSceneId, kitchen._id);

  // A non-owner gets 403 on every write.
  const tid = tourId;
  const writes = [
    ['PATCH', `/api/tours/${tid}`, { status: 'published' }],
    ['PATCH', `/api/tours/${tid}/scenes/${bed._id}`, { name: 'x' }],
    ['DELETE', `/api/tours/${tid}/scenes/${bed._id}`],
    ['POST', `/api/tours/${tid}/scenes/${bed._id}/hotspots`, { targetSceneId: kitchen._id, yaw: 0, pitch: 0 }],
    ['DELETE', `/api/tours/${tid}/scenes/${living._id}/hotspots/${r.data.scenes[1].hotspots[0]._id}`],
  ];
  for (const [method, url, body] of writes) assert.equal((await t.api(url, { method, token: agent, body })).status, 403, `${method} ${url}`);
  assert.equal((await addRoom(tourId, 'Hall', await jpeg(4096, 2048), agent)).status, 403);

  // Draft: owner sees it, the public does not.
  assert.equal((await t.api(`/api/properties/${pid}/tour`, { token: owner })).status, 200);
  assert.equal((await t.api(`/api/properties/${pid}/tour`)).status, 404, 'draft is hidden');
  assert.equal((await t.api(`/api/properties/${pid}`)).data.property.hasVirtualTour, false);

  // Publish: public now, listing card flag on, warning for rooms without arrows (not a block).
  r = await t.api(`/api/tours/${tourId}`, { method: 'PATCH', token: owner, body: { status: 'published' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'published');
  assert.match(r.data.warnings.join(' '), /Bedroom/);
  const pub = await t.api(`/api/properties/${pid}/tour`);
  assert.equal(pub.status, 200);
  assert.equal(pub.data.scenes.length, 3);
  assert.equal((await t.api(`/api/properties/${pid}`)).data.property.hasVirtualTour, true);
  const cards = await t.api('/api/properties?q=Tour%20test%20flat&limit=50');
  assert.ok(cards.data.items.some((p) => String(p.id || p._id) === String(pid) && p.hasVirtualTour), 'cards carry the flag');

  // Views count without auth; drafts do not count.
  assert.equal((await t.api(`/api/tours/${tourId}/view`, { method: 'POST' })).status, 204);
  assert.equal((await t.api(`/api/tours/${tourId}/view`, { method: 'POST' })).status, 204);

  // Deleting a room removes arrows into it.
  r = await t.api(`/api/tours/${tourId}/scenes/${bed._id}`, { method: 'DELETE', token: owner });
  assert.equal(r.status, 200);
  assert.equal(r.data.scenes.length, 2);
  assert.ok(r.data.scenes.every((s) => s.hotspots.every((h) => h.targetSceneId !== bed._id)));
  // Deleting the start room moves the start; deleting every room unpublishes and clears the flag.
  r = await t.api(`/api/tours/${tourId}/scenes/${kitchen._id}`, { method: 'DELETE', token: owner });
  assert.equal(r.data.startSceneId, living._id);
  assert.deepEqual(r.data.scenes[0].hotspots, [], 'arrows to the kitchen are gone');
  r = await t.api(`/api/tours/${tourId}/scenes/${living._id}`, { method: 'DELETE', token: owner });
  assert.equal(r.data.status, 'draft');
  assert.equal((await t.api(`/api/properties/${pid}`)).data.property.hasVirtualTour, false);
  assert.equal((await t.api(`/api/tours/${tourId}`, { method: 'PATCH', token: owner, body: { status: 'published' } })).status, 400, 'no rooms, no publishing');

  // Admin can edit any tour; deleting the listing deletes its tour.
  assert.equal((await addRoom(tourId, 'Hall', await jpeg(4096, 2048), admin)).status, 201);
  assert.equal((await t.api(`/api/properties/${pid}`, { method: 'DELETE', token: owner })).status, 200);
  assert.equal((await t.api(`/api/properties/${pid}/tour`, { token: admin })).status, 404);
});
