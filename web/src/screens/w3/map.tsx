// Real map for CC-02 and SUP-04. OpenStreetMap raster tiles only (no coordinates go anywhere else: no address lookup, no route service).
// Everything the owner needs is drawn as vector layers (circle, circleMarker, polyline) on a plain token background, so a blocked or offline tile host costs the background and nothing else.
// Colours are design tokens read from the page at draw time; a state colour comes from the same st-* classes CC-02 already uses.
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export interface MapFence { id: string; lat_e6: number; lng_e6: number; radius_m: number; selected?: boolean; title?: string; onClick?: () => void }
export interface MapDot { id: string; lat_e6: number; lng_e6: number; cls: string; label: string; stale?: boolean; onClick?: () => void }
/** ink: in = inside the fence, out = outside, none = not judged, gap = a dashed link across a gap. */
export interface MapLine { id: string; pts: Array<[number, number]>; ink: 'in' | 'out' | 'none' | 'gap' }
/** One trail point or marker. tip is shown on hover and on click. */
export interface MapMark { id: string; lat_e6: number; lng_e6: number; ink: 'in' | 'out' | 'none' | 'start' | 'end'; tip: string; permanent?: boolean }

const ll = (lat_e6: number, lng_e6: number): L.LatLngTuple => [lat_e6 / 1e6, lng_e6 / 1e6];
const INK: Record<MapLine['ink'], string> = { in: '--chart-1', out: '--text-danger', none: '--text-muted', gap: '--text-muted' };
const MARK: Record<MapMark['ink'], string> = { in: '--chart-1', out: '--text-danger', none: '--text-muted', start: '--chart-2', end: '--accent' };
const text = (s: string) => { const d = document.createElement('span'); d.textContent = s; return d; };   // textContent, never HTML

export function GeoMap({ fences = [], dots = [], lines = [], marks = [], fitKey, height = 520, label, hint }: {
  fences?: MapFence[]; dots?: MapDot[]; lines?: MapLine[]; marks?: MapMark[];
  /** The view refits to what is drawn only when this changes, so a refresh does not undo the owner's panning. */
  fitKey: string; height?: number; label: string; hint?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef<string | null>(null);
  const [tiles, setTiles] = useState<'ok' | 'failed'>('ok');

  useEffect(() => {
    const el = box.current; if (!el) return;
    const m = L.map(el, { attributionControl: false, zoomControl: true, center: [20, 78], zoom: 4 });
    L.control.attribution({ prefix: false }).addTo(m);
    let loaded = 0;
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors' })
      .on('tileload', () => { loaded++; setTiles('ok'); })
      .on('tileerror', () => { if (!loaded) setTiles('failed'); })
      .addTo(m);
    layer.current = L.layerGroup().addTo(m); map.current = m;
    return () => { m.remove(); map.current = null; layer.current = null; fitted.current = null; };
  }, []);

  useEffect(() => {
    const m = map.current, g = layer.current, el = box.current; if (!m || !g || !el) return;
    g.clearLayers();
    const tok = (name: string) => getComputedStyle(el).getPropertyValue(name).trim() || 'currentColor';
    const probe = (cls: string) => { const p = document.createElement('span'); p.className = cls; el.appendChild(p); const c = getComputedStyle(p).getPropertyValue('--st').trim(); p.remove(); return c || tok('--text-muted'); };
    const bounds = L.latLngBounds([]);
    for (const f of fences) {
      const c = L.circle(ll(f.lat_e6, f.lng_e6), { radius: f.radius_m, className: 'gm-fence', color: tok('--border-accent'), weight: f.selected ? 3 : 2, dashArray: '6 6', fillColor: tok('--border-accent'), fillOpacity: 0.12 }).addTo(g);
      if (f.title) c.bindTooltip(text(f.title), { sticky: true });
      if (f.onClick) c.on('click', f.onClick);
      bounds.extend(c.getBounds());
    }
    for (const l of lines) { L.polyline(l.pts, { className: 'gm-seg gm-seg-' + l.ink, color: tok(INK[l.ink]), weight: 4, opacity: l.ink === 'none' ? 0.7 : 1, dashArray: l.ink === 'gap' ? '2 8' : l.ink === 'out' ? '8 6' : undefined, lineCap: 'round' }).addTo(g); l.pts.forEach(p => bounds.extend(p)); }
    for (const k of marks) {
      const big = k.ink === 'start' || k.ink === 'end';
      const c = L.circleMarker(ll(k.lat_e6, k.lng_e6), { className: 'gm-mark gm-mark-' + k.ink, radius: big ? 9 : 4, color: tok('--surface-page'), weight: 2, fillColor: tok(MARK[k.ink]), fillOpacity: 1 }).addTo(g);
      c.bindTooltip(text(k.tip), { permanent: !!k.permanent, direction: 'top', offset: [0, -4] }).bindPopup(text(k.tip));
      bounds.extend(c.getLatLng());
    }
    for (const d of dots) {
      const col = probe(d.cls);
      const c = L.circleMarker(ll(d.lat_e6, d.lng_e6), { className: 'gm-dot' + (d.stale ? ' gm-dot-stale' : ''), radius: 9, color: d.stale ? col : tok('--surface-page'), weight: d.stale ? 3 : 2, dashArray: d.stale ? '3 3' : undefined, fillColor: col, fillOpacity: d.stale ? 0.35 : 1 }).addTo(g);
      c.bindTooltip(text(d.label), { permanent: true, direction: 'right', offset: [10, 0], className: 'gm-label' });
      if (d.onClick) c.on('click', d.onClick);
      bounds.extend(c.getLatLng());
    }
    if (bounds.isValid() && fitted.current !== fitKey) { fitted.current = fitKey; m.invalidateSize(); m.fitBounds(bounds, { padding: [40, 40], maxZoom: 17 }); }
  }, [fences, dots, lines, marks, fitKey]);

  return (
    <div className="w3-map" role="group" aria-label={label}>
      <div ref={box} className="w3-map__box" style={{ height }} />
      {tiles === 'failed' ? <p className="w3-map__note" role="status">Map background could not load</p> : null}
      {hint ? <p className="w3-map__hint">{hint}</p> : null}
    </div>
  );
}
