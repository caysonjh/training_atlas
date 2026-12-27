"""Run with: pip install shapely && python3 -m unittest scripts/test_update_phone_map.py"""

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from update_phone_map import add, length_meters, missing, read_garmin_result  # noqa: E402


def activity(id, started_at, type="running", **changes):
    return {"id": id, "name": f"Activity {id}", "type": type, "distance_km": 1.7, "started_at": started_at, "privacy": "groups", **changes}


def empty():
    return {key: {"type": "FeatureCollection", "features": []} for key in ("heatmap", "coverage")}


STREET = [[40.5, -111.9 + i * 0.001] for i in range(21)]


class UpdatePhoneMap(unittest.TestCase):
    def test_only_mappable_activities_not_on_the_map_are_wanted(self):
        atlas = empty()
        add(atlas, activity(1, "2026-12-01 14:00:00"), STREET)
        found = missing(atlas, [
            activity(9, "2026-12-01 14:00:20"),  # The same one, under Garmin's id.
            activity(5, "2026-12-05 14:00:00"),
            activity(2, "2026-12-02 14:00:00"),
            activity(3, "2026-12-03 14:00:00", privacy="private"),
            activity(4, "2026-12-04 14:00:00", type="hiking"),
            activity(6, "2026-12-06 14:00:00", distance_km=0),
        ])
        self.assertEqual([item["id"] for item in found], [2, 5])

    def test_new_ground_counts_once_per_sport(self):
        atlas = empty()
        add(atlas, activity(1, "2026-12-01 14:00:00"), STREET[:11])
        add(atlas, activity(2, "2026-12-02 14:00:00"), STREET)
        add(atlas, activity(3, "2026-12-03 14:00:00"), STREET)
        add(atlas, activity(4, "2026-12-04 14:00:00", type="road_biking"), STREET)
        whole = length_meters([(lon, lat) for lat, lon in STREET])
        covered = {
            feature["properties"]["activity_id"]: sum(map(length_meters, feature["geometry"]["coordinates"]))
            for feature in atlas["coverage"]["features"]
        }
        self.assertEqual(set(covered), {1, 2, 4})
        self.assertAlmostEqual(covered[2] / whole, 0.5, delta=0.01)
        self.assertAlmostEqual(covered[4] / whole, 1, delta=0.01)
        self.assertEqual(len(atlas["heatmap"]["features"]), 4)

    def test_reads_a_saved_connector_result(self):
        result = {"activity_id": "7", "samples": [{"t_s": 0}, {"lat": 40.5, "lon": -111.9}, {"lat": 40.6, "lon": -111.9}]}
        self.assertEqual(read_garmin_result(json.dumps([{"type": "text", "text": json.dumps(result)}])), (7, [[40.5, -111.9], [40.6, -111.9]]))
        self.assertIsNone(read_garmin_result('{"samples": "something else"}'))


if __name__ == "__main__":
    unittest.main()
