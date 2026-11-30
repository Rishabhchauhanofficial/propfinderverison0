// Footer/home links that follow the listings, ordered by the visitor's approximate location.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, sampleListing } from './helpers.mjs';

const DELHI = '28.65,77.23';
const KANPUR = '26.45,80.33';
const AGRA = '27.18,78.01';

let t;
let owner;
before(async () => {
  t = await startServer();
  owner = await t.login('priya@example.com');
});
after(() => t.stop());

const explore = (geo) => t.api('/api/explore', { headers: geo ? { 'x-test-geo': geo } : {} });

test('explore: places with listings, nearest to the visitor first', async () => {
  const fromDelhi = await explore(DELHI);
  assert.equal(fromDelhi.status, 200);
  assert.equal(fromDelhi.data.here.approximate, true);
  assert.equal(fromDelhi.data.near.name, 'Delhi');
  assert.equal(fromDelhi.data.cities[0].label, 'Property for sale in Delhi');
  assert.equal(fromDelhi.data.cities[0].path, '/property-for-sale-in-delhi');
  assert.ok(fromDelhi.data.cities.length <= 5);
  assert.ok(!fromDelhi.data.cities.some((c) => c.name === 'Kanpur'), 'no listings in Kanpur yet, so it is not offered');
  assert.ok(fromDelhi.data.localities.length > 0 && fromDelhi.data.localities.length <= 5);
  assert.ok(fromDelhi.data.fresh.every((f) => f.path.startsWith('/property-in-')));

  // A visitor in Kanpur, with nothing listed there, still gets the nearest places that have listings.
  const kanpurEmpty = await explore(KANPUR);
  assert.notEqual(kanpurEmpty.data.near.name, 'Kanpur');

  // A listing in Kanpur puts Kanpur first for that visitor straight away.
  const created = await t.api('/api/properties', {
    method: 'POST',
    token: owner,
    body: sampleListing({ title: 'Kanpur house', city: 'Kanpur', locality: 'Swaroop Nagar', state: 'Uttar Pradesh', location: { lat: 26.4796, lng: 80.3196 } }),
  });
  assert.equal(created.status, 201);
  const kanpur = await explore(KANPUR);
  assert.equal(kanpur.data.near.name, 'Kanpur');
  assert.equal(kanpur.data.cities[0].path, '/property-for-sale-in-kanpur');
  assert.ok(kanpur.data.fresh.some((f) => f.name === 'Kanpur house'));

  // From Agra (nothing listed), Kanpur now appears, ahead of far-away cities.
  const agra = await explore(AGRA);
  const order = agra.data.cities.map((c) => c.name);
  assert.ok(order.includes('Kanpur') && order.indexOf('Kanpur') < order.indexOf('Mumbai'), order.join(', '));

  // No location: India-wide, busiest first.
  const anywhere = await explore(null);
  assert.equal(anywhere.data.here, null);
  assert.ok(anywhere.data.cities.length > 0);
});

test('search: from=lat,lng lists nearest first without dropping anything', async () => {
  const all = await t.api('/api/properties?listingType=sale&limit=50');
  const near = await t.api(`/api/properties?listingType=sale&limit=50&from=${KANPUR}`);
  assert.equal(near.data.sort, 'nearest');
  assert.equal(near.data.total, all.data.total, 'a sort, not a filter');
  assert.equal(near.data.items[0].city, 'Kanpur');
  const place = await t.api('/api/properties?location=kanpur');
  assert.ok(place.data.items.every((p) => p.city === 'Kanpur'));
});
