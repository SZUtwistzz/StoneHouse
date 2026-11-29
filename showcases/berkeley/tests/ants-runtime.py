"""Exercise the browser adapter against the pinned CS 61A implementation."""
import json
from pathlib import Path
import random
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1] / "runtime" / "ants"
sys.path[:0] = [str(ROOT), str(ROOT / "course")]

from match import Match


class AntsRuntimeTest(unittest.TestCase):
    def test_opening_preview_is_the_live_prepared_position(self):
        game = Match("opening")
        state = game.state
        self.assertEqual(state, json.loads((ROOT / "opening.json").read_text()))
        self.assertEqual((state["turn"], state["phase"], state["food"]), (4, "deploy", 6))
        cell = state["board"][1][2]
        self.assertEqual((cell["ant"]["type"], cell["ant"]["health"]), ("Thrower", 1))
        self.assertEqual([(bee["type"], bee["health"]) for bee in cell["bees"]], [("Bee", 3)])
        self.assertEqual(state["board"][2][0]["ant"]["type"], "Harvester")

    def test_single_steps_and_a_grouped_round_share_the_exact_python_actions(self):
        game = Match("opening")
        placed = game.deploy(1, 2, "Bodyguard")
        self.assertEqual(placed["food"], 2)
        self.assertEqual(placed["board"][1][2]["contained"]["type"], "Thrower")
        frames = []
        while not frames or frames[-1]["phase"] == "acting":
            frames.append(game.step())
        shot = next(state for state in frames if state["trace"]["kind"] == "attack")
        cell = shot["board"][1][2]
        self.assertEqual((cell["ant"]["health"], cell["bees"][0]["health"]), (2, 2))
        self.assertEqual(shot["trace"]["line"], 204)
        sting = next(state for state in frames if state["trace"]["kind"] == "sting")
        cell = sting["board"][1][2]
        self.assertEqual((cell["ant"]["health"], cell["contained"]["health"]), (1, 1))
        self.assertEqual(sting["trace"]["line"], 567)
        self.assertEqual(frames[-1]["turn"], 5)
        self.assertEqual(frames[-1]["phase"], "deploy")
        again = Match("opening")
        again.deploy(1, 2, "Bodyguard")
        self.assertEqual(again.round(), frames)

    def test_tank_splash_and_contained_throw_are_two_independent_steps(self):
        game = Match("opening")
        game.deploy(1, 2, "Tank")
        splash = game.step()
        shot = game.step()
        self.assertEqual((splash["trace"]["line"], splash["board"][1][2]["bees"][0]["health"]), (393, 2))
        self.assertNotIn("via", splash["trace"])
        self.assertEqual((shot["trace"]["line"], shot["board"][1][2]["bees"][0]["health"]), (204, 1))
        self.assertEqual(shot["trace"]["via"]["line"], 395)

    def test_queen_shot_and_doubling_each_report_the_source_that_executed(self):
        game = Match("opening")
        game.deploy(2, 1, "Harvester")
        game.round()
        game.deploy(2, 2, "Short")
        game.round()
        game.round()
        self.assertIsNone(game.deploy(2, 3, "Queen")["error"])
        frames = game.round()
        shot = next(frame for frame in frames if frame["trace"]["line"] == 204
                    and {"lane": 2, "col": 3} in frame["trace"]["focus"])
        boost = next(frame for frame in frames if frame["trace"]["line"] == 151
                     and {"lane": 2, "col": 2} in frame["trace"]["focus"])
        self.assertLess(frames.index(shot), frames.index(boost))
        self.assertEqual(shot["board"][2][2]["ant"]["damage"], 1)
        self.assertEqual(boost["board"][2][2]["ant"]["damage"], 2)

    def test_fire_reflection_and_the_original_bee_sting_have_separate_health_deltas(self):
        game = Match("opening")
        game.remove(1, 2)
        game.deploy(1, 2, "Fire")
        frames = game.round()
        reflected = next(f for f in frames if f["trace"]["line"] == 273)
        stung = next(f for f in frames if f["trace"]["line"] == 567)
        self.assertEqual(reflected["trace"].get("side"), "bees")
        self.assertLess(frames.index(reflected), frames.index(stung))
        a, b = reflected["board"][1][2], stung["board"][1][2]
        self.assertEqual((a["bees"][0]["health"], a["ant"]["health"]), (2, 3))
        self.assertEqual((b["bees"][0]["health"], b["ant"]["health"]), (2, 2))

    def test_laser_damage_visits_one_actual_target_per_step(self):
        game = Match("opening")
        game.deploy(2, 1, "Harvester")
        for _ in range(3):
            game.round()
        placed = game.deploy(1, 0, "Laser")
        self.assertIsNone(placed["error"])
        shots = [f for f in game.round() if f["trace"]["line"] == 549]
        self.assertGreaterEqual(len(shots), 2)
        previous = placed
        for shot in shots:
            old = {b["id"]: b["health"] for c in previous["board"][1] for b in c["bees"]}
            new = {b["id"]: b["health"] for c in shot["board"][1] for b in c["bees"]}
            self.assertEqual(sum(hp != new.get(bug_id, 0) for bug_id, hp in old.items()), 1)
            previous = shot

    def test_deployment_errors_and_container_removal_preserve_the_board(self):
        game = Match("opening")
        before = game.state
        for lane, col, kind in [(1, 2, "Thrower"), (-1, 0, "Wall"), (0, 99, "Wall"),
                                (0, 0, "unknown"), (0, 0, "Laser")]:
            rejected = game.deploy(lane, col, kind)
            self.assertTrue(rejected["error"])
            self.assertEqual(rejected["board"], before["board"])
            self.assertEqual(rejected["food"], before["food"])
        game.deploy(1, 2, "Bodyguard")
        removed = game.remove(1, 2)
        self.assertEqual(removed["board"][1][2]["ant"], before["board"][1][2]["ant"])
        self.assertIsNone(removed["board"][1][2]["contained"])
        self.assertEqual(removed["food"], 2)
        game.step()
        current = game.state
        self.assertTrue(game.remove(1, 2)["error"])
        self.assertEqual(game.state, current)

    def test_fresh_colony_has_real_types_food_water_waves_and_an_unguarded_loss(self):
        game = Match("fresh")
        initial = game.state
        self.assertTrue(all(not c["ant"] and not c["bees"] for r in initial["board"] for c in r))
        self.assertEqual(initial["food"], 2)
        self.assertEqual((len(initial["board"]), len(initial["board"][0])), (3, 9))
        self.assertEqual(initial["hiveCount"], 11)
        self.assertEqual(initial["nextWave"]["turn"], 4)
        self.assertEqual({c["type"] for c in initial["catalog"]}, {
            "Harvester", "Thrower", "Fire", "Wall", "Hungry", "Ninja", "Short", "Long",
            "Scuba", "Queen", "Laser", "Bodyguard", "Tank",
        })
        water = next(c for c in initial["board"][0] if c["water"])
        drowned = game.deploy(water["lane"], water["col"], "Harvester")
        self.assertIsNone(drowned["error"])
        self.assertEqual(drowned["food"], 0)
        self.assertIsNone(drowned["board"][water["lane"]][water["col"]]["ant"])
        while game.state["result"] is None:
            self.assertLess(game.state["turn"], 30)
            game.round()
        self.assertEqual(game.state["result"], "lose")
        self.assertEqual(game.state["trace"]["line"], 771)
        self.assertEqual(game.round(), [game.state])
        self.assertEqual(game.step(), game.state)
        self.assertTrue(game.deploy(0, 0, "Harvester")["error"])

    def test_both_matches_can_defeat_the_complete_course_assault_plan(self):
        # Ordinary legal deployments, from placement phases throughout two recorded games.
        opening = [
            (4, 1, 2, "Bodyguard"), (4, 0, 0, "Harvester"), (5, 1, 0, "Harvester"),
            (6, 0, 1, "Harvester"), (7, 2, 1, "Thrower"), (8, 1, 1, "Thrower"),
            (8, 0, 2, "Thrower"), (9, 1, 2, "Thrower"), (10, 1, 1, "Thrower"),
            (11, 1, 1, "Thrower"), (11, 1, 2, "Thrower"), (12, 1, 1, "Thrower"),
            (13, 1, 0, "Thrower"), (14, 1, 0, "Thrower"), (15, 1, 1, "Thrower"),
            (16, 2, 2, "Thrower"), (18, 2, 3, "Thrower"), (20, 2, 3, "Thrower"),
            (21, 2, 3, "Thrower"),
        ]
        fresh = [
            (1, 0, 0, "Harvester"), (3, 1, 0, "Harvester"), (4, 2, 0, "Harvester"),
            (5, 0, 1, "Harvester"), (6, 1, 1, "Thrower"), (7, 0, 3, "Thrower"),
            (8, 2, 3, "Thrower"), (10, 1, 4, "Thrower"), (16, 0, 0, "remove"),
            (16, 0, 0, "Thrower"), (17, 0, 1, "remove"),
        ]
        for mode, moves in [("opening", opening), ("fresh", fresh)]:
            with self.subTest(mode=mode):
                game = Match(mode)
                if mode == "fresh":
                    random.seed(61)  # Hold the original Hive's random entrance choices steady.
                encountered = set()
                while not game.state["result"] and game.state["turn"] < 40:
                    for turn, lane, col, kind in moves:
                        if turn == game.state["turn"]:
                            state = game.remove(lane, col) if kind == "remove" else game.deploy(lane, col, kind)
                            self.assertIsNone(state["error"])
                    for state in game.round():
                        encountered.update(b["type"] for row in state["board"] for cell in row for b in cell["bees"])
                self.assertEqual(encountered, {"Bee", "Wasp", "Boss"})
                self.assertEqual(game.state["result"], "win")
                self.assertEqual(game.state["remainingBees"], 0)
                self.assertEqual(game.state["trace"]["line"], 702)

    def test_each_implemented_ant_is_deployable_and_water_can_end_a_queen_match(self):
        initial = Match("fresh").state
        for card in initial["catalog"]:
            with self.subTest(type=card["type"]):
                game = Match("fresh")
                game.deploy(0, 0, "Harvester")
                while game.state["food"] < card["cost"]:
                    game.round()
                food = game.state["food"]
                state = game.deploy(0, 1, card["type"])
                self.assertIsNone(state["error"])
                self.assertEqual(state["board"][0][1]["ant"]["health"], card["health"])
                self.assertEqual(food - state["food"], card["cost"])
        game = Match("fresh")
        game.deploy(0, 0, "Harvester")
        while game.state["food"] < 7:
            game.round()
        lost = game.deploy(1, 2, "Queen")
        self.assertEqual((lost["phase"], lost["result"], lost["trace"]["line"]), ("over", "lose", 465))


if __name__ == "__main__":
    unittest.main()
