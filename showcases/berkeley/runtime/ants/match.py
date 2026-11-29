"""A pausable view of the original CS 61A GameState generator."""
from collections import deque
from contextlib import contextmanager
from functools import partial
import json
import random
import sys

import ants
from ants_plans import make_easy_assault_plan


NAMES = {
    "Harvester": "采集蚁", "Thrower": "投掷蚁", "Short": "短程投掷蚁", "Long": "长程投掷蚁",
    "Fire": "火蚁", "Wall": "墙蚁", "Hungry": "饥饿蚁", "Ninja": "忍者蚁",
    "Scuba": "潜水投掷蚁", "Queen": "蚁后", "Laser": "激光蚁", "Bodyguard": "保镖蚁",
    "Tank": "坦克蚁", "Bee": "蜜蜂", "Wasp": "黄蜂", "Boss": "蜂王",
}
CATALOG = [
    {"type": cls.name, "cost": cls.food_cost, "health": cls().health, "damage": cls.damage,
     "container": cls.is_container, "waterproof": cls.is_waterproof}
    for cls in ants.ant_types()
]
# Call sites in the SHA-256-pinned course file. A target's own overrides (Boss, Fire,
# Queen) can sit between the attack and the common Insect.reduce_health method.
DAMAGE_SITES = {
    204: ("attack", "ThrowerAnt.throw_at", "投出叶片"),
    273: ("reflect", "FireAnt.reduce_health", "反弹伤害"),
    277: ("burst", "FireAnt.reduce_health", "释放临终火焰"),
    314: ("attack", "HungryAnt.action", "吞食蜜蜂"),
    393: ("attack", "TankAnt.action", "发动溅射"),
    494: ("attack", "NinjaAnt.action", "攻击同格蜜蜂"),
    549: ("attack", "LaserAnt.action", "发射光束"),
    567: ("sting", "Bee.sting", "叮刺"),
}


def insect_view(insect):
    if insect is None:
        return None
    view = {"id": insect.id, "type": insect.name, "health": insect.health, "damage": insect.damage}
    if getattr(insect, "is_doubled", False):
        view["doubled"] = True
    if isinstance(insect, ants.HungryAnt):
        view["chew"] = insect.turns_to_chew
    if isinstance(insect, ants.LaserAnt):
        view["shots"] = insect.insects_shot
    return view


def trace(kind, text, symbol, line, end_line=None, points=()):
    return {
        "kind": kind, "text": text, "symbol": symbol,
        "file": "project/ants/ants.py", "line": line, "endLine": end_line or line,
        "focus": [{"lane": lane, "col": col} for lane, col in dict.fromkeys(p for p in points if p is not None)],
    }


def at_return(frame, observe):
    """Take the snapshot after this original method has changed its objects."""
    frame.f_trace_lines = False

    def watch(current, event, value):
        if event == "return":
            observe()
        return watch

    return watch


def course_caller(frame, line_numbers):
    while frame and frame.f_globals is ants.__dict__:
        if frame.f_lineno in line_numbers:
            return frame
        frame = frame.f_back
    return None


class RoundTrace:
    """Record each damage, movement, harvest and boost at its actual Python call site."""
    def __init__(self, match):
        self.match = match
        self.turn = match.game.time + 1
        self.frames = []
        self.wave = []
        self.result_line = None
        self.result_point = None
        self.side = "ants"

    @contextmanager
    def recording(self):
        previous = sys.gettrace()
        sys.settrace(self.on_call)
        try:
            yield
        finally:
            sys.settrace(previous)

    def emit(self, action, actor, frame):
        action["side"] = self.side
        caller = course_caller(frame, (364, 395))
        if caller and caller.f_locals["self"].ant_contained is actor:
            container = caller.f_locals["self"]
            symbol = "TankAnt.action" if caller.f_lineno == 395 else "ContainerAnt.action"
            action["via"] = {"symbol": symbol, "line": caller.f_lineno}
            action["text"] = NAMES[container.name] + "保护下的" + action["text"]
        self.frames.append(self.match.snapshot("acting", action, self.turn))

    def on_call(self, frame, event, value):
        if frame.f_globals is not ants.__dict__:
            return None
        code = frame.f_code
        if code is ants.Insect.reduce_health.__code__:
            return self.watch_damage(frame)
        if code is ants.Bee.move_to.__code__:
            return self.watch_move(frame)
        if code is ants.Ant.double.__code__:
            return self.watch_boost(frame)
        if code is ants.HarvesterAnt.action.__code__:
            return self.watch_harvest(frame)
        if code is ants.HungryAnt.action.__code__:
            return self.watch_chewing(frame)
        if code is ants.ants_lose.__code__:
            self.result_line = frame.f_back.f_lineno
        return None

    def watch_damage(self, frame):
        source = course_caller(frame.f_back, DAMAGE_SITES)
        if source is None:
            return None
        actor = source.f_locals["self"]
        target = frame.f_locals["self"]
        before = target.health
        source_point = self.match.coords.get(actor.place)
        target_point = self.match.coords.get(target.place)
        line = source.f_lineno
        kind, symbol, verb = DAMAGE_SITES[line]

        def finished():
            if isinstance(target, ants.QueenAnt) and target.health <= 0:
                self.result_point = target_point
            if before == target.health:
                return
            text = f"{NAMES[actor.name]}{verb}，{NAMES[target.name]}生命 {before:g} → {target.health:g}。"
            self.emit(trace(kind, text, symbol, line, points=[source_point, target_point]), actor, source)

        return at_return(frame, finished)

    def watch_move(self, frame):
        bee = frame.f_locals["self"]
        origin = self.match.coords.get(bee.place)
        dest = frame.f_locals["place"]
        caller = frame.f_back

        def finished():
            if origin is None:
                self.wave.append(bee)
                return
            target = self.match.coords.get(bee.place)
            if target is None:
                if dest is self.match.game.base:
                    self.result_point = origin
                return
            text = f"{NAMES[bee.name]}沿出口前进，从第 {origin[1] + 1} 格走到第 {target[1] + 1} 格。"
            self.emit(trace("move", text, "Bee.action", caller.f_lineno, points=[origin, target]), bee, caller)

        return at_return(frame, finished)

    def watch_boost(self, frame):
        ally = frame.f_locals["self"]
        if ally.is_doubled:
            return None
        caller = frame.f_back
        queen = caller.f_locals["self"]
        before = ally.damage
        points = [self.match.coords.get(queen.place), self.match.coords.get(ally.place)]

        def finished():
            text = f"蚁后为{NAMES[ally.name]}加倍，伤害 {before:g} → {ally.damage:g}。"
            if before == 0:
                text = f"蚁后为{NAMES[ally.name]}施加增益，其基础伤害为 0。"
            self.emit(trace("boost", text, "Ant.double", frame.f_lineno, points=points), queen, caller)

        return at_return(frame, finished)

    def watch_harvest(self, frame):
        ant = frame.f_locals["self"]
        before = self.match.game.food

        def finished():
            text = f"采集蚁带回一份食物，库存 {before} → {self.match.game.food}。"
            self.emit(trace("harvest", text, "HarvesterAnt.action", frame.f_lineno,
                            points=[self.match.coords.get(ant.place)]), ant, frame)

        return at_return(frame, finished)

    def watch_chewing(self, frame):
        ant = frame.f_locals["self"]
        if not ant.turns_to_chew:
            return None  # Eating is captured at the damage call on line 314.

        def finished():
            remaining = ant.turns_to_chew
            text = f"饥饿蚁继续咀嚼，还需 {remaining} 回合。" if remaining else "饥饿蚁咀嚼完毕，下轮可以进食。"
            self.emit(trace("chew", text, "HungryAnt.action", frame.f_lineno,
                            points=[self.match.coords.get(ant.place)]), ant, frame)

        return at_return(frame, finished)

class Match:
    def __init__(self, mode):
        if mode not in ("opening", "fresh"):
            raise ValueError("未知的开局方式。")
        self.mode = mode
        self.result = None
        self.pending = deque()
        ants.Insect.next_id = 0
        prepared = mode == "opening"
        random.seed(0 if prepared else None)
        plan = make_easy_assault_plan(ants)
        if prepared:
            plan.add_wave(ants.Bee, 3, 0, 1)
        layout = partial(ants.wet_layout, moat_frequency=5) if prepared else ants.wet_layout
        self.game = ants.GameState(ants.Hive(plan), ants.ant_types(), layout,
                                   (3, 6 if prepared else 9), 8 if prepared else 2)
        self.coords = {place: tuple(map(int, place.name.split("_")[1:]))
                       for place in self.game.places.values() if not place.is_hive}
        self.places = {coord: place for place, coord in self.coords.items()}
        self.loop = self.game.simulate()
        next(self.loop)  # Hive strategy, then the original generator pauses for placement.
        if prepared:
            self.game.deploy_ant("tunnel_2_0", "Harvester")
            for _ in range(3):
                next(self.loop)
                next(self.loop)
            self.game.deploy_ant("tunnel_1_2", "Thrower")
            start = trace("opening", "蜜蜂已逼近中路投掷蚁。把保镖蚁放在投掷蚁所在格，观察两者如何协作。",
                          "GameState.deploy_ant", 733, 735, [(1, 2)])
        else:
            start = trace("opening", "蜂群尚在巢中。部署采集蚁，每回合增加一份食物。",
                          "GameState.simulate", 710, 711)
        self.state = self.snapshot("deploy", start)

    def snapshot(self, phase, action, turn=None):
        game = self.game
        rows, cols = game.dimensions
        board = []
        for lane in range(rows):
            row = []
            for col in range(cols):
                place = self.places[lane, col]
                row.append({
                    "lane": lane, "col": col, "water": isinstance(place, ants.Water),
                    "ant": insect_view(place.ant),
                    "contained": insect_view(getattr(place.ant, "ant_contained", None)),
                    "bees": [insect_view(bee) for bee in place.bees],
                })
            board.append(row)
        hive = game.beehive
        next_wave = None
        for time, wave in sorted(hive.assault_plan.items()):
            waiting = [bee.name for bee in wave if bee.place is hive]
            if waiting:
                next_wave = {"turn": time + 1, "count": len(waiting), "types": waiting}
                break
        return {
            "mode": self.mode, "turn": turn if turn is not None else game.time + 1,
            "phase": phase, "result": self.result, "food": game.food, "board": board,
            "catalog": CATALOG, "hiveCount": len(hive.bees), "nextWave": next_wave,
            "remainingBees": sum(bee.health > 0 for bee in hive.assault_plan.all_bees()),
            "trace": action, "error": None,
        }

    def placement_error(self, lane, col):
        if self.state["result"]:
            return "本局已结束，可以重新开局。"
        if self.pending:
            return "本轮行动尚未结束，推进到下一回合即可部署。"
        if type(lane) is not int or type(col) is not int or (lane, col) not in self.places:
            return "请选择通道内的格子。"
        return None

    def deploy(self, lane, col, kind):
        error = self.placement_error(lane, col)
        if error:
            return dict(self.state, error=error)
        if not isinstance(kind, str) or kind not in self.game.ant_types:
            return dict(self.state, error="请选择可部署的蚂蚁。")
        point = (lane, col)
        place = self.places[point]
        original = place.ant
        cost = self.game.ant_types[kind].food_cost
        try:
            ant = self.game.deploy_ant(place.name, kind)
        except AssertionError:
            return dict(self.state, error="这格容不下所选蚂蚁。保镖蚁或坦克蚁可以和一名普通蚂蚁同格。")
        except ants.AntsLoseException:  # A Queen placed directly in water dies during deployment.
            self.result = "lose"
            action = trace("lose", "蚁后落水阵亡，蜂群获胜。", "QueenAnt.reduce_health", 465, points=[point])
            self.state = self.snapshot("over", action)
            return self.state
        if ant is None:
            return dict(self.state, error=f"{NAMES[kind]}需要 {cost} 份食物，目前有 {self.game.food} 份。")
        if ant.health <= 0:
            action = trace("deploy", f"{NAMES[kind]}落水阵亡，消耗 {cost} 份食物。", "Water.add_insect", 407, 409, [point])
        elif original:
            host = place.ant
            text = f"{NAMES[host.name]}护住{NAMES[host.ant_contained.name]}，消耗 {cost} 份食物。"
            line, end = (124, 125) if host is original else (126, 128)
            action = trace("deploy", text, "Ant.add_to", line, end, [point])
        else:
            action = trace("deploy", f"{NAMES[kind]}就位，消耗 {cost} 份食物。", "GameState.deploy_ant", 733, 735, [point])
        self.state = self.snapshot("deploy", action)
        return self.state

    def remove(self, lane, col):
        error = self.placement_error(lane, col)
        if error:
            return dict(self.state, error=error)
        point = (lane, col)
        place = self.places[point]
        ant = place.ant
        if ant is None:
            return dict(self.state, error="这格没有可以撤下的蚂蚁。")
        self.game.remove_ant(place.name)
        if place.ant:
            action = trace("remove", f"{NAMES[ant.name]}撤下，{NAMES[place.ant.name]}留在原格。",
                           "ContainerAnt.remove_from", 354, 355, [point])
        else:
            action = trace("remove", f"{NAMES[ant.name]}撤下。", "GameState.remove_ant", 740, 741, [point])
        self.state = self.snapshot("deploy", action)
        return self.state

    def prepare_round(self):
        recorder = RoundTrace(self)
        with recorder.recording():
            result = next(self.loop)  # Ant phase; Python increments GameState.time, then yields.
            if result is None:
                recorder.side = "bees"
                result = next(self.loop)  # Bee phase, next hive strategy, then placement or a result.
        frames = recorder.frames
        if result is not None:
            self.result = "win" if result else "lose"
            if result:
                action = trace("win", "最后一只蜜蜂被消灭，蚁群守住了家园。", "GameState.bees_take_actions", 702)
            elif recorder.result_line == 465:
                action = trace("lose", "蚁后阵亡，蜂群获胜。", "QueenAnt.reduce_health", 465, points=[recorder.result_point])
            else:
                action = trace("lose", "蜜蜂穿过通道抵达家园，蜂群获胜。", "AntHomeBase.add_insect", 771, points=[recorder.result_point])
            frames.append(self.snapshot("over", action, recorder.turn))
        elif recorder.wave:
            bees = recorder.wave
            text = "、".join(NAMES[bee.name] for bee in bees) + "从蜂巢进入通道。"
            action = trace("wave", text, "Hive.strategy", 640, 641, [self.coords[bee.place] for bee in bees])
            frames.append(self.snapshot("deploy", action))
        elif frames:
            # Preserve the final meaningful action alongside the generator's new placement state.
            frames[-1] = self.snapshot("deploy", frames[-1]["trace"])
        else:
            action = trace("turn", "本轮没有昆虫行动，可以继续布防。", "GameState.simulate", 713, 714)
            frames.append(self.snapshot("deploy", action))
        self.pending.extend(frames)

    def step(self):
        if not self.pending:
            if self.result:
                return self.state
            self.prepare_round()
        self.state = self.pending.popleft()
        return self.state

    def round(self):
        frames = [self.step()]
        while self.pending:
            frames.append(self.step())
        return frames


def make_dispatch():
    """One worker owns one live generator, replaced atomically on restart."""
    match = None

    def dispatch(payload):
        nonlocal match
        data = json.loads(payload)
        command, args = data["command"], data["args"]
        if command == "reset":
            match = Match(*args)
            result = match.state
        elif match is None:
            raise ValueError("请先开始一局游戏。")
        elif command in ("deploy", "remove", "step", "round"):
            result = getattr(match, command)(*args)
        else:
            raise ValueError("未知的游戏操作。")
        return json.dumps(result, ensure_ascii=False, separators=(",", ":"))

    return dispatch
