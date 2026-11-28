"""Run fixed reference calls against the original CS 61A submission."""
import contextlib
import importlib.util
import io
import json
import sys
from pathlib import Path
from types import SimpleNamespace

root = Path(sys.argv[1])
modules = {}


def submission(path):
    if path not in modules:
        location = root / path
        sys.path.insert(0, str(location.parent))
        spec = importlib.util.spec_from_file_location('submitted_' + location.stem, location)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        modules[path] = module
    return modules[path]


def native(module, method, args):
    if method == 'roll':
        count, seq = args
        return module.roll_dice(count, module.make_test_dice(*seq))
    if method in ('turn', 'update'):
        n, score, opp, seq = args
        fn = module.take_turn if method == 'turn' else module.sus_update
        return fn(n, score, opp, module.make_test_dice(*seq))
    if method == 'best_dice':
        seq, samples = args
        return module.max_scoring_num_rolls(module.make_test_dice(*seq), samples)
    if method == 'avg_dice':
        seq, samples, n = args
        return module.make_averaged(module.roll_dice, samples)(n, module.make_test_dice(*seq))
    if method == 'play_fixed':
        a, b, seq, goal, use_sus = args
        return list(module.play(module.always_roll(a), module.always_roll(b),
                                module.sus_update if use_sus else module.simple_update,
                                dice=module.make_test_dice(*seq), goal=goal))
    if method == 'check_about':
        subject, text = args
        return module.about(subject)(text)
    if method == 'progress':
        typed, words, player = args
        return module.report_progress(typed, words, player, lambda _: None)
    if method == 'fix_word':
        typed, choices, fn, cap = args
        return module.autocorrect(typed, choices, getattr(module, fn), cap)
    if method == 'fastest':
        return module.fastest_words(module.match(*args))
    if method == 'prod':
        n, name = args
        return module.product(n, getattr(module, name))
    if method == 'fold':
        n, start = args
        return module.accumulate(lambda x, y: x + y + 1, start, n, module.square)
    if method == 'map_nested':
        values, = args
        module.deep_map(lambda x: x * x, values)
        return values
    if method == 'balance':
        def build(node):
            if isinstance(node, list):
                return module.mobile(*(module.arm(size, build(end)) for size, end in node))
            return module.planet(node)
        return module.balanced(build(args[0]))
    if method == 'onion':
        return module.make_onion(lambda x: x + 1, lambda x: x * 2)(*args)
    if method == 'reverse':
        values, offset = args
        module.partial_reverse(values, offset)
        return values
    if method == 'iter_count':
        values, n, x = args
        return module.count_occurrences(iter(values), n, x)
    if method == 'iter_repeat':
        values, n = args
        return module.repeated(iter(values), n)
    if method == 'closest':
        a, b, query = args
        return module.closer_city(*query, module.make_city('A', *a), module.make_city('B', *b))
    if method == 'retire':
        balance, target = args
        account = module.Account('sample')
        account.deposit(balance)
        return account.time_to_retire(target)
    if method == 'checking':
        balance, amounts = args
        account = module.FreeChecking('sample')
        account.deposit(balance)
        return ' → '.join(str(account.withdraw(amount)) for amount in amounts)
    if method == 'target':
        kind, pos, with_hive = args
        places = [module.Place('P0')]
        for i in range(1, 9):
            places.append(module.Place('P' + str(i), places[-1]))
        if with_hive:
            hive = module.Hive(module.AssaultPlan())
            places[-1].entrance = hive
            places.append(hive)
        ant = {'短程': module.ShortThrower, '长程': module.LongThrower, '普通': module.ThrowerAnt}[kind]()
        places[0].add_insect(ant)
        bee = module.Bee(2)
        places[pos].add_insect(bee)
        return ant.nearest_bee() is bee
    if method == 'reflected':
        hp, amount, healths = args
        cell = module.Place('P0')
        ant = module.FireAnt(hp)
        cell.add_insect(ant)
        bees = [module.Bee(h) for h in healths]
        for bee in bees:
            cell.add_insect(bee)
        ant.reduce_health(amount)
        return f'火蚁 {ant.health} · 蜜蜂 {[b.health for b in bees]}'
    if method == 'laser':
        locations, shot = args
        cells = [module.Place('P0')]
        for i in range(1, max([0] + [d for d, _, _ in locations]) + 1):
            cells.append(module.Place('P' + str(i), cells[-1]))
        ant = module.LaserAnt()
        ant.insects_shot = shot
        cells[0].add_insect(ant)
        targets = []
        for d, kind, hp in locations:
            target = module.Bee(hp) if kind == '蜂' else module.HarvesterAnt(hp)
            cells[d].add_insect(target)
            targets.append((d, kind, target))
        ant.action(SimpleNamespace())
        return [[target.health for _, _, target in targets], ant.insects_shot]
    if method == 'vending':
        name, price, operations = args
        machine = module.VendingMachine(name, price)
        for op in operations:
            response = getattr(machine, op[0])(*op[1:])
        return f'{response}  库存 {machine.number}，余额 $' + str(machine.balance)
    return getattr(module, method)(*args)


answers = []
for request in json.load(sys.stdin):
    module = submission(request['path'])
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            value = native(module, request['method'], request['args'])
        if type(value).__name__ == 'Link' or isinstance(value, tuple):
            value = repr(value)
        answers.append({'value': value, 'representation': repr(value)})
    except Exception as error:
        answers.append({'error': type(error).__name__, 'detail': str(error)})
print(json.dumps(answers))
