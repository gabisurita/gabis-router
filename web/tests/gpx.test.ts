import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import initWasm, { WasmRouter } from '../src/pkg/rsrouter_wasm.js';
import { PROFILE_ORDER, type GpxMatchReport } from '../src/types.ts';
import {
  computeFilteredElevation,
  gpxToOriginalRoute,
  parseGpxPoints,
  routeToGpx,
} from '../src/utils/gpx.ts';
import { buildRelaxedProfileDsl } from '../src/utils/robustness.ts';

const PROFILES_DIR = path.resolve(import.meta.dirname, '../public/profiles');
const WASM_PATH = path.resolve(import.meta.dirname, '../src/pkg/rsrouter_wasm_bg.wasm');
const SEGMENTS_DIR = path.resolve(import.meta.dirname, '../../data/segments4');
const HAS_RD5_DATA = fs.existsSync(path.join(SEGMENTS_DIR, 'W5_N50.rd5'));

describe('computeFilteredElevation', () => {
  it('accumulates gentle climbs with < 0.5 m steps without dropping them', () => {
    // 100 steps of +0.3 m = +30 m climb
    const ele = Array.from({ length: 101 }, (_, i) => i * 0.3);
    const { ascentM, descentM } = computeFilteredElevation(ele);
    assert.ok(Math.abs(ascentM - 30) < 1e-6);
    assert.ok(Math.abs(descentM) < 1e-6);
  });

  it('filters out small elevation ripples smaller than the 5 m hysteresis band', () => {
    // Climb 20 m, dip 2 m, climb 2 m (within 5 m deadband), then descend 20 m
    const ele = [100, 120, 118, 120, 100];
    const { ascentM, descentM } = computeFilteredElevation(ele);
    assert.equal(ascentM, 20);
    assert.equal(descentM, 20);
  });

  it('counts climb after a descent exceeding the 5 m hysteresis threshold', () => {
    // Start 100, climb to 120 (+20), descend to 110 (-10, saturates -5 filter), climb to 125 (+10 after clearing -5)
    const ele = [100, 120, 110, 125];
    const { ascentM, descentM } = computeFilteredElevation(ele);
    assert.equal(ascentM, 30);
    assert.equal(descentM, 5);
  });
});

describe('routeToGpx', () => {
  it('escapes XML special characters and formats coordinates and elevation', () => {
    const geojson: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {
            'track-length': 12345,
            'total-time': 1800,
            'filtered ascend': 250,
          },
          geometry: {
            type: 'LineString',
            coordinates: [
              [8.681495, 49.41461, 112.4],
              [8.686507, 49.41943, 118.9],
            ],
          },
        },
      ],
    };

    const gpx = routeToGpx(geojson, 'Ride & <Test> "1"');
    assert.ok(gpx.includes('<name>Ride &amp; &lt;Test&gt; &quot;1&quot;</name>'));
    assert.ok(gpx.includes('Distance: 12.35 km, Time: 30 min, Ascend: 250 m'));
    assert.ok(gpx.includes('<trkpt lat="49.414610" lon="8.681495">'));
    assert.ok(gpx.includes('<ele>112.40</ele>'));
  });

  it('preserves exact geometry and elevation through route == export(load(route)) for original GPX load', () => {
    const inputGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1">
  <trk>
    <name>Off-network Cut-through</name>
    <trkseg>
      <trkpt lat="51.419890" lon="-0.161610"><ele>24.50</ele></trkpt>
      <trkpt lat="51.421500" lon="-0.163200"><ele>29.25</ele></trkpt>
      <trkpt lat="51.424000" lon="-0.165000"><ele>35.00</ele></trkpt>
    </trkseg>
  </trk>
</gpx>`;

    const loaded = gpxToOriginalRoute(inputGpx);
    const reexported = routeToGpx(loaded.route, loaded.name);

    const origPts = parseGpxPoints(inputGpx).points;
    const roundTripPts = parseGpxPoints(reexported).points;
    assert.equal(roundTripPts.length, origPts.length);
    for (let i = 0; i < origPts.length; i++) {
      assert.equal(roundTripPts[i].lat.toFixed(6), origPts[i].lat.toFixed(6));
      assert.equal(roundTripPts[i].lon.toFixed(6), origPts[i].lon.toFixed(6));
      assert.equal(roundTripPts[i].ele?.toFixed(2), origPts[i].ele?.toFixed(2));
    }
  });
});

describe('GPX map-matching fidelity, forbidden detection, and relaxation', () => {
  it('buildRelaxedProfileDsl compiles cleanly across all 8 built-in profiles', async () => {
    await initWasm({ module_or_path: fs.readFileSync(WASM_PATH) });
    const router = new WasmRouter();
    router.load_lookups(fs.readFileSync(path.join(PROFILES_DIR, 'lookups.dat'), 'utf8'));
    for (const profileId of PROFILE_ORDER) {
      const baseDsl = fs.readFileSync(path.join(PROFILES_DIR, `${profileId}.brf`), 'utf8');
      const relaxed = buildRelaxedProfileDsl(baseDsl);
      assert.doesNotThrow(
        () => router.load_profile(`custom:relaxed-${profileId}`, relaxed),
        `Relaxed DSL failed to compile for ${profileId}`,
      );
      router.remove_profile(`custom:relaxed-${profileId}`);
    }
  });

  it(
    'reports forbidden sections when profile blocks uploaded GPX and reproduces route when relaxed',
    { skip: !HAS_RD5_DATA },
    async () => {
      await initWasm({ module_or_path: fs.readFileSync(WASM_PATH) });
      const router = new WasmRouter();
      router.set_segment_reader(
        (name: string) => {
          const p = path.join(SEGMENTS_DIR, `${name}.rd5`);
          return fs.existsSync(p) ? fs.statSync(p).size : 0;
        },
        (name: string, start: number, end: number) => {
          const p = path.join(SEGMENTS_DIR, `${name}.rd5`);
          const len = end - start;
          const buf = Buffer.allocUnsafe(len);
          const fd = fs.openSync(p, 'r');
          try {
            fs.readSync(fd, buf, 0, len, start);
          } finally {
            fs.closeSync(fd);
          }
          return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        },
      );
      router.load_lookups(fs.readFileSync(path.join(PROFILES_DIR, 'lookups.dat'), 'utf8'));

      const gravelDsl = fs.readFileSync(path.join(PROFILES_DIR, 'gabis-lite-gravel.brf'), 'utf8');
      const fastDsl = fs.readFileSync(path.join(PROFILES_DIR, 'gabis-fast-city.brf'), 'utf8');
      const strictDsl = fastDsl.replace(
        '---context:node',
        'assign costfactor = if highway=path|bridleway|track|footway then 10000 else costfactor\n\n---context:node',
      );
      const relaxedDsl = buildRelaxedProfileDsl(strictDsl);

      router.load_profile('gabis-lite-gravel', gravelDsl);
      router.load_profile('gabis-fast-city', fastDsl);
      router.load_profile('custom:strict', strictDsl);
      router.load_profile('custom:relaxed', relaxedDsl);

      // 1. Same-profile export -> load -> export round-trip stays identical
      const fastOrig = JSON.parse(
        router.route('-0.16161,51.41989|-0.12522,51.53458', 'gabis-fast-city', 0, undefined),
      );
      const fastGpx = routeToGpx(fastOrig, 'Fast Round-Trip');
      const fastMatched = JSON.parse(
        router.match_gpx_waypoints(fastGpx, 'gabis-fast-city', 15.0),
      ) as { waypoints: unknown[]; route: GeoJSON.FeatureCollection; report: GpxMatchReport };
      assert.equal(fastMatched.report.deviations.length, 0);
      assert.ok(fastMatched.report.maxDeviationM <= 5);
      assert.equal(
        Number((fastMatched.route.features[0].properties as Record<string, unknown>)['track-length']),
        Number((fastOrig.features[0].properties as Record<string, unknown>)['track-length']),
      );

      // 2. Uploaded GPX crossing ways forbidden by `custom:strict` triggers forbidden_way report
      const gravelOrig = JSON.parse(
        router.route('-0.16161,51.41989|-0.2428,51.4565', 'gabis-lite-gravel', 0, undefined),
      );
      const gravelGpx = routeToGpx(gravelOrig, 'Wimbledon Common');
      const strictMatched = JSON.parse(
        router.match_gpx_waypoints(gravelGpx, 'custom:strict', 15.0),
      ) as { waypoints: unknown[]; route: GeoJSON.FeatureCollection; report: GpxMatchReport };
      assert.equal(strictMatched.report.hasForbiddenSections, true);
      assert.ok(strictMatched.report.deviations.length >= 1);
      assert.ok(
        strictMatched.report.deviations.some((d) => d.reason === 'forbidden_way'),
        `Expected forbidden_way deviation, got: ${JSON.stringify(strictMatched.report.deviations)}`,
      );

      // 3. Relaxing `custom:strict` reproduces the original route cleanly
      const relaxedMatched = JSON.parse(
        router.match_gpx_waypoints(gravelGpx, 'custom:relaxed', 10.0),
      ) as { waypoints: unknown[]; route: GeoJSON.FeatureCollection; report: GpxMatchReport };
      assert.equal(relaxedMatched.report.deviations.length, 0);
      assert.ok(
        relaxedMatched.report.maxDeviationM <= 20,
        `Expected relaxed maxDeviationM <= 20, got ${relaxedMatched.report.maxDeviationM}`,
      );
      const origLen = Number(
        (gravelOrig.features[0].properties as Record<string, unknown>)['track-length'],
      );
      const relaxedLen = Number(
        (relaxedMatched.route.features[0].properties as Record<string, unknown>)['track-length'],
      );
      assert.ok(
        Math.abs(relaxedLen - origLen) <= 15,
        `Expected relaxed route length within 15 m of ${origLen}, got ${relaxedLen}`,
      );
    },
  );
});
