#!/usr/bin/env python3
"""Genera public/data/heatmap_<SYMBOL>.json con un mapa estimado de liquidaciones.

Fuente principal: API pública de Binance Futures. Binance responde 451/403 desde
algunas regiones (incluidos los runners de GitHub en EE. UU.); en ese caso se usa
la API pública de OKX (swaps USDT) y el JSON lo indica en el campo "source".
Con HEATMAP_FALLBACK=0 se desactiva esa alternativa.

Es un MODELO: ningún exchange publica dónde están las liquidaciones pendientes.
"""
import base64
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"]
BINANCE = "https://fapi.binance.com"
OKX = "https://www.okx.com"
OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "data"

CANDLES = 300          # velas que se muestran
HISTORY = 1000         # velas que alimentan el modelo (los niveles viejos persisten)
BINS = 220
# apalancamiento -> fracción supuesta de las posiciones nuevas
LEVERAGE = {10: 0.25, 25: 0.35, 50: 0.25, 100: 0.15}
MMR = 0.004            # margen de mantenimiento aproximado
VOLUME_WEIGHT = 0.02   # parte del volumen que se supone que abre posiciones
HOUR_MS = 3_600_000


class Blocked(Exception):
    """El exchange rechaza esta ubicación: reintentar no sirve."""


def get_json(url, params, retries=4, headers=None):
    delay = 2.0
    for attempt in range(1, retries + 1):
        try:
            r = requests.get(url, params=params, headers=headers, timeout=20)
            if r.status_code in (403, 451):
                raise Blocked(f"HTTP {r.status_code} en {url}")
            if r.status_code in (418, 429):
                wait = float(r.headers.get("Retry-After", delay))
                if attempt == retries or wait > 120:
                    r.raise_for_status()
                time.sleep(wait)
            else:
                r.raise_for_status()
                return r.json()
        except requests.exceptions.ProxyError as e:
            raise Blocked(f"el proxy de red rechaza {url}") from e
        except (requests.ConnectionError, requests.Timeout):
            if attempt == retries:
                raise
            time.sleep(delay)
        except requests.HTTPError as e:
            if attempt == retries or e.response.status_code < 500:
                raise
            time.sleep(delay)
        delay *= 2
    raise RuntimeError(f"sin respuesta de {url}")


def optional(fn, what):
    """OI y ratio long/short mejoran el modelo pero no son imprescindibles."""
    try:
        return fn()
    except Blocked:
        raise
    except Exception as e:  # noqa: BLE001
        print(f"  aviso: sin {what}: {e}", file=sys.stderr)
        return {}


def binance_history(name, params):
    """Dos páginas de 500 horas; la API solo guarda unos 30 días."""
    url = f"{BINANCE}/futures/data/{name}"
    rows = get_json(url, params)
    if len(rows) == params["limit"]:
        try:
            rows += get_json(url, {**params, "endTime": rows[0]["timestamp"] - 1})
        except Exception as e:  # noqa: BLE001  con la primera página basta
            print(f"  aviso: sin historial antiguo de {name}: {e}", file=sys.stderr)
    return rows


def fetch_binance(symbol):
    raw = get_json(f"{BINANCE}/fapi/v1/klines",
                   {"symbol": symbol, "interval": "1h", "limit": HISTORY})
    candles = [{"t": k[0], "o": float(k[1]), "h": float(k[2]), "l": float(k[3]),
                "c": float(k[4]), "v": float(k[7])} for k in raw]  # v en USDT
    params = {"symbol": symbol, "period": "1h", "limit": 500}
    oi = optional(lambda: {
        x["timestamp"] // HOUR_MS * HOUR_MS: float(x["sumOpenInterestValue"])
        for x in binance_history("openInterestHist", params)}, "open interest")
    ratio = optional(lambda: {
        x["timestamp"] // HOUR_MS * HOUR_MS: float(x["longShortRatio"])
        for x in binance_history("globalLongShortAccountRatio", params)}, "ratio L/S")
    return candles, oi, ratio


def okx_data(path, params):
    body = get_json(f"{OKX}{path}", params)
    if body.get("code") != "0":
        raise RuntimeError(f"OKX {body.get('code')}: {body.get('msg')}")
    return body["data"]


def okx_history(path, params):
    """Las series rubik de OKX dan 100 filas por página, de nueva a antigua."""
    rows, end = [], None
    while len(rows) < HISTORY:
        page = okx_data(path, {**params, "limit": 100, **({"end": end} if end else {})})
        if not page or page[-1][0] == end:
            break
        rows += page
        end = page[-1][0]
        time.sleep(0.5)
    return rows


def fetch_okx(symbol):
    inst = f"{symbol.removesuffix('USDT')}-USDT-SWAP"
    raw = []
    while len(raw) < HISTORY:
        after = {"after": raw[-1][0]} if raw else {}
        page = okx_data("/api/v5/market/candles", {"instId": inst, "bar": "1H", "limit": 300, **after})
        if not page:
            break
        raw += page
        time.sleep(0.2)
    raw = raw[:HISTORY]
    candles = sorted(({"t": int(k[0]), "o": float(k[1]), "h": float(k[2]), "l": float(k[3]),
                       "c": float(k[4]), "v": float(k[7])} for k in raw), key=lambda c: c["t"])
    params = {"instId": inst, "period": "1H"}
    oi = optional(lambda: {
        int(x[0]): float(x[3]) for x in
        okx_history("/api/v5/rubik/stat/contracts/open-interest-history", params)}, "open interest")
    ratio = optional(lambda: {
        int(x[0]): float(x[1]) for x in
        okx_history("/api/v5/rubik/stat/contracts/long-short-account-ratio-contract", params)}, "ratio L/S")
    return candles, oi, ratio


def kucoin_candles(symbol):
    pair = f"{symbol.removesuffix('USDT')}-USDT"
    body = get_json("https://api.kucoin.com/api/v1/market/candles", {"type": "1hour", "symbol": pair})
    # [tiempo, apertura, cierre, máximo, mínimo, volumen, importe]
    return sorted([int(k[0]), float(k[1]), float(k[3]), float(k[4]), float(k[2]), round(float(k[6]))]
                  for k in body["data"])


def yahoo_candles(symbol):
    ticker = f"{symbol.removesuffix('USDT')}-USD"
    body = get_json(f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}",
                    {"interval": "1h", "range": "1mo"}, headers={"User-Agent": "Mozilla/5.0"})
    result = body["chart"]["result"][0]
    q = result["indicators"]["quote"][0]
    rows = {}
    for t, o, h, l, c, v in zip(result["timestamp"], q["open"], q["high"], q["low"], q["close"], q["volume"]):
        if None not in (o, h, l, c):  # Yahoo deja huecos
            hour = t - t % 3600
            rows[hour] = [hour, o, h, l, c, v or 0]
    return [rows[t] for t in sorted(rows)]


# APIs sin CORS: el navegador no puede llamarlas, así que se guardan como archivo.
FILE_SOURCES = {"kucoin": kucoin_candles, "yahoo": yahoo_candles}


def write_json(path, payload):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, separators=(",", ":")))
    tmp.replace(path)


def save_candles(symbol):
    for name, fetch in FILE_SOURCES.items():
        try:
            rows = fetch(symbol)[-CANDLES:]
            if not rows:
                raise RuntimeError("respuesta vacía")
            write_json(OUT_DIR / f"candles_{name}_{symbol}.json", {
                "updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), "candles": rows})
        except Exception as e:  # noqa: BLE001  se conserva el archivo anterior
            print(f"  aviso: {name} {symbol}: {e}", file=sys.stderr)


def build_heatmap(candles, oi, ratio, bins=BINS):
    """Devuelve (priceMin, priceStep, columnas). Cada columna tiene `bins` bytes 0-255."""
    price_min = min(c["l"] for c in candles) * 0.88
    price_max = max(c["h"] for c in candles) * 1.12
    step = (price_max - price_min) / bins
    center = [price_min + (i + 0.5) * step for i in range(bins)]
    longs, shorts = [0.0] * bins, [0.0] * bins
    columns, share = [], 0.5

    for c in candles:
        # 1. Barrido: el rango de esta vela ejecuta lo acumulado antes.
        for i in range(bins):
            if center[i] + step / 2 >= c["l"]:
                longs[i] = 0.0
            if center[i] - step / 2 <= c["h"]:
                shorts[i] = 0.0

        # 2. Posiciones nuevas (y cierres) según la variación del Open Interest.
        before, after = oi.get(c["t"]), oi.get(c["t"] + HOUR_MS)
        delta = after - before if before is not None and after is not None else 0.0
        if delta < 0 and before:
            keep = 1 - min(0.5, -delta / before)
            longs = [v * keep for v in longs]
            shorts = [v * keep for v in shorts]
        notional = max(delta, 0.0) + VOLUME_WEIGHT * c["v"]
        if c["t"] in ratio:
            share = ratio[c["t"]] / (1 + ratio[c["t"]])

        # 3. Proyección de liquidaciones. Una vela ya cerrada puede haber creado
        #    niveles dentro de su propio rango; se barren con las velas siguientes.
        typical = (c["h"] + c["l"] + c["c"]) / 3
        # Las entradas se reparten por la vela, no solo en su precio medio.
        for entry, part in ((typical, 0.5), ((typical + c["h"]) / 2, 0.25), ((typical + c["l"]) / 2, 0.25)):
            for lev, weight in LEVERAGE.items():
                for book, price, side in (
                    (longs, entry * (1 - 1 / lev + MMR), share),
                    (shorts, entry * (1 + 1 / lev - MMR), 1 - share),
                ):
                    i = int((price - price_min) // step)
                    if 0 <= i < bins:
                        book[i] += notional * part * weight * side
        columns.append([a + b for a, b in zip(longs, shorts)])

    # 4. Normalización: percentil 99,5 para que un pico aislado no apague el resto.
    values = sorted(v for col in columns for v in col if v > 0)
    top = values[int(len(values) * 0.995)] if values else 1.0
    quantized = [bytes(round(255 * min(1.0, v / top) ** 0.6) for v in col) for col in columns]
    return price_min, step, quantized


def make_payload(symbol, source, candles, oi, ratio):
    price_min, step, columns = build_heatmap(candles, oi, ratio)
    candles, columns = candles[-CANDLES:], columns[-CANDLES:]
    return {
        "symbol": symbol,
        "source": source,
        "interval": "1h",
        "updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "hasOpenInterest": bool(oi),
        "candles": [[c["t"] // 1000, c["o"], c["h"], c["l"], c["c"], round(c["v"])] for c in candles],
        "heatmap": {
            "priceMin": price_min,
            "priceMax": price_min + step * BINS,
            "bins": BINS,
            "scale": 255,  # intensidad 0.0-1.0 = byte / 255
            "columns": len(columns),
            # base64 de columnas*bins bytes, por columnas, de precio bajo a alto
            "data": base64.b64encode(b"".join(columns)).decode(),
        },
    }


def process(symbol):
    try:
        source, data = "Binance Futures", fetch_binance(symbol)
    except Blocked as e:
        if os.getenv("HEATMAP_FALLBACK", "1") == "0":
            raise
        print(f"  Binance no disponible ({e}); usando OKX", file=sys.stderr)
        source, data = "OKX", fetch_okx(symbol)
    if len(data[0]) < 24:
        raise RuntimeError(f"muy pocas velas: {len(data[0])}")
    payload = make_payload(symbol, source, *data)
    path = OUT_DIR / f"heatmap_{symbol}.json"
    write_json(path, payload)
    print(f"{symbol}: {len(data[0])} velas de {source}, {path.stat().st_size // 1024} KB")


def main(symbols):
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    failed = []
    for symbol in symbols:
        save_candles(symbol)
        try:
            process(symbol)
        except Exception as e:  # noqa: BLE001  un par caído no frena a los demás
            print(f"{symbol}: ERROR {e}", file=sys.stderr)
            failed.append(symbol)
    # Falla solo si no se generó nada, para no perder los pares correctos.
    return 1 if len(failed) == len(symbols) else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:] or SYMBOLS))
