// Rampa estilo Trading Different y rampas perceptuales de matplotlib.
const STOPS = {
  different: ['#3b4cc0', '#4169d9', '#1f9fd6', '#17c3c9', '#3ddc8a', '#8ee84a', '#e4e32b', '#ff9a1f', '#e8390e'],
  magma: ['#000004', '#1c1044', '#4f127b', '#812581', '#b5367a', '#e55064', '#fb8761', '#fec287', '#fcfdbf'],
  viridis: ['#440154', '#472d7b', '#3b528b', '#2c728e', '#21918c', '#28ae80', '#5ec962', '#addc30', '#fde725'],
  inferno: ['#000004', '#1f0c48', '#550f6d', '#88226a', '#ba3655', '#e35933', '#f98e09', '#f9cb35', '#fcffa4'],
};
export type PaletteName = keyof typeof STOPS;

export const isPalette = (name: string): name is PaletteName => name in STOPS;

export const gradient = (name: PaletteName) => `linear-gradient(90deg, ${STOPS[name].join(',')})`;

/** Tabla de 256 colores RGBA; por debajo del umbral (0-1) es transparente. */
export function lookup(name: PaletteName, threshold: number): Uint8ClampedArray {
  const stops = STOPS[name].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
  const lut = new Uint8ClampedArray(256 * 4);
  for (let v = 1; v < 256; v++) {
    const x = v / 255;
    if (x < threshold) continue;
    const pos = x * (stops.length - 1);
    const i = Math.min(Math.floor(pos), stops.length - 2);
    for (let c = 0; c < 3; c++) lut[v * 4 + c] = stops[i][c] + (stops[i + 1][c] - stops[i][c]) * (pos - i);
    lut[v * 4 + 3] = 255 * Math.min(1, 0.55 + x);
  }
  return lut;
}
