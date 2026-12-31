import { CandlestickSeries, createChart, HistogramSeries, type UTCTimestamp } from 'lightweight-charts';
import { decode, HeatmapLayer } from './heatmap';
import { gradient, isPalette, lookup } from './palettes';
import { SOURCES, type Row } from './sources';

type Candle = { time: UTCTimestamp; open: number; high: number; low: number; close: number; volume: number };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const sourceEl = $<HTMLSelectElement>('source');
const symbolEl = $<HTMLSelectElement>('symbol');
const thresholdEl = $<HTMLInputElement>('threshold');
const paletteEl = $<HTMLSelectElement>('palette');
const opacityEl = $<HTMLInputElement>('opacity');
const profileEl = $<HTMLInputElement>('profile');

const chart = createChart($('chart'), {
  autoSize: true,
  layout: { background: { color: 'transparent' }, textColor: '#9ca3af' },
  grid: { vertLines: { visible: false }, horzLines: { visible: false } },
  rightPriceScale: { borderColor: '#2a2e39' },
  timeScale: { borderColor: '#2a2e39', timeVisible: true },
  crosshair: { mode: 0 },
});
const series = chart.addSeries(CandlestickSeries, {
  upColor: '#26a69a', downColor: '#ef5350', wickUpColor: '#26a69a', wickDownColor: '#ef5350', borderVisible: false,
  // Margen vertical extra para que se vean los muros por encima y por debajo.
  autoscaleInfoProvider: (original: () => any) => {
    const info = original();
    if (info?.priceRange) {
      const pad = info.priceRange.maxValue * 0.05;
      info.priceRange.minValue -= pad;
      info.priceRange.maxValue += pad;
    }
    return info;
  },
});
const volume = chart.addSeries(HistogramSeries, {
  priceScaleId: 'volume', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false,
});
chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.9, bottom: 0 } });
const bar = (c: Candle) => ({ time: c.time, value: c.volume, color: c.close >= c.open ? '#26a69a99' : '#ef535099' });
const layer = new HeatmapLayer($<HTMLCanvasElement>('heat'), chart, series);

/** Una hora sin vela en la fuente queda como hueco para no desplazar el mapa. */
type Point = Candle | { time: UTCTimestamp };

const HOUR = 3600;
let candles: Point[] = [];
let stop: (() => void) | undefined; // detiene el directo actual
let generation = 0; // descarta respuestas de una selección anterior
let updatedAt: Date | undefined;
let mapSource = '';

const toCandle = ([t, open, high, low, close, volume]: Row): Candle =>
  ({ time: t as UTCTimestamp, open, high, low, close, volume });

const isCandle = (p: Point): p is Candle => 'close' in p;

function setSeries() {
  series.setData(candles);
  volume.setData(candles.map((p) => (isCandle(p) ? bar(p) : p)));
}

function push(candle: Candle) {
  let last = candles.at(-1);
  if (last && candle.time < last.time) return;
  while (last && candle.time - last.time > HOUR) {
    last = { time: (last.time + HOUR) as UTCTimestamp };
    candles.push(last);
    series.update(last);
  }
  if (last?.time === candle.time) candles[candles.length - 1] = candle;
  else candles.push(candle);
  series.update(candle);
  volume.update(bar(candle));
  layer.sweep(candle.low, candle.high);
}

function setLive(on: boolean, text: string) {
  $('live').className = on ? 'text-green-500' : 'text-gray-500';
  $('live').title = text;
}

/** Sustituye las velas del mapa por las de la fuente, sobre la misma rejilla horaria. */
function merge(grid: Candle[], rows: Row[]): Point[] {
  if (!grid.length) return rows.map(toCandle);
  const byTime = new Map(rows.map((r) => [r[0], toCandle(r)]));
  const times = grid.map((c) => c.time as number);
  const end = Math.max(times.at(-1)!, rows.at(-1)![0]);
  for (let t = times.at(-1)! + HOUR; t <= end; t += HOUR) times.push(t);
  const merged: Point[] = times.map((t) => byTime.get(t) ?? { time: t as UTCTimestamp });
  while (merged.length && !isCandle(merged.at(-1)!)) merged.pop();
  return merged;
}

/** Mantiene viva la última vela: WebSocket si la fuente lo tiene, si no consultas periódicas. */
function connect(id: string, symbol: string, gen: number) {
  stop?.();
  const source = SOURCES[id];
  let timer: number | undefined;
  const apply = (row: Row) => {
    if (gen !== generation) return;
    push(toCandle(row));
    setLive(true, `${source.label} en vivo`);
  };
  if (source.stream) {
    let close: () => void;
    const open = () => {
      close = source.stream!(symbol, apply, () => {
        setLive(false, `${source.label} desconectado, reintentando`);
        timer = window.setTimeout(open, 5000);
      });
    };
    open();
    stop = () => { clearTimeout(timer); close(); };
  } else {
    let active = true;
    const tick = async () => {
      try {
        const rows = await source.load(symbol, 3);
        if (active) rows.forEach(apply);
      } catch {
        if (active) setLive(false, `${source.label} no responde`);
      }
      if (active) timer = window.setTimeout(tick, source.poll);
    };
    timer = window.setTimeout(tick, source.poll);
    if (source.poll! >= 60_000) setLive(false, `${source.label}: el workflow la actualiza cada 30 min`);
    stop = () => { active = false; clearTimeout(timer); };
  }
}

function showAge() {
  if (!updatedAt) return;
  const minutes = (Date.now() - updatedAt.getTime()) / 60000;
  const el = $('updated');
  el.textContent = `Mapa ${updatedAt.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })} · ${mapSource}`;
  el.className = minutes > 90 ? 'text-amber-400' : 'text-gray-400';
  el.title = `Generado el ${updatedAt.toLocaleString('es')}`;
}

function resetView() {
  const visible = window.innerWidth < 640 ? 72 : 180;
  chart.priceScale('right').applyOptions({ autoScale: true });
  chart.timeScale().setVisibleLogicalRange({ from: candles.length - visible, to: candles.length + visible * 0.3 });
}

async function load(keepView = false) {
  const gen = ++generation;
  const symbol = symbolEl.value;
  const id = sourceEl.value;
  const range = keepView ? chart.timeScale().getVisibleLogicalRange() : null;
  stop?.();
  setLive(false, 'Conectando…');
  $('notice').classList.add('hidden');
  $('updated').textContent = 'Cargando…';
  if (!keepView) {
    candles = [];
    setSeries();
    layer.setData(undefined);
  }
  const url = `${import.meta.env.BASE_URL.replace(/\/?$/, '/')}data/heatmap_${symbol}.json?t=${Date.now()}`;
  const [map, rows] = await Promise.allSettled([
    fetch(url, { cache: 'no-store' }).then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }),
    SOURCES[id].load(symbol, 300),
  ]);
  if (gen !== generation) return;

  let grid: Candle[] = [];
  const problems: string[] = [];
  if (map.status === 'fulfilled') {
    const json = map.value;
    grid = (json.candles as number[][]).map((c) => toCandle([c[0], c[1], c[2], c[3], c[4], c[5] ?? 0]));
    layer.setData(decode(json.heatmap));
    updatedAt = new Date(json.updatedAt);
    mapSource = json.source;
    showAge();
  } else {
    updatedAt = undefined;
    layer.setData(undefined);
    $('updated').textContent = 'Sin mapa';
    problems.push(`No se pudo cargar el mapa de ${symbol}. Ejecuta el workflow "Actualizar datos" y pulsa ↻.`);
  }
  const live = rows.status === 'fulfilled' && rows.value.length > 0;
  if (live) candles = merge(grid, rows.value);
  else {
    candles = grid;
    problems.push(`${SOURCES[id].label} no responde desde tu conexión; se muestran las velas del mapa.`);
  }
  $('notice').textContent = problems.join(' ');
  $('notice').classList.toggle('hidden', !problems.length);

  const price = candles.filter(isCandle).at(-1)?.close;
  if (price) {
    const precision = price >= 1000 ? 1 : price >= 10 ? 2 : 4;
    series.applyOptions({ priceFormat: { type: 'price', precision, minMove: 1 / 10 ** precision } });
  }
  setSeries();
  // Lo ocurrido desde la última hora del mapa también barre la proyección.
  const since = grid.at(-1)?.time ?? 0;
  candles.filter(isCandle).filter((c) => c.time >= since).forEach((c) => layer.sweep(c.low, c.high));
  if (range) chart.timeScale().setVisibleLogicalRange(range);
  else resetView();
  if (live) connect(id, symbol, gen);
  else setLive(false, `${SOURCES[id].label} no responde`);
}

function applyStyle() {
  const name = isPalette(paletteEl.value) ? paletteEl.value : 'different';
  const threshold = +thresholdEl.value / 100;
  $('thresholdOut').textContent = `${thresholdEl.value}%`;
  $('legend').style.background = gradient(name);
  layer.opacity = +opacityEl.value / 100;
  layer.showProfile = profileEl.checked;
  layer.setColors(lookup(name, threshold));
  try {
    localStorage.setItem('heatmap', JSON.stringify([symbolEl.value, thresholdEl.value, name, opacityEl.value, profileEl.checked, sourceEl.value]));
  } catch { /* modo privado */ }
}

try {
  const saved = JSON.parse(localStorage.getItem('heatmap') ?? 'null');
  if (saved) {
    [symbolEl.value, thresholdEl.value, paletteEl.value, opacityEl.value, profileEl.checked] = saved;
    if (saved[5] in SOURCES) sourceEl.value = saved[5];
  }
} catch { /* preferencias corruptas */ }

chart.subscribeCrosshairMove(({ point, logical }) => {
  const price = point ? series.coordinateToPrice(point.y) : null;
  if (price === null || logical === undefined) return void ($('readout').textContent = '');
  const intensity = layer.intensityAt(Math.round(logical), price);
  $('readout').textContent = `${price.toLocaleString('es', { maximumFractionDigits: 2 })} · intensidad ${intensity.toFixed(2)}`;
});

[symbolEl, sourceEl].forEach((el) => el.addEventListener('change', () => { applyStyle(); load(); }));
[thresholdEl, paletteEl, opacityEl, profileEl].forEach((el) => el.addEventListener('input', applyStyle));
$('reload').addEventListener('click', () => load(true));
setInterval(showAge, 60_000);
// Tras una ausencia larga faltan velas intermedias: se vuelve a cargar todo.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > 3_600_000) load(true);
});

applyStyle();
load();
// Al girar el móvil o estrechar la ventana se reajusta el número de velas visibles.
matchMedia('(max-width: 639px)').addEventListener('change', resetView);
