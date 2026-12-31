import { CandlestickSeries, createChart, HistogramSeries, type UTCTimestamp } from 'lightweight-charts';
import { decode, HeatmapLayer } from './heatmap';
import { gradient, isPalette, lookup } from './palettes';

type Candle = { time: UTCTimestamp; open: number; high: number; low: number; close: number; volume: number };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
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

let candles: Candle[] = [];
let socket: WebSocket | undefined;
let retry: number | undefined;
let generation = 0; // descarta respuestas de un par que ya no está seleccionado
let updatedAt: Date | undefined;
let source = '';

function toCandle(t: number, o: number | string, h: number | string, l: number | string, c: number | string, v: number | string): Candle {
  return { time: t as UTCTimestamp, open: +o, high: +h, low: +l, close: +c, volume: +v };
}

function setSeries() {
  series.setData(candles);
  volume.setData(candles.map(bar));
}

function push(candle: Candle) {
  const last = candles.at(-1);
  if (last && candle.time < last.time) return;
  if (last?.time === candle.time) candles[candles.length - 1] = candle;
  else candles.push(candle);
  series.update(candle);
  volume.update(bar(candle));
  layer.sweep(candle.low, candle.high);
}

/** Rellena las horas transcurridas desde el JSON. Si Binance no responde, se ignora. */
async function backfill(symbol: string, gen: number) {
  const last = candles.at(-1);
  const from = last ? `&startTime=${last.time * 1000}` : '';
  try {
    const res = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=1h&limit=300${from}`);
    if (!res.ok || gen !== generation) return;
    const rows: any[][] = await res.json();
    if (gen !== generation || !rows.length) return;
    const fresh = rows.map((k) => toCandle(k[0] / 1000, k[1], k[2], k[3], k[4], k[7]));
    if (!candles.length) {
      candles = fresh;
      setSeries();
      $('notice').classList.add('hidden');
    } else fresh.forEach(push);
  } catch {
    /* sin conexión o región bloqueada: queda el JSON */
  }
}

function connect(symbol: string, gen: number) {
  clearTimeout(retry);
  if (socket) {
    socket.onclose = null;
    socket.close();
  }
  // Desde abril de 2026 las velas de futuros se sirven bajo /market.
  socket = new WebSocket(`wss://fstream.binance.com/market/ws/${symbol.toLowerCase()}@kline_1h`);
  socket.onmessage = (event) => {
    const k = JSON.parse(event.data).k;
    if (!k || gen !== generation) return;
    $('live').className = 'text-green-500';
    push(toCandle(k.t / 1000, k.o, k.h, k.l, k.c, k.q));
  };
  socket.onclose = () => {
    $('live').className = 'text-gray-500';
    retry = window.setTimeout(async () => {
      await backfill(symbol, gen);
      if (gen === generation) connect(symbol, gen);
    }, 5000);
  };
}

function showAge() {
  if (!updatedAt) return;
  const minutes = (Date.now() - updatedAt.getTime()) / 60000;
  const el = $('updated');
  el.textContent = `Mapa ${updatedAt.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })} · ${source}`;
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
  const range = keepView ? chart.timeScale().getVisibleLogicalRange() : null;
  $('notice').classList.add('hidden');
  $('updated').textContent = 'Cargando…';
  if (!keepView) {
    candles = [];
    setSeries();
    layer.setData(undefined);
  }
  try {
    const url = `${import.meta.env.BASE_URL.replace(/\/?$/, '/')}data/heatmap_${symbol}.json?t=${Date.now()}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (gen !== generation) return;
    candles = (json.candles as number[][]).map((c) => toCandle(c[0], c[1], c[2], c[3], c[4], c[5] ?? 0));
    const price = candles.at(-1)!.close;
    const precision = price >= 1000 ? 1 : price >= 10 ? 2 : 4;
    series.applyOptions({ priceFormat: { type: 'price', precision, minMove: 1 / 10 ** precision } });
    setSeries();
    layer.setData(decode(json.heatmap));
    updatedAt = new Date(json.updatedAt);
    source = json.source;
    showAge();
  } catch (error) {
    if (gen !== generation) return;
    updatedAt = undefined;
    $('updated').textContent = 'Sin mapa';
    $('notice').textContent = `No se pudo cargar el mapa de ${symbol} (${(error as Error).message}). Ejecuta el workflow "Actualizar datos" y vuelve a pulsar ↻.`;
    $('notice').classList.remove('hidden');
  }
  await backfill(symbol, gen);
  if (gen !== generation) return;
  if (range) chart.timeScale().setVisibleLogicalRange(range);
  else resetView();
  connect(symbol, gen);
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
    localStorage.setItem('heatmap', JSON.stringify([symbolEl.value, thresholdEl.value, name, opacityEl.value, profileEl.checked]));
  } catch { /* modo privado */ }
}

try {
  const saved = JSON.parse(localStorage.getItem('heatmap') ?? 'null');
  if (saved) [symbolEl.value, thresholdEl.value, paletteEl.value, opacityEl.value, profileEl.checked] = saved;
} catch { /* preferencias corruptas */ }

chart.subscribeCrosshairMove(({ point, logical }) => {
  const price = point ? series.coordinateToPrice(point.y) : null;
  if (price === null || logical === undefined) return void ($('readout').textContent = '');
  const intensity = layer.intensityAt(Math.round(logical), price);
  $('readout').textContent = `${price.toLocaleString('es', { maximumFractionDigits: 2 })} · intensidad ${intensity.toFixed(2)}`;
});

symbolEl.addEventListener('change', () => { applyStyle(); load(); });
[thresholdEl, paletteEl, opacityEl, profileEl].forEach((el) => el.addEventListener('input', applyStyle));
$('reload').addEventListener('click', () => load(true));
setInterval(showAge, 60_000);

applyStyle();
load();
