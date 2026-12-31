# Mapa de calor de liquidaciones

Mapa de liquidaciones estimadas para BTCUSDT, ETHUSDT y SOLUSDT (velas de 1h).
Astro + lightweight-charts + canvas, publicado en GitHub Pages sin servidores ni claves.

> Es un **modelo**, no datos reales: ningún exchange publica las liquidaciones
> pendientes. Se estiman con volumen, Open Interest y ratio long/short. No es consejo financiero.

## Uso local

```bash
npm install
pip install -r requirements.txt
npm run data
npm run dev
```

`npm test` comprueba el modelo y `npm run build` genera `dist/`.

## Publicación

1. La rama `main` debe existir y ser la rama por defecto (el cron solo corre en ella).
2. Settings → Pages → Source: **GitHub Actions**.
3. Settings → Actions → General → Workflow permissions: **Read and write**.
4. Actions → **Actualizar datos** → Run workflow. Genera los JSON y lanza el despliegue.

## Fuente de datos

La principal es Binance Futures. Binance bloquea las ubicaciones restringidas
(HTTP 451), incluidas las IP de EE. UU. que usan los runners de GitHub; en ese caso
el script usa OKX y la cabecera de la web muestra la fuente. `HEATMAP_FALLBACK=0`
lo desactiva. El precio en vivo del navegador viene siempre de Binance.

## Limitaciones

- GitHub puede retrasar el cron de 30 minutos.
- Cada actualización es un commit, así que el historial del repositorio crece.
