// Public course prompts at 2706c3273f88314a03fb33b9c3739d3c2b5e8b80.
// Code groups store [first line, last line, expression, optional response].
// Locked lab expressions were run with CPython, using only the checked-in prompts.
export default [
  {
    file: "lab/lab00/tests/python-basics.py",
    groups: [
      {
        kind: "provided",
        rows: [
          [9, 9, "x = 20"],
          [10, 10, "x + 2", "22"],
          [12, 12, "x", "20"],
          [14, 14, "y = 5"],
          [15, 15, "y = y + 3"],
          [16, 16, "y * 2", "16"],
          [18, 18, "y + x", "28"],
        ],
      },
    ],
  },
  {
    file: "lab/lab01/tests/control.py",
    groups: [
      {
        kind: "provided",
        rows: [
          [
            9,
            15,
            "def xk(c, d):\n    if c == 4:\n        return 6\n    elif d >= 4:\n        return 6 + 7 + c\n    else:\n        return 25",
          ],
          [16, 16, "xk(10, 10)", "23"],
          [18, 18, "xk(10, 6)", "23"],
          [20, 20, "xk(4, 6)", "6"],
          [22, 22, "xk(0, 0)", "25"],
        ],
      },
      {
        kind: "provided",
        rows: [
          [
            31,
            39,
            "def how_big(x):\n    if x > 10:\n        print('huge')\n    elif x > 5:\n        return 'big'\n    if x > 0:\n        print('positive')\n    else:\n        print(0)",
          ],
          [40, 40, "how_big(7)  # Be careful with quotation marks!", "'big'"],
          [42, 42, "print(how_big(7))  # Be careful with quotation marks!", "big"],
          [44, 44, "how_big(12)", "huge\npositive"],
          [47, 47, "print(how_big(12))", "huge\npositive\nNone"],
          [51, 51, "print(how_big(1), how_big(0))", "positive\n0\nNone None"],
        ],
      },
      {
        kind: "provided",
        rows: [
          [68, 68, "n = 3"],
          [
            69,
            71,
            "while n >= 0:  # If this loops forever, just type Infinite Loop\n    n -= 1\n    print(n)",
            "2\n1\n0\n-1",
          ],
        ],
      },
      {
        kind: "provided",
        rows: [
          [83, 83, "negative = -12"],
          [
            84,
            87,
            "while negative: # If this loops forever, just type Infinite Loop\n   if negative + 6:\n       print(negative)\n   negative += 3",
            "-12\n-9\n-3",
          ],
        ],
      },
    ],
  },
  {
    file: "lab/lab01/tests/debugging-quiz.py",
    groups: [
      {
        kind: "question",
        rows: [
          17,
          29,
          'In the following traceback, what is the most recent function call? Traceback (most recent call last): File "temp.py", line 10, in <module> f("hi") File "temp.py", line 2, in f return g(x + x, x) File "temp.py", line 5, in g return h(x + y * 5) File "temp.py", line 8, in h return x + 0 TypeError: must be str, not int',
          ['f("hi")', "g(x + x, x)", "h(x + y * 5)"],
          2,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          41,
          53,
          'In the following traceback, what is the cause of this error? Traceback (most recent call last): File "temp.py", line 10, in <module> f("hi") File "temp.py", line 2, in f return g(x + x, x) File "temp.py", line 5, in g return h(x + y * 5) File "temp.py", line 8, in h return x + 0 TypeError: must be str, not int',
          [
            "the code attempted to add a string to an integer",
            "the code looped infinitely",
            "there was a missing return statement",
          ],
          0,
          [32, 32],
        ],
      },
      {
        kind: "question",
        rows: [
          93,
          93,
          "How do you write a doctest asserting that square(2) == 4?",
          [
            "def square(x): ''' doctest: (2, 4) ''' return x * x",
            "def square(x): ''' input: 2 output: 4 ''' return x * x",
            "def square(x): ''' square(2) 4 ''' return x * x",
            "def square(x): ''' >>> square(2) 4 ''' return x * x",
          ],
          3,
          [56, 56],
        ],
      },
      {
        kind: "question",
        rows: [
          105,
          105,
          "When should you use print statements?",
          [
            "For permanant debugging so you can have long term confidence in your code",
            "To ensure that certain conditions are true at certain points in your code",
            "To investigate the values of variables at certain points in your code",
          ],
          2,
          [96, 96],
        ],
      },
      {
        kind: "question",
        rows: [
          117,
          117,
          "How do you prevent the ok autograder from interpreting print statements as output?",
          [
            "You don't need to do anything, ok only looks at returned values, not printed values",
            "Print with 'DEBUG:' at the front of the outputted line",
            "Print with # at the front of the outputted line",
          ],
          1,
          [108, 108],
        ],
      },
      {
        kind: "question",
        rows: [
          130,
          130,
          "What is the best way to open an interactive terminal to investigate a failing test for question sum_digits in assignment lab01?",
          [
            "python3 ok -q sum_digits -i",
            "python3 ok -q sum_digits --trace",
            "python3 ok -q sum_digits",
            "python3 -i lab01.py",
          ],
          0,
          [120, 120],
        ],
      },
      {
        kind: "question",
        rows: [
          144,
          144,
          "Which of the following is NOT true?",
          [
            "Code that returns a wrong answer instead of crashing is generally better as it at least works fine",
            "Testing is very important to ensure robust code",
            "Debugging is not a substitute for testing",
            "It is generally bad practice to release code with debugging print statements left in",
            "It is generally good practice to release code with assertion statements left in",
          ],
          0,
          [133, 133],
        ],
      },
    ],
  },
  {
    file: "lab/lab01/tests/if-statements.py",
    groups: [
      {
        kind: "executed",
        rows: [
          [
            9,
            14,
            "def ab(c, d):\n    if c > 5:\n        print(c)\n    elif c > 7:\n        print(d)\n    print('foo')",
          ],
          [15, 15, "ab(10, 20)", "10\nfoo"],
        ],
      },
      {
        kind: "executed",
        rows: [
          [
            26,
            34,
            "def bake(cake, make):\n   if cake == 0:\n       cake = cake + 1\n       print(cake)\n   if cake == 1:\n       print(make)\n   else:\n       return cake\n   return make",
          ],
          [35, 35, "bake(0, 29)", "1\n29\n29"],
          [40, 40, 'bake(1, "mashed potatoes")', "mashed potatoes\n'mashed potatoes'"],
        ],
      },
    ],
  },
  {
    file: "lab/lab02/tests/hof-wwpd.py",
    groups: [
      {
        kind: "executed",
        rows: [
          [
            10,
            15,
            "def cake():\n   print('beets')\n   def pie():\n       print('sweets')\n       return 'cake'\n   return pie",
          ],
          [16, 16, "chocolate = cake()", "beets"],
          [19, 19, "chocolate", "Function"],
          [22, 22, "chocolate()", "sweets\n'cake'"],
          [26, 26, "more_chocolate, more_cake = chocolate(), cake", "sweets"],
          [29, 29, "more_chocolate", "'cake'"],
          [
            34,
            38,
            "def snake(x, y):\n   if cake == more_cake:\n       return chocolate\n   else:\n       return x + y",
          ],
          [39, 39, "snake(10, 20)", "Function"],
          [42, 42, "snake(10, 20)()", "sweets\n'cake'"],
          [46, 46, "cake = 'cake'"],
          [47, 47, "snake(10, 20)", "30"],
        ],
      },
    ],
  },
  {
    file: "lab/lab02/tests/lambda.py",
    groups: [
      {
        kind: "concept",
        rows: [
          18,
          18,
          "Which of the following statements describes a difference between a def statement and a lambda expression?",
          [
            "A lambda expression does not automatically bind the function that it returns to a name.",
            "A lambda expression cannot have more than two parameters.",
            "A lambda expression cannot return another function.",
            "A def statement can only have one line in its body.",
          ],
          0,
          [10, 10],
        ],
      },
      {
        kind: "concept",
        rows: [
          31,
          34,
          "How many formal parameters does the following lambda expression have? lambda a, b: c + d",
          ["one", "two", "three", "Not enough information"],
          1,
          [24, 24],
        ],
      },
      {
        kind: "concept",
        rows: [
          47,
          47,
          "When is the return expression of a lambda expression executed?",
          [
            "When the function returned by the lambda expression is called.",
            "When you assign the lambda expression to a name.",
            "When the lambda expression is evaluated.",
            "When you pass the lambda expression into another function.",
          ],
          0,
          [39, 39],
        ],
      },
      {
        kind: "executed",
        rows: [
          [58, 58, "lambda x: x  # A lambda expression with one parameter x", "Function"],
          [61, 61, "a = lambda x: x  # Assigning a lambda function to the name a"],
          [62, 62, "a(5)", "5"],
          [65, 65, "(lambda: 3)()  # Using a lambda expression as an operator in a call exp.", "3"],
          [68, 68, "b = lambda x, y: lambda: x + y # Lambdas can return other lambdas!"],
          [69, 69, "c = b(8, 4)"],
          [70, 70, "c", "Function"],
          [73, 73, "c()", "12"],
          [76, 76, "d = lambda f: f(4)  # They can have functions as arguments as well"],
          [77, 78, "def square(x):\n    return x * x"],
          [79, 79, "d(square)", "16"],
        ],
      },
      {
        kind: "executed",
        rows: [
          [90, 90, "higher_order_lambda = lambda f: lambda x: f(x)"],
          [91, 91, "g = lambda x: x * x"],
          [
            92,
            92,
            "higher_order_lambda(2)(g) # Which argument belongs to which function call?",
            "TypeError",
          ],
          [95, 95, "higher_order_lambda(g)(2)", "4"],
          [98, 98, "call_thrice = lambda f: lambda x: f(f(f(x)))"],
          [99, 99, "call_thrice(lambda y: y + 1)(0)", "3"],
          [
            102,
            102,
            "print_lambda = lambda z: print(z) # When is the return expression of a lambda expression executed?",
          ],
          [103, 103, "print_lambda", "Function"],
          [106, 106, "one_thousand = print_lambda(1000)", "1000"],
          [
            109,
            109,
            "one_thousand # What did the call to print_lambda return? If it displays nothing, write Nothing",
            "Nothing",
          ],
        ],
      },
    ],
  },
  {
    file: "lab/lab02/tests/short-circuit.py",
    groups: [
      {
        kind: "executed",
        rows: [
          [9, 9, "True and 13", "13"],
          [12, 12, "False or 0", "0"],
          [15, 15, "not 10", "False"],
          [18, 18, "not None", "True"],
        ],
      },
      {
        kind: "executed",
        rows: [
          [34, 34, "True and 1 / 0  # If this errors, just type Error.", "ZeroDivisionError"],
          [37, 37, "True or 1 / 0  # If this errors, just type Error.", "True"],
          [40, 40, "-1 and 1 > 0 # If this errors, just type Error.", "True"],
          [43, 43, "-1 or 5", "-1"],
          [
            46,
            46,
            "(1 + 1) and 1  # If this errors, just type Error. If this is blank, just type Nothing.",
            "1",
          ],
        ],
      },
      { kind: "executed", rows: [[56, 56, 'print(3) or ""', "3\n''"]] },
      {
        kind: "executed",
        rows: [
          [
            73,
            79,
            'def f(x):\n    if x == 0:\n        return "zero"\n    elif x > 0:\n        return "positive"\n    else:\n        return ""',
          ],
          [80, 80, "0 or f(1)", "'positive'"],
          [83, 83, "f(0) or f(-1)", "'zero'"],
          [86, 86, "f(0) and f(-1)", "''"],
        ],
      },
    ],
  },
  {
    file: "lab/lab03/tests/list-comprehensions-wwpd.py",
    groups: [
      {
        kind: "provided",
        rows: [
          [9, 9, "[2 * x for x in range(4)]", "[0, 2, 4, 6]"],
          [11, 11, "[y for y in [6, 1, 6, 1] if y > 2]", "[6, 6]"],
          [13, 13, "[[1] + s for s in [[4], [5, 6]]]", "[[1, 4], [1, 5, 6]]"],
          [15, 15, "[z + 1 for z in range(10) if z % 3 == 0]", "[1, 4, 7, 10]"],
        ],
      },
    ],
  },
  {
    file: "lab/lab03/tests/lists-wwpd.py",
    groups: [
      {
        kind: "provided",
        rows: [
          [9, 9, "s = [7//3, 5, [4, 0, 1], 2]"],
          [10, 10, "s[0]", "2"],
          [12, 12, "s[2]", "[4, 0, 1]"],
          [14, 14, "s[-1]", "2"],
          [16, 16, "len(s)", "4"],
          [18, 18, "4 in s", "False"],
          [20, 20, "4 in s[2]", "True"],
          [22, 22, "s[2] + [3 + 2]", "[4, 0, 1, 5]"],
          [24, 24, "5 in s[2]", "False"],
          [26, 26, "s[2] * 2", "[4, 0, 1, 4, 0, 1]"],
          [28, 28, "list(range(3, 6))", "[3, 4, 5]"],
          [30, 30, "range(3, 6)", "range(3, 6)"],
          [32, 32, "r = range(3, 6)"],
          [33, 33, "[r[0], r[2]]", "[3, 5]"],
          [35, 35, "range(4)[-1]", "3"],
        ],
      },
    ],
  },
  {
    file: "lab/lab04/tests/pokemon.py",
    groups: [
      {
        kind: "provided",
        rows: [
          [9, 9, "pokemon = {'pikachu': 25, 'dragonair': 148, 'mew': 151}"],
          [10, 10, "pokemon['pikachu']", "25"],
          [12, 12, "len(pokemon)", "3"],
          [14, 14, "'mewtwo' in pokemon", "False"],
          [16, 16, "'pikachu' in pokemon", "True"],
          [18, 18, "25 in pokemon", "False"],
          [20, 20, "148 in pokemon.values()", "True"],
          [22, 22, "151 in pokemon.keys()", "False"],
          [24, 24, "'mew' in pokemon.keys()", "True"],
        ],
      },
    ],
  },
  {
    file: "lab/lab05/tests/iterators-wwpd.py",
    groups: [
      {
        kind: "provided",
        rows: [
          [11, 11, "s = [1, 2, 3, 4]"],
          [12, 12, "t = iter(s)"],
          [13, 13, "next(s)", "Error"],
          [15, 15, "next(t)", "1"],
          [17, 17, "next(t)", "2"],
          [19, 19, "next(iter(s))", "1"],
          [21, 21, "next(iter(s))", "1"],
          [23, 23, "next(t)", "3"],
          [25, 25, "next(t)", "4"],
        ],
      },
      {
        kind: "provided",
        rows: [
          [34, 34, "r = range(6)"],
          [35, 35, "r_iter = iter(r)"],
          [36, 36, "next(r_iter)", "0"],
          [38, 38, "[x + 1 for x in r]", "[1, 2, 3, 4, 5, 6]"],
          [40, 40, "[x + 1 for x in r_iter]", "[2, 3, 4, 5, 6]"],
          [42, 42, "next(r_iter)", "StopIteration"],
        ],
      },
      {
        kind: "provided",
        rows: [
          [51, 51, "map_iter = map(lambda x : x + 10, range(5))"],
          [52, 52, "next(map_iter)", "10"],
          [54, 54, "next(map_iter)", "11"],
          [56, 56, "list(map_iter)", "[12, 13, 14]"],
          [
            58,
            59,
            "for e in filter(lambda x : x % 4 == 0, range(1000, 1008)):\n    print(e)",
            "1000\n1004",
          ],
          [62, 62, "[x + y for x, y in zip([1, 2, 3], [4, 5, 6])]", "[5, 7, 9]"],
        ],
      },
    ],
  },
  {
    file: "lab/lab05/tests/list-mutation.py",
    groups: [
      {
        kind: "provided",
        rows: [
          [11, 11, "s = [6, 7, 8]"],
          [12, 12, "print(s.append(6))", "None"],
          [14, 14, "s", "[6, 7, 8, 6]"],
          [16, 16, "s.insert(0, 9)"],
          [17, 17, "s", "[9, 6, 7, 8, 6]"],
          [19, 19, "x = s.pop(1)"],
          [20, 20, "s", "[9, 7, 8, 6]"],
          [22, 22, "s.remove(x)"],
          [23, 23, "s", "[9, 7, 8]"],
          [25, 25, "a, b = s, s[:]"],
          [26, 26, "a is s", "True"],
          [28, 28, "b == s", "True"],
          [30, 30, "b is s", "False"],
          [32, 32, "a.pop()", "8"],
          [34, 34, "a + b", "[9, 7, 9, 7, 8]"],
          [36, 36, "s = [3]"],
          [37, 37, "s.extend([4, 5])"],
          [38, 38, "s", "[3, 4, 5]"],
          [40, 40, "a", "[9, 7]"],
          [42, 42, "s.extend([s.append(9), s.append(10)])"],
          [43, 43, "s", "[3, 4, 5, 9, 10, None, None]"],
        ],
      },
    ],
  },
  {
    file: "lab/lab07/tests/inheritance-abc.py",
    groups: [
      {
        kind: "provided",
        rows: [
          [9, 12, "class A:\n  x, y = 0, 0\n  def __init__(self):\n        return"],
          [13, 15, "class B(A):\n  def __init__(self):\n        return"],
          [16, 18, "class C(A):\n  def __init__(self):\n        return"],
          [19, 19, "print(A.x, B.x, C.x)", "0 0 0"],
          [21, 21, "B.x = 2"],
          [22, 22, "print(A.x, B.x, C.x)", "0 2 0"],
          [24, 24, "A.x += 1"],
          [25, 25, "print(A.x, B.x, C.x)", "1 2 1"],
          [27, 27, "obj = C()"],
          [28, 28, "obj.y = 1"],
          [29, 29, "C.y == obj.y", "False"],
          [31, 31, "A.y = obj.y"],
          [32, 32, "print(A.y, B.y, C.y, obj.y)", "1 1 1 1"],
        ],
      },
    ],
  },
  {
    file: "lab/lab07/tests/link.py",
    groups: [
      {
        kind: "provided",
        rows: [
          [9, 9, "from lab08 import *"],
          [10, 10, "link = Link(1000)"],
          [11, 11, "link.first", "1000"],
          [13, 13, "link.rest is Link.empty", "True"],
          [15, 15, "link = Link(1000, 2000)", "Error"],
          [17, 17, "link = Link(1000, Link())", "Error"],
        ],
      },
      {
        kind: "provided",
        rows: [
          [26, 26, "from lab08 import *"],
          [27, 27, "link = Link(1, Link(2, Link(3)))"],
          [28, 28, "link.first", "1"],
          [30, 30, "link.rest.first", "2"],
          [32, 32, "link.rest.rest.rest is Link.empty", "True"],
          [34, 34, "link.first = 9001"],
          [35, 35, "link.first", "9001"],
          [37, 37, "link.rest = link.rest.rest"],
          [38, 38, "link.rest.first", "3"],
          [40, 40, "link = Link(1)"],
          [41, 41, "link.rest = link"],
          [42, 42, "link.rest.rest is Link.empty", "False"],
          [44, 44, "link.rest.rest.rest.rest.first", "1"],
          [46, 46, "link = Link(2, Link(3, Link(4)))"],
          [47, 47, "link2 = Link(1, link)"],
          [48, 48, "link2.first", "1"],
          [50, 50, "link2.rest.first", "2"],
        ],
      },
      {
        kind: "provided",
        rows: [
          [59, 59, "from lab08 import *"],
          [60, 60, "link = Link(5, Link(6, Link(7)))"],
          [
            61,
            61,
            "link                  # Look at the __repr__ method of Link",
            "Link(5, Link(6, Link(7)))",
          ],
          [63, 63, "print(link)          # Look at the __str__ method of Link", "<5 6 7>"],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/00.py",
    groups: [
      {
        kind: "concept",
        rows: [
          26,
          29,
          "What is the significance of an Insect's health attribute? Does this value change? If so, how?",
          [
            "It represents health protecting the insect, so the insect can only be damaged when its health reaches 0",
            "It represents the strength of an insect against attacks, which doesn't change throughout the game",
            "It represents the amount of health the insect has left, so the insect is eliminated when it reaches 0",
          ],
          2,
          [18, 21],
        ],
      },
      {
        kind: "concept",
        rows: [
          42,
          42,
          "Which of the following is a class attribute of the Insect class?",
          ["damage", "health", "place", "bees"],
          0,
          [34, 34],
        ],
      },
      {
        kind: "concept",
        rows: [
          55,
          55,
          "Is the health attribute of the Ant class an instance attribute or class attribute? Why?",
          [
            "instance, each Ant instance needs its own health value",
            "instance, each Ant starts out with a different amount of health",
            "class, Ants of the same subclass all have the same amount of starting health",
            "class, when one Ant gets damaged, all ants receive the same amount of damage",
          ],
          0,
          [47, 47],
        ],
      },
      {
        kind: "concept",
        rows: [
          68,
          71,
          "Is the damage attribute of an Ant subclass (such as ThrowerAnt) an instance or class attribute? Why?",
          [
            "instance, each Ant does damage to bees at different rates",
            "instance, the damage an Ant depends on where the Ant is",
            "class, all Ants of the same subclass deal the same damage",
            "class, all Ants deal the same damage",
          ],
          2,
          [62, 62],
        ],
      },
      {
        kind: "concept",
        rows: [
          84,
          84,
          "Which class do both Ant and Bee inherit from?",
          ["Insect", "Place", "Bee", "Ant"],
          0,
          [76, 76],
        ],
      },
      {
        kind: "concept",
        rows: [
          103,
          103,
          "What do instances of Ant and instances of Bee have in common? Please choose the most correct answer.",
          [
            "Ants and Bees both have the attributes health, damage, and place and the methods reduce_health and action",
            "Ants and Bees both have the attribute damage and the methods reduce_health and action",
            "Ants and Bees both take the same action each turn",
            "Ants and Bees have nothing in common",
          ],
          0,
          [89, 92],
        ],
      },
      {
        kind: "concept",
        rows: [
          116,
          119,
          "How many insects can be in a single Place at any given time in the game (before Problem 8)?",
          [
            "There can be one Ant and many Bees in a single Place",
            "There can be one Bee and many Ants in a single Place",
            "There is no limit on the number of insects of any type in a single Place",
            "Only one insect can be in a single Place at a time",
          ],
          0,
          [108, 108],
        ],
      },
      {
        kind: "concept",
        rows: [
          132,
          132,
          "What does a Bee do during one of its turns?",
          [
            "The bee moves to the next place, then stings the ant in that place",
            "The bee flies to the nearest Ant and attacks it",
            "The bee stings the ant in its place or moves to the next place if there is no ant in its place",
            "The bee stings the ant in its place and then moves to the next place",
          ],
          2,
          [126, 126],
        ],
      },
      {
        kind: "concept",
        rows: [
          146,
          146,
          "When is the game lost?",
          [
            "When the bees enter the colony",
            "When the colony runs out of food",
            "When any bee reaches the end of the tunnel or when the Queen Ant is killed",
            "When any bee reaches the end of the tunnel and the Queen Ant is killed",
            "When no ants are left on the map",
          ],
          2,
          [139, 139],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/01.py",
    groups: [
      {
        kind: "question",
        rows: [
          26,
          26,
          "What is the purpose of the food_cost attribute?",
          [
            "Placing an ant into the colony will decrease the colony's total available food by that ant's food_cost",
            "Each turn, each Ant in the colony eats food_cost food from the colony's total available food",
            "Each turn, each Ant in the colony adds food_cost food to the colony's total available food",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          39,
          39,
          "What type of attribute is food_cost?",
          [
            "class, all Ants of the same subclass cost the same to place",
            "class, all Ants cost the same to place no matter what type of Ant it is",
            "instance, the food_cost of an Ant depends on the location it is placed",
            "instance, the food_cost of an Ant is randomized upon initialization",
          ],
          0,
          [29, 29],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/02.py",
    groups: [
      {
        kind: "question",
        rows: [
          21,
          21,
          "What does a Place represent in the game?",
          [
            "A single tile that an Ant can be placed on and that connects to other Places",
            "The entire space where the game takes place",
            "The tunnel that bees travel through",
            "Where the bees start out in the game",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          33,
          33,
          "p is a Place whose entrance is q and exit is r (q and r are not None). When is p.entrance first set to a non-None value?",
          ["When p is constructed", "When q is constructed", "Never, it is always set to None"],
          1,
          [24, 24],
        ],
      },
      {
        kind: "question",
        rows: [
          45,
          45,
          "p is a Place whose entrance is q and exit is r (q and r are not None). When is p.exit first set to a non-None value?",
          ["When p is constructed", "When q is constructed", "Never, it is always set to None"],
          0,
          [36, 36],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/03.py",
    groups: [
      {
        kind: "question",
        rows: [
          27,
          27,
          "What Bee should a ThrowerAnt throw at?",
          [
            "The ThrowerAnt finds the nearest place including and in front of its own place that has Bees and throws at a random Bee in that place",
            "The ThrowerAnt finds the nearest place behind its own place that has Bees and throws at a random Bee in that place",
            "The ThrowerAnt finds the nearest place in either direction that has Bees and throws at a random Bee in that place",
            "The ThrowerAnt throws at a random Bee in its own Place",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          40,
          40,
          "How do you get the Place object in front of another Place object?",
          [
            "The place's entrance instance attribute",
            "The place's exit instance attribute",
            "Increment the place by 1",
            "Decrement the place by 1",
          ],
          0,
          [30, 30],
        ],
      },
      {
        kind: "question",
        rows: [
          52,
          52,
          "What is the entrance of the first Place in a tunnel (i.e. where do the bees enter from)?",
          ["The Hive", "None", "An empty Place"],
          0,
          [43, 43],
        ],
      },
      {
        kind: "question",
        rows: [
          64,
          64,
          "How can you determine if a given Place is the Hive?",
          [
            "by using the is_hive attribute of the place instance",
            "by checking the bees attribute of the place instance",
            "by checking the ant attribute of the place instance",
          ],
          0,
          [55, 55],
        ],
      },
      {
        kind: "question",
        rows: [
          76,
          76,
          "What should nearest_bee return if there is no Bee in front of the ThrowerAnt in the tunnel?",
          ["None", "A random Bee in the Hive", "The closest Bee behind the ThrowerAnt"],
          0,
          [67, 67],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/04.py",
    groups: [
      {
        kind: "question",
        rows: [
          18,
          18,
          "What class do ShortThrower and LongThrower inherit from?",
          ["ThrowerAnt", "ShortThrower", "LongThrower", "Bee"],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          31,
          31,
          "What constraint does a regular ThrowerAnt have on its throwing distance?",
          [
            "A regular ThrowerAnt can only attack Bees at least 3 places away",
            "A regular ThrowerAnt can only attack Bees at most 3 places away",
            "A regular ThrowerAnt can only attack Bees at most 5 places away",
            "There is no restriction on how far a regular ThrowerAnt can throw",
          ],
          3,
          [21, 21],
        ],
      },
      {
        kind: "question",
        rows: [
          44,
          44,
          "What constraint does a LongThrower have on its throwing distance?",
          [
            "A LongThrower can only attack Bees at least 5 places away",
            "A LongThrower can only attack Bees at least 3 places away",
            "A LongThrower can only attack Bees at most 5 places away",
            "There is no restriction on how far a LongThrower can throw",
          ],
          0,
          [34, 34],
        ],
      },
      {
        kind: "question",
        rows: [
          57,
          57,
          "What constraint does a ShortThrower have on its throwing distance?",
          [
            "A ShortThrower can only attack Bees at least 3 places away",
            "A ShortThrower can only attack Bees at most 3 places away",
            "A ShortThrower can only attack Bees at most 5 places away",
            "There is no restriction on how far a ShortThrower can throw",
          ],
          1,
          [47, 47],
        ],
      },
      {
        kind: "question",
        rows: [
          70,
          74,
          "With the addition of these new ThrowerAnt subclasses, we must modify our definition of nearest_bee. Now what Bee should ThrowerAnts throw at?",
          [
            "The closest random Bee in front of it within range",
            "The closest random Bee behind it within range",
            "Any Bee in its current Place",
            "Any Bee within range",
          ],
          0,
          [60, 60],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/05.py",
    groups: [
      {
        kind: "question",
        rows: [
          21,
          21,
          "How can you obtain the current place of a FireAnt?",
          [
            "By accessing the place instance attribute, which is a Place object",
            "By accessing the place instance attribute, which is the name of some Place object",
            "By calling the Place constructor, passing in the FireAnt instance",
            "By calling the FireAnt constructor",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          40,
          40,
          "How can you obtain all of the Bees currently in a given place?",
          [
            "By accessing the bees instance attribute, which is a list of Bee objects",
            "By accessing the bees instance attribute, which is a dictionary of Bee objects",
            "By calling the add_insect method on the place instance",
            "By calling the Bee constructor, passing in the place instance",
          ],
          0,
          [24, 24],
        ],
      },
      {
        kind: "question",
        rows: [
          58,
          58,
          "Can you iterate over a list while mutating it?",
          [
            "Yes, but you should iterate over a copy of the list to avoid skipping elements",
            "Yes, you can mutate a list while iterating over it with no problems",
            "No, Python doesn't allow list mutation on a list that is being iterated through",
          ],
          0,
          [43, 43],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/06.py",
    groups: [
      {
        kind: "question",
        rows: [
          18,
          18,
          "What class does WallAnt inherit from?",
          ["Ant", "ThrowerAnt", "HungryAnt", "The WallAnt class does not inherit from any class"],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          31,
          31,
          "What is a WallAnt's action?",
          [
            "A WallAnt takes no action each turn",
            "A WallAnt increases its own health by 1 each turn",
            "A WallAnt reduces its own health by 1 each turn",
            "A WallAnt attacks all the Bees in its place each turn",
          ],
          0,
          [21, 21],
        ],
      },
      {
        kind: "question",
        rows: [
          43,
          43,
          "Where do Ant subclasses inherit the action method from?",
          [
            "Ant subclasses inherit the action method from the Insect class",
            "Ant subclasses inherit the action method from the Ant class",
            "Ant subclasses do not inherit the action method from any class",
          ],
          0,
          [34, 34],
        ],
      },
      {
        kind: "question",
        rows: [
          56,
          59,
          "If a subclass of Ant does not override the action method, what is the default action?",
          [
            "Nothing",
            "Throw a leaf at the nearest Bee",
            "Move to the next place",
            "Reduce the health of all Bees in its place",
          ],
          0,
          [46, 46],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/07.py",
    groups: [
      {
        kind: "question",
        rows: [
          24,
          24,
          "Should turns_to_chew be an instance or class attribute? Why?",
          [
            "instance, each HungryAnt instance chews independently of other HungryAnt instances",
            "instance, all HungryAnt instances in the game chew simultaneously",
            "class, each HungryAnt instance chews independently of other HungryAnt instances",
            "class, all HungryAnt instances in the game chew simultaneously",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          37,
          37,
          "When is a HungryAnt able to eat a Bee?",
          [
            "When it is not chewing, i.e. when its turns_to_chew attribute is 0",
            "When it is chewing, i.e. when its turns_to_chew attribute is at least 1",
            "Each turn",
            "Whenever a Bee is in its place",
          ],
          0,
          [27, 27],
        ],
      },
      {
        kind: "question",
        rows: [
          50,
          50,
          "When a HungryAnt is able to eat, which Bee does it eat?",
          [
            "A random Bee in the same place as itself",
            "The closest Bee in front of it",
            "The closest Bee behind it",
            "The closest Bee in either direction",
          ],
          0,
          [40, 40],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/08.py",
    groups: [
      {
        kind: "concept",
        rows: [
          16,
          16,
          "Did you complete all the unlocking tests for each subpart?",
          ["No, I will go do them right now", "Yes!"],
          null,
          [16, 16],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/08a.py",
    groups: [
      {
        kind: "question",
        rows: [
          18,
          18,
          "Where is the ant contained by a ContainerAnt stored?",
          [
            "In the ContainerAnt's ant_contained instance attribute",
            "In the ContainerAnt's ant_contained class attribute",
            "In its place's ant instance attribute",
            "Nowhere, a ContainerAnt has no knowledge of the ant that it's protecting",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          31,
          31,
          "How does a ContainerAnt guard its ant?",
          [
            "By protecting the ant from Bees and allowing it to perform its original action",
            "By attacking Bees that try to attack it",
            "By increasing the ant's health",
            "By allowing Bees to pass without attacking",
          ],
          0,
          [21, 21],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/08b.py",
    groups: [
      {
        kind: "question",
        rows: [
          21,
          21,
          "When can a second Ant be added to a place that already contains an Ant?",
          [
            "When exactly one of the Ant instances is a container and the container ant does not already contain another ant",
            "When exactly one of the Ant instances is a container",
            "When both Ant instances are containers",
            "There can never be two Ant instances in the same place",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          34,
          37,
          "If two Ants occupy the same Place, what is stored in that place's ant instance attribute?",
          [
            "The Container Ant",
            "The Ant being contained",
            "A list containing both Ants",
            "Whichever Ant was placed there first",
          ],
          0,
          [24, 24],
        ],
      },
      {
        kind: "question",
        rows: [
          50,
          50,
          "Which Ant does a ContainerAnt guard?",
          [
            "The Ant instance that is in the same place as itself",
            "The Ant instance in the place closest to its own place",
            "A random Ant instance in the gamestate",
            "All the Ant instances in the gamestate",
          ],
          0,
          [40, 40],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/08c.py",
    groups: [
      {
        kind: "question",
        rows: [
          18,
          18,
          "Where does a BodyguardAnt directly inherit all of its instance attributes from?",
          [
            "ContainerAnt class",
            "Insect class",
            "the BodyguardAnt does not inherit from any other class",
            "Ant class",
          ],
          0,
          [8, 8],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/09.py",
    groups: [
      {
        kind: "question",
        rows: [
          18,
          21,
          "Besides costing more to place, what is the only difference between a TankAnt and a BodyguardAnt?",
          [
            "A TankAnt does damage to all Bees in its place each turn",
            "A TankAnt has greater health than a BodyguardAnt",
            "A TankAnt can contain multiple ants",
            "A TankAnt increases the damage of the ant it contains",
          ],
          0,
          [8, 8],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/10.py",
    groups: [
      {
        kind: "question",
        rows: [
          21,
          21,
          "What happens when an insect is added to a Water Place?",
          [
            "If the insect is not waterproof, its health is reduced to 0. Otherwise, nothing happens.",
            "The insect's health is reduced to 0.",
            "Nothing happens.",
            "The insect goes for a swim.",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          34,
          34,
          'What type of attribute should "is_waterproof" be?',
          [
            "class, all ants of a subclass should either be waterproof or not",
            "class, all ants should be waterproof",
            "instance, the is_waterproof attribute depends on the amount of health a given ant has left",
            "instance, the is_waterproof attribute depends on the given place of an ant",
          ],
          0,
          [24, 24],
        ],
      },
      {
        kind: "question",
        rows: [
          47,
          50,
          "What method deals damage to an Insect and removes it from its place if its health reaches 0?",
          [
            "reduce_health, in the Insect class",
            "remove_insect, in the Place class",
            "sting, in the Bee class",
            "remove_ant, in the GameState class",
          ],
          0,
          [37, 37],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/11.py",
    groups: [
      {
        kind: "question",
        rows: [
          23,
          23,
          "How is a ScubaThrower different from a regular ThrowerAnt?",
          [
            "It is waterproof, so its health won't be reduced to 0 when it is placed in a Water Place",
            "It is not waterproof, so its health will be reduced to 0 when it is placed in a Water Place",
            "It throws water pellets instead of leaves",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          36,
          39,
          "Which inherited attributes and/or methods should ScubaThrower override?",
          [
            "name, is_waterproof, food_cost",
            "food_cost, action, damage",
            "is_waterproof, action",
            "name, nearest_bee, is_waterproof",
          ],
          0,
          [26, 26],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/12.py",
    groups: [
      {
        kind: "question",
        rows: [
          30,
          30,
          "What does a QueenAnt do each turn?",
          [
            "Attacks the nearest bee and doubles the damage of all the ants behind her (that haven't already been doubled)",
            "Doubles the damage of all the ants behind her (that haven't already been doubled)",
            "Doubles the damage of all the ants in front of her (that haven't already been doubled)",
            "Doubles the damage of all the ants in the colony (that haven't already been doubled)",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          43,
          43,
          "Under what circumstances do Ants lose the game?",
          [
            "If a Bee reaches the end of a tunnel or a QueenAnt dies",
            "If there are no ants left in the colony",
            "If a second QueenAnt is placed in the colony",
            "If a Bee attacks a QueenAnt",
          ],
          0,
          [33, 33],
        ],
      },
    ],
  },
  {
    file: "project/ants/tests/optional1.py",
    groups: [
      {
        kind: "question",
        rows: [
          21,
          21,
          "Which Ant types have a blocks_path attribute?",
          [
            "All Ant types have a blocks_path attribute that is inherited from the Ant superclass",
            "Only the NinjaAnt has a blocks_path attribute",
            "None of the Ant subclasses have a blocks_path attribute",
            "All Ant types except for NinjaAnt have a blocks_path attribute",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          34,
          34,
          "What is the value of blocks_path for each Ant subclass?",
          [
            "blocks_path is True for every Ant subclass except NinjaAnt",
            "blocks_path is False for every Ant subclass except NinjaAnt",
            "blocks_path is True for all Ants",
            "blocks_path is False for all Ants",
          ],
          0,
          [24, 24],
        ],
      },
      {
        kind: "question",
        rows: [
          50,
          50,
          "When is the path of a Bee blocked?",
          [
            "When there is an Ant in the Bee's place",
            "When there is an Ant whose blocks_path attribute is True in the Bee's place",
            "When there is not an NinjaAnt in the Bee's place",
            "When there are no Ants in the Bee's place",
          ],
          1,
          [37, 37],
        ],
      },
      {
        kind: "question",
        rows: [
          63,
          63,
          "What does a NinjaAnt do to each Bee that flies in its place?",
          [
            "Reduces the Bee's health by the NinjaAnt's damage attribute",
            "Reduces the Bee's health to 0",
            "Nothing, the NinjaAnt doesn't damage Bees",
            "Blocks the Bee's path",
          ],
          0,
          [53, 53],
        ],
      },
    ],
  },
  {
    file: "project/cats/tests/EC.py",
    groups: [
      {
        kind: "question",
        rows: [
          17,
          17,
          "What is a decorator in Python?",
          [
            "A type of design pattern",
            "A function that takes another function as an input and returns a new function that extends or modifies the behavior of the original function",
            "A method for declaring class properties",
            "A way to loop through an iterable",
          ],
          1,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          29,
          29,
          "Why do we use decorators in Python?",
          [
            "To add functionality to existing code",
            "To loop through arrays",
            "To declare variables",
            "To check for syntax errors in code",
          ],
          0,
          [20, 20],
        ],
      },
      {
        kind: "question",
        rows: [
          41,
          41,
          "How is a decorator applied to a function?",
          [
            'Using the "#" symbol before the function',
            "By passing the decorator as a parameter to the function",
            'Using the "@decorator_name" syntax above the function definition',
            "By importing the decorator from a library",
          ],
          2,
          [32, 32],
        ],
      },
      {
        kind: "provided",
        rows: [
          [
            51,
            56,
            'def my_decorator(func):\n  def wrapper():\n      print("Say Hello")\n      func()\n      print("Say Goodbye")\n  return wrapper',
          ],
          [58, 60, '@my_decorator\ndef say_hello():\n    print("Hello World")'],
          [62, 62, "say_hello()", "Say Hello\nHello World\nSay Goodbye"],
        ],
      },
      {
        kind: "provided",
        rows: [
          [
            72,
            75,
            "def magic_decorator(func):\n  def wrapper(x):\n    return func(x * 2)\n  return wrapper",
          ],
          [77, 79, "@magic_decorator\ndef myfunc(x):\n  return x * 3"],
          [81, 81, "print(myfunc(4))", "24"],
        ],
      },
    ],
  },
  {
    file: "project/hog-247bb4344c51ce4e87ef4a43738f291d/hog/tests/00.py",
    groups: [
      {
        kind: "provided",
        rows: [
          [9, 9, "test_dice = make_test_dice(4, 1, 2)"],
          [10, 10, "test_dice()", "4"],
          [12, 12, "test_dice() # Second call", "1"],
          [14, 14, "test_dice() # Third call", "2"],
          [16, 16, "test_dice() # Fourth call", "4"],
        ],
      },
      {
        kind: "question",
        rows: [
          46,
          46,
          'Which of the following is the correct way to "roll" a fair, six-sided die?',
          [
            "make_test_dice(6)",
            "make_fair_dice(6)",
            "six_sided",
            "six_sided()",
            "six_sided(1)",
            "six_sided(6)",
          ],
          3,
          [34, 34],
        ],
      },
    ],
  },
  {
    file: "project/hog-247bb4344c51ce4e87ef4a43738f291d/hog/tests/05.py",
    groups: [
      {
        kind: "question",
        rows: [
          18,
          22,
          "The variables score0 and score1 are the scores for Player 0 and Player 1, respectively. Under what conditions should the game continue?",
          [
            "While score0 and score1 are both less than goal",
            "While at least one of score0 or score1 is less than goal",
            "While score0 is less than goal",
            "While score1 is less than goal",
          ],
          0,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          34,
          34,
          "What is a strategy in the context of this game?",
          [
            "The number of dice a player will roll",
            "A function that returns the number of dice a player will roll",
            "A player's desired turn outcome",
          ],
          1,
          [25, 25],
        ],
      },
      {
        kind: "question",
        rows: [
          47,
          52,
          "If strategy1 is Player 1's strategy function, score0 is Player 0's current score, and score1 is Player 1's current score, then which of the following demonstrates correct usage of strategy1?",
          [
            "strategy1(score1, score0)",
            "strategy1(score0, score1)",
            "strategy1(score1)",
            "strategy1(score0)",
          ],
          0,
          [37, 37],
        ],
      },
      {
        kind: "question",
        rows: [
          65,
          69,
          "Player 0 has a score of 55, Player 1 has a score of 22, and Player 0's strategy is given by lambda x, y: ((y % 10) * (x % 10)) % 10. How many dice will Player 0 roll on their turn?",
          ["0", "1", "5", "10"],
          0,
          [55, 55],
        ],
      },
    ],
  },
  {
    file: "project/hog-247bb4344c51ce4e87ef4a43738f291d/hog/tests/08.py",
    groups: [
      {
        kind: "question",
        rows: [
          18,
          18,
          "What is one reason that make_averaged is a higher order function?",
          [
            "It contains a nested function",
            "It calls a function that is not itself",
            "It takes in a function as an argument",
            "It uses the *args keyword",
          ],
          2,
          [8, 8],
        ],
      },
      {
        kind: "question",
        rows: [
          30,
          30,
          "How many arguments does the function passed into make_averaged take?",
          ["None", "Two", "An arbitrary amount, which is why we need to use *args to call it"],
          2,
          [21, 21],
        ],
      },
    ],
  },
  {
    file: "project/hog-247bb4344c51ce4e87ef4a43738f291d/hog/tests/09.py",
    groups: [
      {
        kind: "question",
        rows: [
          17,
          20,
          "If multiple num_rolls are tied for the highest scoring average, which should you return?",
          ["The lowest num_rolls", "The highest num_rolls", "A random num_rolls"],
          0,
          [8, 8],
        ],
      },
    ],
  },
];
