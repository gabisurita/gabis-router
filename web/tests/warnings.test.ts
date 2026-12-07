import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractRouteWarnings,
  PROHIBITION_COLOR_RED,
  WARNING_COLOR_YELLOW,
} from '../src/utils/warnings.ts';

const HEADER_ROW = [
  'Longitude',
  'Latitude',
  'Elevation',
  'Distance',
  'CostPerKm',
  'ElevCost',
  'TurnCost',
  'NodeCost',
  'InitialCost',
  'WayTags',
  'NodeTags',
  'Time',
  'Energy',
];

function makeMsgRow(distM: number, wayTags: string, nodeTags = '', nodeCost = 0): unknown[] {
  return [0, 51500000, 10, distM, 1000, 0, 0, nodeCost, 0, wayTags, nodeTags, 10, 100];
}

function makeStraightRoute(rows: unknown[][]): GeoJSON.FeatureCollection {
  const coords: number[][] = [[0.0, 51.0, 10]];
  let totalM = 0;
  for (const r of rows) {
    totalM += Number(r[3]) || 0;
    const dLat = totalM / 111132.0;
    coords.push([0.0, 51.0 + dLat, 10]);
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          'track-length': totalM,
          messages: [HEADER_ROW, ...rows],
        },
        geometry: {
          type: 'LineString',
          coordinates: coords,
        },
      },
    ],
  };
}

test('extractRouteWarnings detects dismount warnings and ignores short crossings', () => {
  const route = makeStraightRoute([
    makeMsgRow(200, 'highway=residential'),
    makeMsgRow(10, 'highway=footway footway=crossing'), // < 18m isolated crossing -> ignored
    makeMsgRow(100, 'highway=residential'),
    makeMsgRow(80, 'highway=footway'), // 80m footway -> dismount warning
    makeMsgRow(150, 'highway=residential'),
    makeMsgRow(45, 'highway=residential oneway=yes reversedirection=yes'), // wrong-way -> dismount
    makeMsgRow(60, 'highway=residential oneway=yes oneway:bicycle=no reversedirection=yes'), // contraflow allowed -> no warning
  ]);

  const warnings = extractRouteWarnings(route);
  assert.deepEqual(
    warnings.map((w) => w.kind),
    ['dismount', 'dismount'],
  );
  assert.ok(warnings[0].detail.includes('Footway'));
  assert.equal(warnings[0].distanceM, 80);
  assert.ok(warnings[1].detail.includes('Wrong-way'));
  assert.equal(warnings[1].distanceM, 45);
});

test('extractRouteWarnings separates high-speed roads from heavy-traffic low-speed roads and ignores short <100m junctions', () => {
  const route = makeStraightRoute([
    makeMsgRow(60, 'highway=motorway'), // motorway prohibition -> high_speed_road even under 100m
    makeMsgRow(200, 'highway=residential'),
    makeMsgRow(50, 'highway=trunk maxspeed=96'), // < 100m trunk junction -> ignored
    makeMsgRow(200, 'highway=residential'),
    makeMsgRow(140, 'highway=trunk maxspeed=96'), // >= 100m fast trunk -> high_speed_road
    makeMsgRow(200, 'highway=trunk lit=yes maxspeed=48'), // urban lit 30mph trunk without heavy traffic -> no warning
    makeMsgRow(150, 'highway=primary maxspeed=96 estimated_traffic_class=5'), // >= 100m 60mph busy road -> high_speed_road
    makeMsgRow(150, 'highway=primary maxspeed=96 estimated_traffic_class=5 cycleway=track'), // has cycle track -> no warning
    makeMsgRow(160, 'highway=primary maxspeed=32 estimated_traffic_class=6'), // 20mph heavy traffic -> heavy_traffic (NOT high_speed_road)
    makeMsgRow(160, 'highway=primary maxspeed=32 estimated_traffic_class=6 busway=lane'), // bus lane -> no warning
  ]);

  const warnings = extractRouteWarnings(route);
  assert.deepEqual(
    warnings.map((w) => w.kind),
    ['high_speed_road', 'high_speed_road', 'high_speed_road', 'heavy_traffic'],
  );
  assert.ok(warnings[0].detail.includes('Motorway'));
  assert.equal(warnings[0].isProhibition, true);
  assert.equal(warnings[0].color, PROHIBITION_COLOR_RED);
  assert.ok(warnings[1].detail.includes('trunk'));
  assert.equal(warnings[1].isProhibition, false);
  assert.equal(warnings[1].color, WARNING_COLOR_YELLOW);
  assert.ok(warnings[2].detail.includes('Fast busy road'));
  assert.equal(warnings[2].isProhibition, false);
  assert.equal(warnings[2].color, WARNING_COLOR_YELLOW);
  assert.equal(warnings[3].label, 'Heavy Traffic');
  assert.ok(warnings[3].detail.includes('20 mph'));
  assert.equal(warnings[3].isProhibition, false);
  assert.equal(warnings[3].color, WARNING_COLOR_YELLOW);
});

test('extractRouteWarnings detects ferry and ford crossings from way and node tags', () => {
  const route = makeStraightRoute([
    makeMsgRow(300, 'route=ferry'),
    makeMsgRow(200, 'highway=unclassified'),
    makeMsgRow(25, 'highway=unclassified ford=yes'),
    makeMsgRow(200, 'highway=unclassified', 'ford=stepping_stones', 50),
  ]);

  const warnings = extractRouteWarnings(route);
  assert.deepEqual(
    warnings.map((w) => w.kind),
    ['ferry_ford', 'ferry_ford', 'ferry_ford'],
  );
  assert.ok(warnings[0].detail.includes('Ferry'));
  assert.ok(warnings[1].detail.includes('Ford'));
  assert.ok(warnings[2].detail.includes('Ford'));
});

test('extractRouteWarnings detects steps and node barriers', () => {
  const route = makeStraightRoute([
    makeMsgRow(30, 'highway=steps'),
    makeMsgRow(200, 'highway=path', 'barrier=stile', 200),
  ]);

  const warnings = extractRouteWarnings(route);
  assert.deepEqual(
    warnings.map((w) => w.kind),
    ['steps_barrier', 'steps_barrier'],
  );
  assert.ok(warnings[0].detail.includes('Steps'));
  assert.ok(warnings[1].detail.includes('stile'));
});

test('extractRouteWarnings detects dangerous junctions only on Class 6+ uncontrolled crossings from minor roads', () => {
  const route = makeStraightRoute([
    makeMsgRow(150, 'highway=bridleway', 'estimated_crossing_class=6'), // Class 6 from bridleway -> warning
    makeMsgRow(18, 'highway=residential', 'estimated_crossing_class=6'), // dual carriageway 2nd lane -> merges with above
    makeMsgRow(200, 'highway=primary', 'estimated_crossing_class=6'), // major road riding through -> ignored
    makeMsgRow(150, 'highway=residential', 'estimated_crossing_class=6 highway=traffic_signals'), // signalised -> ignored
    makeMsgRow(150, 'highway=unclassified', 'estimated_crossing_class=5'), // Class 5 -> ignored
    makeMsgRow(150, 'highway=unclassified', 'estimated_crossing_class=4'), // Class 4 -> ignored
  ]);

  const warnings = extractRouteWarnings(route);
  assert.deepEqual(
    warnings.map((w) => w.kind),
    ['dangerous_junction'],
  );
  assert.ok(warnings[0].detail.includes('Class 6'));
});

test('extractRouteWarnings detects motor road tunnels and ignores short underpasses or separated cycle tracks', () => {
  const route = makeStraightRoute([
    makeMsgRow(25, 'highway=tertiary tunnel=yes'), // < 50m railway bridge underpass -> ignored
    makeMsgRow(200, 'highway=residential'),
    makeMsgRow(120, 'highway=secondary tunnel=yes'), // >= 50m motor road tunnel -> warning
    makeMsgRow(200, 'highway=primary tunnel=yes cycleway=track'), // separated cycle track -> ignored
    makeMsgRow(1483, 'highway=primary tunnel=yes bicycle=unknown cycleway=no'), // Rotherhithe Tunnel -> prohibition warning
  ]);

  const warnings = extractRouteWarnings(route);
  assert.deepEqual(
    warnings.map((w) => w.kind),
    ['road_tunnel', 'road_tunnel'],
  );
  assert.equal(warnings[0].distanceM, 120);
  assert.equal(warnings[0].isProhibition, false);
  assert.equal(warnings[0].color, WARNING_COLOR_YELLOW);
  assert.equal(warnings[1].distanceM, 1483);
  assert.equal(warnings[1].isProhibition, true);
  assert.equal(warnings[1].color, PROHIBITION_COLOR_RED);
  assert.ok(warnings[1].detail.includes('discouraged'));
});

test('extractRouteWarnings detects short out-and-back U-turn rollbacks and matches nearby via waypoints', () => {
  const coords: number[][] = [
    [0.0, 51.0, 10],
    [0.0, 51.001, 10],
    [0.0, 51.002, 10],
    [0.00065, 51.002, 10], // ~45m east spur tip
    [0.0, 51.002, 10], // retraced back to main road
    [0.0, 51.003, 10],
    [0.0, 51.004, 10],
  ];
  const route: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          'track-length': 550,
          messages: [HEADER_ROW],
        },
        geometry: {
          type: 'LineString',
          coordinates: coords,
        },
      },
    ],
  };

  const waypoints = [
    { lat: 51.0, lon: 0.0 },
    { lat: 51.002, lon: 0.00066 },
    { lat: 51.004, lon: 0.0 },
  ];

  const warnings = extractRouteWarnings(route, waypoints);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'rollback');
  assert.equal(warnings[0].waypointIndex, 1);
  assert.ok(warnings[0].detail.includes('Waypoint 1'));
});

test('extractRouteWarnings merges consecutive heavy_traffic warnings across <=500m gaps', () => {
  const route = makeStraightRoute([
    makeMsgRow(500, 'highway=residential'),
    makeMsgRow(250, 'highway=primary maxspeed=32 estimated_traffic_class=6'), // 500..750
    makeMsgRow(150, 'highway=primary maxspeed=32 estimated_traffic_class=6 busway=lane'), // 150m bus-lane gap
    makeMsgRow(200, 'highway=primary maxspeed=48 estimated_traffic_class=6'), // 900..1100
    makeMsgRow(420, 'highway=primary estimated_traffic_class=6 cycleway=lane'), // 420m cycle-lane gap
    makeMsgRow(300, 'highway=primary estimated_traffic_class=6'), // 1520..1820
    makeMsgRow(600, 'highway=residential'), // >500m gap -> next should stay separate
    makeMsgRow(180, 'highway=primary estimated_traffic_class=6'), // 2420..2600
    makeMsgRow(300, 'highway=residential'),
    makeMsgRow(60, 'highway=primary estimated_traffic_class=6'), // <100m crossing -> still ignored
    makeMsgRow(200, 'highway=residential'),
    makeMsgRow(60, 'highway=primary estimated_traffic_class=6'), // <100m crossing -> still ignored
  ]);

  const warnings = extractRouteWarnings(route);
  assert.equal(warnings.length, 2);
  assert.equal(warnings[0].kind, 'heavy_traffic');
  assert.equal(warnings[0].from, 500);
  assert.equal(warnings[0].to, 1820);
  assert.equal(warnings[0].distanceM, 750); // 250 + 200 + 300 actual flagged meters
  assert.equal(warnings[1].kind, 'heavy_traffic');
  assert.equal(warnings[1].from, 2420);
  assert.equal(warnings[1].to, 2600);
  assert.equal(warnings[1].distanceM, 180);
});
