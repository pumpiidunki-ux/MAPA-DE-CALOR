/** Fuentes de velas de 1h. Fila: [tiempo en segundos, apertura, máximo, mínimo, cierre, volumen en USD]. */
export type Row = [number, number, number, number, number, number];
export type Symbol = 'BTCUSDT' | 'ETHUSDT' | 'SOLUSDT';

interface Source {
  label: string;
  /** Las últimas `limit` velas, de antigua a nueva. */
  load(symbol: string, limit: number): Promise<Row[]>;
  /** Cada cuántos ms se consulta; sin valor, se usa el WebSocket. */
  poll?: number;
  stream?(symbol: string, onRow: (row: Row) => void, onClose: () => void): () => void;
}

const HOUR = 3600;
const base = (symbol: string) => symbol.replace(/USDT$/, '');
const sorted = (rows: Row[], limit: number) => rows.sort((a, b) => a[0] - b[0]).slice(-limit);

async function json(url: string): Promise<any> {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Velas que descarga el workflow para las APIs que el navegador no puede llamar (sin CORS). */
const fromFile = (label: string, name: string): Source => ({
  label,
  poll: 300_000,
  async load(symbol, limit) {
    const dir = import.meta.env.BASE_URL.replace(/\/?$/, '/');
    const file = await json(`${dir}data/candles_${name}_${symbol}.json?t=${Date.now()}`);
    return (file.candles as Row[]).slice(-limit);
  },
});

const binanceRow = (k: any): Row => [k[0] / 1000, +k[1], +k[2], +k[3], +k[4], +k[7]];

export const SOURCES: Record<string, Source> = {
  okx: {
    label: 'OKX',
    poll: 3_000,
    async load(symbol, limit) {
      const url = `https://www.okx.com/api/v5/market/candles?instId=${base(symbol)}-USDT-SWAP&bar=1H&limit=${Math.min(limit, 300)}`;
      const body = await json(url);
      return sorted(body.data.map((k: string[]): Row => [+k[0] / 1000, +k[1], +k[2], +k[3], +k[4], +k[7]]), limit);
    },
  },
  binance: {
    label: 'Binance',
    async load(symbol, limit) {
      const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=1h&limit=${limit}`;
      return (await json(url)).map(binanceRow);
    },
    stream(symbol, onRow, onClose) {
      // Desde abril de 2026 las velas de futuros se sirven bajo /market.
      const socket = new WebSocket(`wss://fstream.binance.com/market/ws/${symbol.toLowerCase()}@kline_1h`);
      socket.onmessage = (event) => {
        const k = JSON.parse(event.data).k;
        if (k) onRow([k.t / 1000, +k.o, +k.h, +k.l, +k.c, +k.q]);
      };
      socket.onclose = onClose;
      return () => {
        socket.onclose = null;
        socket.close();
      };
    },
  },
  coinbase: {
    label: 'Coinbase',
    poll: 5_000,
    async load(symbol, limit) {
      const rows = await json(`https://api.exchange.coinbase.com/products/${base(symbol)}-USD/candles?granularity=${HOUR}`);
      // [tiempo, mínimo, máximo, apertura, cierre, volumen en la moneda base]
      return sorted(rows.map((k: number[]): Row => [k[0], k[3], k[2], k[1], k[4], k[5] * k[4]]), limit);
    },
  },
  alpaca: {
    label: 'Alpaca',
    poll: 10_000,
    async load(symbol, limit) {
      const pair = `${base(symbol)}/USD`;
      const start = new Date(Date.now() - limit * HOUR * 1000).toISOString();
      const url = `https://data.alpaca.markets/v1beta3/crypto/us/bars?symbols=${pair}&timeframe=1Hour&start=${start}&limit=1000`;
      const bars: any[] = (await json(url)).bars[pair] ?? [];
      return sorted(bars.map((k): Row => [Date.parse(k.t) / 1000, k.o, k.h, k.l, k.c, k.v * k.c]), limit);
    },
  },
  kucoin: fromFile('KuCoin (diferido)', 'kucoin'),
  yahoo: fromFile('Yahoo (diferido)', 'yahoo'),
};
