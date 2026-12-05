import { haversine } from './geo.ts';
import type { LatLon, RouteResponse } from '../types.ts';

export interface ComparedRoute {
  name: string;
  distanceM: number;
  ascentM: number;
  descentM: number;
  durationS?: number;
  /** [lon, lat, ele?] */
  coordinates: number[][];
  /** Distance from start per vertex in meters */
  dist: number[];
  /** Elevation per vertex in meters */
  ele: number[];
  geojson: GeoJSON.FeatureCollection;
}

export function computeFilteredElevation(ele: number[]): { ascentM: number; descentM: number } {
  if (ele.length < 2) return { ascentM: 0, descentM: 0 };
  let ascentM = 0;
  let ehb = 0;
  const ELEVATION_FILTER_M = -5;
  for (let i = 1; i < ele.length; i++) {
    const dh = ele[i] - ele[i - 1];
    ehb += dh;
    if (ehb > 0) {
      ascentM += ehb;
      ehb = 0;
    } else if (ehb < ELEVATION_FILTER_M) {
      ehb = ELEVATION_FILTER_M;
    }
  }
  const netM = ele[ele.length - 1] - ele[0];
  const descentM = Math.max(0, ascentM - netM);
  return { ascentM, descentM };
}

export function parseGpx(xmlText: string): ComparedRoute {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'text/xml');
  const parserError = doc.querySelector('parsererror');
  if (parserError) {
    throw new Error('Invalid GPX XML format');
  }

  const nameEl = doc.querySelector('trk > name') || doc.querySelector('metadata > name') || doc.querySelector('name');
  const name = nameEl?.textContent?.trim() || 'Recorded Route';

  let ptEls = Array.from(doc.querySelectorAll('trkpt'));
  if (ptEls.length === 0) ptEls = Array.from(doc.querySelectorAll('rtept'));
  if (ptEls.length === 0) ptEls = Array.from(doc.querySelectorAll('wpt'));

  if (ptEls.length < 2) {
    throw new Error('GPX contains fewer than 2 route points');
  }

  const coordinates: number[][] = [];
  const ele: number[] = [];
  const timestamps: number[] = [];
  const dist: number[] = [0];

  for (const el of ptEls) {
    const lat = parseFloat(el.getAttribute('lat') || '');
    const lon = parseFloat(el.getAttribute('lon') || '');
    if (isNaN(lat) || isNaN(lon)) continue;

    const eleEl = el.querySelector('ele');
    const altitude = eleEl ? parseFloat(eleEl.textContent || '') : undefined;
    const timeEl = el.querySelector('time');
    const timeMs = timeEl ? Date.parse(timeEl.textContent || '') : NaN;

    if (altitude !== undefined && !isNaN(altitude)) {
      coordinates.push([lon, lat, altitude]);
      ele.push(altitude);
    } else {
      coordinates.push([lon, lat]);
      ele.push(ele.length > 0 ? ele[ele.length - 1] : 0);
    }

    if (!isNaN(timeMs)) {
      timestamps.push(timeMs);
    }

    if (coordinates.length > 1) {
      const prev = coordinates[coordinates.length - 2];
      const curr = coordinates[coordinates.length - 1];
      const d = haversine(prev[1], prev[0], curr[1], curr[0]);
      dist.push(dist[dist.length - 1] + d);
    }
  }

  if (coordinates.length < 2) {
    throw new Error('Valid coordinates in GPX fewer than 2 points');
  }

  const distanceM = dist[dist.length - 1] || 0;
  const { ascentM, descentM } = computeFilteredElevation(ele);

  let durationS: number | undefined;
  if (timestamps.length >= 2) {
    const totalMs = timestamps[timestamps.length - 1] - timestamps[0];
    if (totalMs > 0) durationS = Math.round(totalMs / 1000);
  }

  const geojson: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          name,
          distanceM,
          ascentM,
          descentM,
          durationS,
        },
        geometry: {
          type: 'LineString',
          coordinates,
        },
      },
    ],
  };

  return {
    name,
    distanceM,
    ascentM,
    descentM,
    durationS,
    coordinates,
    dist,
    ele,
    geojson,
  };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface RawGpxTrackPoint {
  lat: number;
  lon: number;
  ele?: number;
  timeMs?: number;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Pure GPX point extractor (works in both Browser and Node without DOMParser).
 * Preserves exact lat, lon, elevation, and timestamps from `<trkpt>`, `<rtept>`, or `<wpt>`.
 */
export function parseGpxPoints(xmlText: string): { name: string; points: RawGpxTrackPoint[] } {
  const nameMatch =
    /<trk[^>]*>[\s\S]*?<name>([\s\S]*?)<\/name>/i.exec(xmlText) ||
    /<metadata[^>]*>[\s\S]*?<name>([\s\S]*?)<\/name>/i.exec(xmlText) ||
    /<name>([\s\S]*?)<\/name>/i.exec(xmlText);
  const name = nameMatch ? decodeXmlEntities(nameMatch[1].trim()) || 'Uploaded GPX' : 'Uploaded GPX';

  for (const tag of ['trkpt', 'rtept', 'wpt'] as const) {
    const pts: RawGpxTrackPoint[] = [];
    const re = new RegExp(`<${tag}\\b([^>]*)(?:/>|>([\\s\\S]*?)</${tag}>)`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = re.exec(xmlText)) !== null) {
      const attrs = m[1] || '';
      const body = m[2] || '';
      const latM = /\blat\s*=\s*["']([^"']+)["']/i.exec(attrs);
      const lonM = /\blon\s*=\s*["']([^"']+)["']/i.exec(attrs);
      if (!latM || !lonM) continue;
      const lat = Number(latM[1]);
      const lon = Number(lonM[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

      const eleM = /<ele>([\s\S]*?)<\/ele>/i.exec(body);
      const eleVal = eleM ? Number(eleM[1].trim()) : NaN;
      const timeM = /<time>([\s\S]*?)<\/time>/i.exec(body);
      const timeMs = timeM ? Date.parse(timeM[1].trim()) : NaN;

      const pt: RawGpxTrackPoint = { lat, lon };
      if (Number.isFinite(eleVal)) pt.ele = eleVal;
      if (Number.isFinite(timeMs)) pt.timeMs = timeMs;
      pts.push(pt);
    }
    if (pts.length >= 2) {
      return { name, points: pts };
    }
  }

  throw new Error('GPX contains fewer than 2 valid route points');
}

/**
 * Loads an uploaded GPX track directly as a RouteResponse without rerouting,
 * preserving exact geometry and elevation so `export(load(route))` reproduces the track identically.
 */
export function gpxToOriginalRoute(xmlText: string): {
  name: string;
  waypoints: LatLon[];
  route: RouteResponse;
} {
  const { name, points } = parseGpxPoints(xmlText);
  const coordinates: number[][] = [];
  const eleSeries: number[] = [];
  let totalDistM = 0;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.ele !== undefined) {
      coordinates.push([p.lon, p.lat, p.ele]);
      eleSeries.push(p.ele);
    } else {
      coordinates.push([p.lon, p.lat]);
      eleSeries.push(eleSeries.length > 0 ? eleSeries[eleSeries.length - 1] : 0);
    }
    if (i > 0) {
      totalDistM += haversine(points[i - 1].lat, points[i - 1].lon, p.lat, p.lon);
    }
  }

  const { ascentM } = computeFilteredElevation(eleSeries);
  const firstTime = points.find((p) => p.timeMs !== undefined)?.timeMs;
  const lastTime = [...points].reverse().find((p) => p.timeMs !== undefined)?.timeMs;
  const durationS =
    firstTime !== undefined && lastTime !== undefined && lastTime > firstTime
      ? Math.round((lastTime - firstTime) / 1000)
      : Math.round(totalDistM / (15 / 3.6)); // 15 km/h fallback

  const first = points[0];
  const last = points[points.length - 1];
  const waypoints: LatLon[] = [
    { lat: first.lat, lon: first.lon },
    { lat: last.lat, lon: last.lon },
  ];

  const route: RouteResponse = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          'track-length': String(Math.round(totalDistM)),
          'total-time': String(durationS),
          cost: '0',
          'filtered ascend': String(Math.round(ascentM)),
          segments: [],
          isRawOriginalGpx: true,
        },
        geometry: {
          type: 'LineString',
          coordinates,
        },
      },
    ],
  };

  return { name, waypoints, route };
}

export function routeToGpx(geojson: GeoJSON.FeatureCollection, trackName: string): string {
  const feat = geojson.features[0];
  if (!feat || !feat.geometry) {
    return '';
  }

  const props = (feat.properties || {}) as Record<string, any>;
  const lengthM = Number(props['track-length']) || 0;
  const distKm = (lengthM / 1000).toFixed(2);
  const timeMin = Math.round((Number(props['total-time']) || 0) / 60);
  const ascendM = Math.round(Number(props['filtered ascend']) || 0);

  const coords = (feat.geometry as GeoJSON.LineString).coordinates || [];
  const trkpts = coords
    .map(([lon, lat, ele]) => {
      const eleXml =
        ele !== undefined && ele !== null
          ? `\n        <ele>${Number(ele).toFixed(2)}</ele>`
          : '';
      return `      <trkpt lat="${Number(lat).toFixed(6)}" lon="${Number(lon).toFixed(6)}">${eleXml}\n      </trkpt>`;
    })
    .join('\n');

  const escapedName = escapeXml(trackName);

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="gabis-router"
  xmlns="http://www.topografix.com/GPX/1/1"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata>
    <name>${escapedName}</name>
    <desc>Distance: ${distKm} km, Time: ${timeMin} min, Ascend: ${ascendM} m</desc>
  </metadata>
  <trk>
    <name>${escapedName}</name>
    <desc>Distance: ${distKm} km, Time: ${timeMin} min, Ascend: ${ascendM} m</desc>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>`;
}

export async function downloadGpxFile(content: string, filename: string): Promise<void> {
  if (typeof window !== 'undefined' && window.AndroidNative?.exportGpx) {
    if (window.AndroidNative.exportGpx(content, filename)) {
      return;
    }
  }

  if (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() && typeof navigator !== 'undefined' && navigator.share) {
    try {
      const file = new File([content], filename, { type: 'application/gpx+xml' });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        return;
      }
    } catch (err: any) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }

  const blob = new Blob([content], { type: 'application/gpx+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

