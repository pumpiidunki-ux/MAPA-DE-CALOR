import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import update_heatmap as uh  # noqa: E402


def candle(i, low, high, close=100.0):
    return {"t": i * uh.HOUR_MS, "o": close, "h": high, "l": low, "c": close, "v": 1e6}


def level(price_min, step, column, price):
    return column[int((price - price_min) // step)]


class HeatmapTest(unittest.TestCase):
    long_10x = 100 * (1 - 0.1 + uh.MMR)
    short_10x = 100 * (1 + 0.1 - uh.MMR)

    def test_projects_both_sides(self):
        pmin, step, cols = uh.build_heatmap([candle(0, 100, 100)], {}, {})
        self.assertGreater(level(pmin, step, cols[0], self.long_10x), 0)
        self.assertGreater(level(pmin, step, cols[0], self.short_10x), 0)

    def test_wick_sweeps_only_the_side_it_touches(self):
        quiet = {**candle(1, 89, 100), "v": 0}  # no abre posiciones, solo barre
        pmin, step, cols = uh.build_heatmap([candle(0, 100, 100), quiet], {}, {})
        self.assertGreater(level(pmin, step, cols[0], self.long_10x), 0)
        self.assertEqual(level(pmin, step, cols[1], self.long_10x), 0)
        self.assertGreater(level(pmin, step, cols[1], self.short_10x), 0)

    def test_values_are_bytes_with_one_column_per_candle(self):
        _, _, cols = uh.build_heatmap([candle(i, 99, 101) for i in range(30)], {}, {})
        self.assertEqual((len(cols), len(cols[0])), (30, uh.BINS))


if __name__ == "__main__":
    unittest.main()
