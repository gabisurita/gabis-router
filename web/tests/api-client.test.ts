import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiHttpError,
  apiInspectPoint,
  apiMatchGpx,
  apiRoute,
  apiValidateProfile,
} from '../src/api-client.ts';
import {
  getRoutingEngine,
  onRoutingEngineChange,
  resolveEffectiveRoutingEngine,
  setRoutingEngine,
} from '../src/routing-engine.ts';

test('routing engine defaults to browser, notifies listeners, and forces browser in offline mode', () => {
  assert.equal(resolveEffectiveRoutingEngine('server', false), 'server');
  assert.equal(resolveEffectiveRoutingEngine('server', true), 'browser');
  assert.equal(resolveEffectiveRoutingEngine('browser', false), 'browser');
  assert.equal(resolveEffectiveRoutingEngine('browser', true), 'browser');

  const initial = getRoutingEngine();
  let changes = 0;
  const unsub = onRoutingEngineChange(() => {
    changes += 1;
  });
  try {
    setRoutingEngine('server');
    assert.equal(getRoutingEngine(), 'server');
    setRoutingEngine('server'); // no-op
    setRoutingEngine('browser');
    assert.equal(getRoutingEngine(), 'browser');
    assert.equal(changes, initial === 'server' ? 1 : 2);
  } finally {
    unsub();
    setRoutingEngine(initial);
  }
});

test('apiRoute posts expected payload and returns GeoJSON', async () => {
  let seenUrl = '';
  let seenInit: RequestInit | undefined;
  const mockFetch: typeof fetch = async (input, init) => {
    seenUrl = String(input);
    seenInit = init;
    return new Response(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {
              'track-length': '14013',
              'total-time': '2400',
              cost: '28819',
              'filtered ascend': '42',
            },
            geometry: { type: 'LineString', coordinates: [[-0.14, 51.46], [-0.05, 51.54]] },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const res = await apiRoute(
    {
      waypoints: [
        { lat: 51.46, lon: -0.14, name: 'Clapham' },
        { lat: 51.54, lon: -0.05, name: 'Hackney' },
      ],
      profile: 'custom:test',
      profileDsl: '---context:way\nassign costfactor = 1\n',
      alternativeIdx: 1,
      nogos: [{ lat: 51.5, lon: -0.1, radius: 100 }],
    },
    { baseUrl: 'https://router-api.surita.dev/', fetchFn: mockFetch },
  );

  assert.equal(seenUrl, 'https://router-api.surita.dev/api/route');
  assert.equal(seenInit?.method, 'POST');
  const sent = JSON.parse(String(seenInit?.body));
  assert.deepEqual(sent.waypoints, [
    { lat: 51.46, lon: -0.14 },
    { lat: 51.54, lon: -0.05 },
  ]);
  assert.equal(sent.profile, 'custom:test');
  assert.equal(sent.alternativeIdx, 1);
  assert.equal(sent.nogos.length, 1);
  assert.equal(res.features[0].properties['track-length'], '14013');
});

test('apiRoute parses JSON error body and Retry-After header into ApiHttpError', async () => {
  const mockFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '10' },
    });

  await assert.rejects(
    () =>
      apiRoute(
        {
          waypoints: [
            { lat: 51.46, lon: -0.14 },
            { lat: 51.54, lon: -0.05 },
          ],
          profile: 'fastbike',
        },
        { baseUrl: 'https://router-api.surita.dev', fetchFn: mockFetch },
      ),
    (err: unknown) => {
      assert.ok(err instanceof ApiHttpError);
      assert.equal(err.status, 429);
      assert.equal(err.retryAfterSec, 10);
      assert.equal(err.message, 'Rate limit exceeded');
      return true;
    },
  );
});

test('apiInspectPoint, apiValidateProfile, and apiMatchGpx call expected endpoints', async () => {
  const calls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/api/inspect')) {
      return new Response(
        JSON.stringify({
          distance_m: 1.2,
          highway: 'cycleway',
          surface: 'asphalt',
          noise_class: 1,
          traffic_class: 1,
          maxspeed: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/api/profile/validate')) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        waypoints: [
          { lat: 51.46, lon: -0.14 },
          { lat: 51.54, lon: -0.05 },
        ],
        route: { type: 'FeatureCollection', features: [] },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const info = await apiInspectPoint(-0.14, 51.46, 50, {
    baseUrl: 'https://router-api.surita.dev',
    fetchFn: mockFetch,
  });
  assert.equal(info?.highway, 'cycleway');

  const valid = await apiValidateProfile('assign costfactor = 1', {
    baseUrl: 'https://router-api.surita.dev',
    fetchFn: mockFetch,
  });
  assert.equal(valid.ok, true);

  const matched = await apiMatchGpx(
    { gpxXml: '<gpx/>', profile: 'gabis-safe-road', toleranceM: 25 },
    { baseUrl: 'https://router-api.surita.dev', fetchFn: mockFetch },
  );
  assert.equal(matched.waypoints.length, 2);
  assert.deepEqual(calls, [
    'https://router-api.surita.dev/api/inspect?lon=-0.14&lat=51.46&maxDistanceM=50',
    'https://router-api.surita.dev/api/profile/validate',
    'https://router-api.surita.dev/api/match-gpx',
  ]);
});
