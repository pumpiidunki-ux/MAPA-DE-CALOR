import type { IChartApi, ISeriesApi, Logical } from 'lightweight-charts';

export interface Heatmap {
  priceMin: number;
  priceMax: number;
  bins: number;
  columns: number;
  cells: Uint8Array; // columnas * bins, por columnas
}

export function decode(raw: { priceMin: number; priceMax: number; bins: number; columns: number; data: string }): Heatmap {
  return { ...raw, cells: Uint8Array.from(atob(raw.data), (ch) => ch.charCodeAt(0)) };
}

/**
 * Pinta la matriz como una imagen de 1 píxel por celda y la estira sobre el
 * gráfico: ambas escalas son lineales, así que basta un drawImage por fotograma.
 */
export class HeatmapLayer {
  private data?: Heatmap;
  private lut: Uint8ClampedArray = new Uint8ClampedArray(1024);
  private history = document.createElement('canvas');
  private projection = document.createElement('canvas'); // última columna, hacia el futuro
  private low = Infinity; // extremos vistos en vivo después del JSON
  private high = -Infinity;
  private dirty = true;
  private signature = '';
  opacity = 0.85;
  showProfile = true;

  constructor(
    private canvas: HTMLCanvasElement,
    private chart: IChartApi,
    private series: ISeriesApi<'Candlestick'>,
  ) {
    const loop = () => {
      this.draw();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  setData(data?: Heatmap) {
    this.data = data;
    this.low = Infinity;
    this.high = -Infinity;
    this.invalidate();
  }

  setColors(lut: Uint8ClampedArray) {
    this.lut = lut;
    this.invalidate();
  }

  invalidate() {
    this.dirty = true;
    this.signature = '';
  }

  /** Barre en la proyección los niveles que el precio en vivo ya ha tocado. */
  sweep(low: number, high: number) {
    if (low >= this.low && high <= this.high) return;
    this.low = Math.min(this.low, low);
    this.high = Math.max(this.high, high);
    this.invalidate();
  }

  intensityAt(column: number, price: number): number {
    const d = this.data;
    if (!d) return 0;
    const col = Math.min(column, d.columns - 1);
    const bin = Math.floor(((price - d.priceMin) / (d.priceMax - d.priceMin)) * d.bins);
    if (col < 0 || bin < 0 || bin >= d.bins) return 0;
    if (column >= d.columns && this.swept(bin)) return 0;
    return d.cells[col * d.bins + bin] / 255;
  }

  private swept(bin: number) {
    const d = this.data!;
    const step = (d.priceMax - d.priceMin) / d.bins;
    const bottom = d.priceMin + bin * step;
    return bottom <= this.high && bottom + step >= this.low;
  }

  private render(target: HTMLCanvasElement, first: number, count: number, sweep: boolean) {
    const d = this.data!;
    target.width = count;
    target.height = d.bins;
    const ctx = target.getContext('2d')!;
    const img = ctx.createImageData(count, d.bins);
    for (let x = 0; x < count; x++) {
      for (let bin = 0; bin < d.bins; bin++) {
        if (sweep && this.swept(bin)) continue;
        const v = d.cells[(first + x) * d.bins + bin];
        const o = ((d.bins - 1 - bin) * count + x) * 4;
        img.data.set(this.lut.subarray(v * 4, v * 4 + 4), o);
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  private draw() {
    const ts = this.chart.timeScale();
    const host = this.canvas.parentElement!;
    const d = this.data;
    const width = ts.width(); // área de trazado, sin la escala de precios
    const height = host.clientHeight - ts.height();
    const dpr = window.devicePixelRatio || 1;
    const x0 = ts.logicalToCoordinate(0 as Logical);
    const x1 = ts.logicalToCoordinate(1 as Logical);
    const top = d ? this.series.priceToCoordinate(d.priceMax) : null;
    const bottom = d ? this.series.priceToCoordinate(d.priceMin) : null;

    const signature = [width, height, dpr, x0, x1, top, bottom, this.opacity, this.showProfile].join();
    if (signature === this.signature) return;
    this.signature = signature;

    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    if (!d || x0 === null || x1 === null || top === null || bottom === null) return;

    if (this.dirty) {
      this.render(this.history, 0, d.columns, false);
      this.render(this.projection, d.columns - 1, 1, true);
      this.dirty = false;
    }
    const ctx = this.canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = this.opacity;
    const spacing = x1 - x0;
    const left = x0 - spacing / 2;
    const end = left + spacing * d.columns;
    ctx.drawImage(this.history, left, top, spacing * d.columns, bottom - top);
    if (end < width) {
      ctx.globalAlpha = this.opacity * (this.showProfile ? 0.35 : 1);
      ctx.drawImage(this.projection, end, top, width - end, bottom - top);
    }

    // Separación entre celdas, solo si las columnas son lo bastante anchas.
    if (spacing >= 4) {
      for (let x = left + Math.max(0, Math.ceil(-left / spacing)) * spacing; x <= Math.min(end, width); x += spacing) {
        ctx.clearRect(x - 0.5, 0, 1, height);
      }
    }
    if (this.showProfile) this.drawProfile(ctx, Math.max(end, 0) + 4, width);
  }

  /** Histograma de la última columna y acumulados desde el precio actual. */
  private drawProfile(ctx: CanvasRenderingContext2D, from: number, to: number) {
    const d = this.data!;
    const room = to - from;
    if (room < 24) return;
    const step = (d.priceMax - d.priceMin) / d.bins;
    const price = [...this.series.data()].reverse().find((p) => 'close' in p) as { close: number } | undefined;
    if (!price) return;
    // Deshace la compresión ^0.6 del JSON para que los picos destaquen.
    const values = Array.from({ length: d.bins }, (_, bin) =>
      this.swept(bin) ? 0 : (d.cells[(d.columns - 1) * d.bins + bin] / 255) ** (1 / 0.6));
    const peak = Math.max(...values) || 1;
    const y = (p: number) => this.series.priceToCoordinate(p)!;

    ctx.globalAlpha = 0.85;
    values.forEach((v, bin) => {
      if (!v) return;
      const yTop = y(d.priceMin + (bin + 1) * step);
      const h = Math.max(1, y(d.priceMin + bin * step) - yTop - 0.5);
      ctx.fillStyle = v / peak > 0.6 ? '#7c1fff' : '#a98bea';
      ctx.fillRect(from, yTop, (v / peak) * room * 0.9, h);
    });

    const current = Math.floor((price.close - d.priceMin) / step);
    const below = values.slice(0, Math.max(0, current));
    const above = values.slice(Math.max(0, current + 1));
    const total = Math.max(below.reduce((a, b) => a + b, 0), above.reduce((a, b) => a + b, 0)) || 1;
    const line = (color: string, start: number, direction: 1 | -1) => {
      let sum = 0;
      ctx.beginPath();
      ctx.moveTo(from, y(price.close));
      for (let bin = start; bin >= 0 && bin < d.bins; bin += direction) {
        sum += values[bin];
        ctx.lineTo(from + (sum / total) * room * 0.95, y(d.priceMin + (bin + 0.5) * step));
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };
    line('#ef5350', current + 1, 1); // shorts por encima
    line('#26a69a', current - 1, -1); // longs por debajo
  }
}
