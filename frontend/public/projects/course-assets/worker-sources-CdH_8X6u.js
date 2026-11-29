const e=`"""CS 61A presents Ants Vs. SomeBees."""

import random
from ucb import main, interact, trace
from collections import OrderedDict

################
# Core Classes #
################


class Place:
    """A Place holds insects and has an exit to another Place."""
    is_hive = False

    def __init__(self, name, exit=None):
        """Create a Place with the given NAME and EXIT.

        name -- A string; the name of this Place.
        exit -- The Place reached by exiting this Place (may be None).
        """
        self.name = name
        self.exit = exit
        self.bees = []        # A list of Bees
        self.ant = None       # An Ant
        self.entrance = None  # A Place
        # Phase 1: Add an entrance to the exit
        # BEGIN Problem 2
        "*** YOUR CODE HERE ***"
        if self.exit !=None:
            exit.entrance = self
        # END Problem 2

    def add_insect(self, insect):
        """Asks the insect to add itself to this place. This method exists so
        that it can be overridden in subclasses.
        """
        insect.add_to(self)

    def remove_insect(self, insect):
        """Asks the insect to remove itself from this place. This method exists so
        that it can be overridden in subclasses.
        """
        insect.remove_from(self)

    def __str__(self):
        return self.name


class Insect:
    """An Insect, the base class of Ant and Bee, has health and a Place."""

    next_id = 0  # Every insect gets a unique id number
    damage = 0
    # ADD CLASS ATTRIBUTES HERE
    is_waterproof = False

    def __init__(self, health, place=None):
        """Create an Insect with a health amount and a starting PLACE."""
        self.health = health
        self.place = place

        # assign a unique ID to every insect
        self.id = Insect.next_id
        Insect.next_id += 1

    def reduce_health(self, amount):
        """Reduce health by AMOUNT, and remove the insect from its place if it
        has no health remaining.

        >>> test_insect = Insect(5)
        >>> test_insect.reduce_health(2)
        >>> test_insect.health
        3
        """
        self.health -= amount
        if self.health <= 0:
            self.zero_health_callback()
            self.place.remove_insect(self)

    def action(self, gamestate):
        """The action performed each turn."""

    def zero_health_callback(self):
        """Called when health reaches 0 or below."""

    def add_to(self, place):
        self.place = place

    def remove_from(self, place):
        self.place = None

    def __repr__(self):
        cname = type(self).__name__
        return '{0}({1}, {2})'.format(cname, self.health, self.place)


class Ant(Insect):
    """An Ant occupies a place and does work for the colony."""

    implemented = False  # Only implemented Ant classes should be instantiated
    food_cost = 0
    is_container = False
    # ADD CLASS ATTRIBUTES HERE
    blocks_path = True
    def __init__(self, health=1):
        super().__init__(health)
        self.is_doubled = False

    def can_contain(self, other):
        return False

    def store_ant(self, other):
        assert False, "{0} cannot contain an ant".format(self)

    def remove_ant(self, other):
        assert False, "{0} cannot contain an ant".format(self)

    def add_to(self, place):
        if place.ant is None:
            place.ant = self
        else:
            # BEGIN Problem 8
            if place.ant.can_contain(self):
                place.ant.store_ant(self)
            elif self.can_contain(place.ant):
                self.store_ant(place.ant)
                place.ant = self
            else:
                assert place.ant is None, 'Too many ants in {0}'.format(place)


            # END Problem 8b
        Insect.add_to(self, place)

    def remove_from(self, place):
        if place.ant is self:
            place.ant = None
        elif place.ant is None:
            assert False, '{0} is not in {1}'.format(self, place)
        else:
            place.ant.remove_ant(self)
        Insect.remove_from(self, place)

    def double(self):
        """Double this ants's damage, if it has not already been doubled."""
        # BEGIN Problem 12
        "*** YOUR CODE HERE ***"
        if self.is_doubled is False:
            self.is_doubled = True
            self.damage =self.damage*2
        # END Problem 12


class HarvesterAnt(Ant):
    """HarvesterAnt produces 1 additional food per turn for the colony."""

    name = 'Harvester'
    implemented = True
    # OVERRIDE CLASS ATTRIBUTES HERE
    food_cost = 2
    def action(self, gamestate):
        """Produce 1 additional food for the colony.

        gamestate -- The GameState, used to access game state information.
        """
        # BEGIN Problem 1
        "*** YOUR CODE HERE ***"
        gamestate.food +=1
        # END Problem 1


class ThrowerAnt(Ant):
    """ThrowerAnt throws a leaf each turn at the nearest Bee in its range."""

    name = 'Thrower'
    implemented = True
    damage = 1
    # ADD/OVERRIDE CLASS ATTRIBUTES HERE
    food_cost = 3
    lower_bound = -1
    upper_bound = float('inf')
    def nearest_bee(self):
        """Return the nearest Bee in a Place (that is not the hive) connected to
        the ThrowerAnt's Place by following entrances.

        This method returns None if there is no such Bee (or none in range).
        """
        # BEGIN Problem 3 and 4
        pos = self.place
        count = 0 
        while pos.entrance is not None:
            if not pos.is_hive:
                if len(pos.bees) >0 and count>=self.lower_bound and count<=self.upper_bound:
                    return random_bee(pos.bees)
            pos = pos.entrance
            count+=1
        return None
        # END Problem 3 and 4

    def throw_at(self, target):
        """Throw a leaf at the target Bee, reducing its health."""
        if target is not None:
            target.reduce_health(self.damage)

    def action(self, gamestate):
        """Throw a leaf at the nearest Bee in range."""
        self.throw_at(self.nearest_bee())


def random_bee(bees):
    """Return a random bee from a list of bees, or return None if bees is empty."""
    assert isinstance(bees, list), \\
        "random_bee's argument should be a list but was a %s" % type(bees).__name__
    if bees:
        return random.choice(bees)

##############
# Extensions #
##############


class ShortThrower(ThrowerAnt):
    """A ThrowerAnt that only throws leaves at Bees at most 3 places away."""

    name = 'Short'
    food_cost = 2
    # OVERRIDE CLASS ATTRIBUTES HERE
    # BEGIN Problem 4
    implemented = True   # Change to True to view in the GUI
    lower_bound = 0
    upper_bound = 3
    # END Problem 4


class LongThrower(ThrowerAnt):
    """A ThrowerAnt that only throws leaves at Bees at least 5 places away."""

    name = 'Long'
    food_cost = 2
    # OVERRIDE CLASS ATTRIBUTES HERE
    # BEGIN Problem 4
    implemented = True   # Change to True to view in the GUI
    lower_bound = 5
    # END Problem 4


class FireAnt(Ant):
    """FireAnt cooks any Bee in its Place when it expires."""

    name = 'Fire'
    damage = 3
    food_cost = 5
    # OVERRIDE CLASS ATTRIBUTES HERE
    # BEGIN Problem 5
    implemented = True   # Change to True to view in the GUI
    # END Problem 5

    def __init__(self, health=3):
        """Create an Ant with a HEALTH quantity."""
        super().__init__(health)

    def reduce_health(self, amount):
        """Reduce health by AMOUNT, and remove the FireAnt from its place if it
        has no health remaining.

        Make sure to reduce the health of each bee in the current place, and apply
        the additional damage if the fire ant dies.
        """
        # BEGIN Problem 5
        "*** YOUR CODE HERE ***"
        for bee in self.place.bees[:]:
            bee.reduce_health(amount)
        
        if self.health<=amount:
            for bee in self.place.bees[:]:
                bee.reduce_health(self.damage)
            super().reduce_health(amount)
        else:
            super().reduce_health(amount)

        # END Problem 5

# BEGIN Problem 6
# The WallAnt class
class WallAnt(Ant):
    food_cost = 4
    name = 'Wall'
    implemented = True
    def __init__(self, health=4):
        super().__init__(health)
    
# END Problem 6

# BEGIN Problem 7
# The HungryAnt Class
class HungryAnt(Ant):
    name = 'Hungry'
    implemented = True
    food_cost = 4
    chewing_turns = 3
    def __init__(self, health=1,turns_to_chew = 0):
        super().__init__(health)
        self.turns_to_chew = turns_to_chew
    
    def action(self, gamestate):
        if self.turns_to_chew!=0:
            self.turns_to_chew-=1
        else:
            pos = self.place
            if len(pos.bees) > 0:
                self.turns_to_chew = self.chewing_turns
                bee = random_bee(pos.bees)
                bee.reduce_health(bee.health)
    
# END Problem 7


class ContainerAnt(Ant):
    """
    ContainerAnt can share a space with other ants by containing them.
    """
    is_container = True

    def __init__(self, health):
        super().__init__(health)
        self.ant_contained = None

    def can_contain(self, other):
        # BEGIN Problem 8a
        "*** YOUR CODE HERE ***"
        if self.ant_contained is None and other.is_container ==False:
            return True
        else:
            return False

        # END Problem 8a

    def store_ant(self, ant):
        # BEGIN Problem 8a
        "*** YOUR CODE HERE ***"
        self.ant_contained = ant
        # END Problem 8a

    def remove_ant(self, ant):
        if self.ant_contained is not ant:
            assert False, "{} does not contain {}".format(self, ant)
        self.ant_contained = None

    def remove_from(self, place):
        # Special handling for container ants
        if place.ant is self:
            # Container was removed. Contained ant should remain in the game
            place.ant = place.ant.ant_contained
            Insect.remove_from(self, place)
        else:
            # default to normal behavior
            Ant.remove_from(self, place)

    def action(self, gamestate):
        # BEGIN Problem 8a
        "*** YOUR CODE HERE ***"
        if self.ant_contained is not None:
            return self.ant_contained.action(gamestate)
        # END Problem 8a


class BodyguardAnt(ContainerAnt):
    """BodyguardAnt provides protection to other Ants."""

    name = 'Bodyguard'
    food_cost = 4
    # OVERRIDE CLASS ATTRIBUTES HERE
    # BEGIN Problem 8c
    implemented = True   # Change to True to view in the GUI
    def __init__(self, health = 2):
        super().__init__(health)
    # END Problem 8c

# BEGIN Problem 9
# The TankAnt class
class TankAnt(ContainerAnt):
    name = 'Tank'
    implemented = True
    food_cost = 6
    damage = 1
    def __init__(self, health=2):
        super().__init__(health)
    
    def action(self, gamestate):
        pos = self.place
        for bee in pos.bees[:]:
            bee.reduce_health(self.damage)
        if self.ant_contained is not None:
            return self.ant_contained.action(gamestate)
# END Problem 9


class Water(Place):
    """Water is a place that can only hold waterproof insects."""

    def add_insect(self, insect):
        """Add an Insect to this place. If the insect is not waterproof, reduce
        its health to 0."""
        # BEGIN Problem 10
        "*** YOUR CODE HERE ***"
        super().add_insect(insect)
        if insect.is_waterproof is False:
            insect.reduce_health(insect.health)
        # END Problem 10

# BEGIN Problem 11
# The ScubaThrower class
class ScubaThrower(ThrowerAnt):
    name = 'Scuba'
    implemented = True
    food_cost = 6
    is_waterproof = True
    def __init__(self, health=1):
        super().__init__(health)
# END Problem 11


class QueenAnt(ThrowerAnt):
    """QueenAnt boosts the damage of all ants behind her."""

    name = 'Queen'
    food_cost = 7
    # OVERRIDE CLASS ATTRIBUTES HERE
    # BEGIN Problem 12
    implemented = True   # Change to True to view in the GUI

    # END Problem 12
    def __init__(self, health=1):
        super().__init__(health)

    def action(self, gamestate):
        """A queen ant throws a leaf, but also doubles the damage of ants
        in her tunnel.
        """
        # BEGIN Problem 12
        "*** YOUR CODE HERE ***"
        super().action(gamestate)
        pos = self.place.exit
        while pos:
            if pos.ant is not None:
                if not pos.ant.is_doubled:
                    pos.ant.double()
                if pos.ant.is_container and pos.ant.ant_contained is not None:
                    # the pos.ant.ant_contained may change
                    if not pos.ant.ant_contained.is_doubled:
                        pos.ant.ant_contained.double()
            
            pos = pos.exit
        # END Problem 12

    def reduce_health(self, amount):
        """Reduce health by AMOUNT, and if the QueenAnt has no health
        remaining, signal the end of the game.
        """
        # BEGIN Problem 12
        "*** YOUR CODE HERE ***"
        super().reduce_health(amount)
        if self.health<=0:
            ants_lose()
        # END Problem 12




############
# Optional #
############

class NinjaAnt(Ant):
    """NinjaAnt does not block the path and damages all bees in its place.
    This class is optional.
    """

    name = 'Ninja'
    damage = 1
    food_cost = 5
    # OVERRIDE CLASS ATTRIBUTES HERE
    blocks_path = False
    # BEGIN Problem Optional 1
    implemented = True   # Change to True to view in the GUI
    # END Problem Optional 1

    def action(self, gamestate):
        # BEGIN Problem Optional 1
        "*** YOUR CODE HERE ***"
        pos = self.place
        for bee in pos.bees[:]:
            bee.reduce_health(self.damage)
        # END Problem Optional 1

############
# Statuses #
############


class LaserAnt(ThrowerAnt):
    # This class is optional. Only one test is provided for this class.

    name = 'Laser'
    food_cost = 10
    # OVERRIDE CLASS ATTRIBUTES HERE
    damage = 2
    # BEGIN Problem Optional 2
    implemented = True   # Change to True to view in the GUI
    # END Problem Optional 2

    def __init__(self, health=1):
        super().__init__(health)
        self.insects_shot = 0
        #self.damage = LaserAnt.damage

    def insects_in_front(self):
            # BEGIN Problem Optional 2
            pos = self.place
            distance = {}
            dis = 0
            while pos:
                if not pos.is_hive:
                    for bee in pos.bees:
                        distance[bee] = dis
                    if pos.ant is not None and pos.ant is not self:# 如果有container这个slef.place.ant应该会是container
                        distance[pos.ant] = dis
                        if pos.ant.is_container and pos.ant.ant_contained is not None:
                        # 在problem8里面提到Important: If there are two ants in a specific Place, 
                        # the ant attribute of the Place instance should refer to the container ant, 
                        # and the container ant should contain the non-container ant.
                            if dis != 0:#如果在本格就不需要对ant_contained进行攻击
                                distance[pos.ant.ant_contained]  = dis
                dis += 1
                pos = pos.entrance
            return distance
            # END Problem Optional 2

    def calculate_damage(self, distance):
        # BEGIN Problem Optional 2
        return self.damage - distance*0.25 - 0.0625*self.insects_shot
        # END Problem Optional 2

    def action(self, gamestate):
        insects_and_distances = self.insects_in_front()
        for insect, distance in insects_and_distances.items():
            damage = self.calculate_damage(distance)
            insect.reduce_health(damage)
            if damage:
                self.insects_shot += 1


########
# Bees #
########

class Bee(Insect):
    """A Bee moves from place to place, following exits and stinging ants."""

    name = 'Bee'
    damage = 1
    is_waterproof = True

    def sting(self, ant):
        """Attack an ANT, reducing its health by 1."""
        ant.reduce_health(self.damage)

    def move_to(self, place):
        """Move from the Bee's current Place to a new PLACE."""
        self.place.remove_insect(self)
        place.add_insect(self)

    def blocked(self):
        """Return True if this Bee cannot advance to the next Place."""
        # Special handling for NinjaAnt
        # BEGIN Problem Optional 1
        return self.place.ant is not None and self.place.ant.blocks_path
        # END Problem Optional 1

    def action(self, gamestate):
        """A Bee's action stings the Ant that blocks its exit if it is blocked,
        or moves to the exit of its current place otherwise.

        gamestate -- The GameState, used to access game state information.
        """
        destination = self.place.exit

        if self.blocked():
            self.sting(self.place.ant)
        elif self.health > 0 and destination is not None:
            self.move_to(destination)

    def add_to(self, place):
        place.bees.append(self)
        super().add_to( place)

    def remove_from(self, place):
        place.bees.remove(self)
        super().remove_from(place)


class Wasp(Bee):
    """Class of Bee that has higher damage."""
    name = 'Wasp'
    damage = 2


class Boss(Wasp):
    """The leader of the bees. Damage to the boss by any attack is capped.
    """
    name = 'Boss'
    damage_cap = 8

    def reduce_health(self, amount):
        super().reduce_health(min(amount, self.damage_cap))


class Hive(Place):
    """The Place from which the Bees launch their assault.

    assault_plan -- An AssaultPlan; when & where bees enter the colony.
    """
    is_hive = True

    def __init__(self, assault_plan):
        self.name = 'Hive'
        self.assault_plan = assault_plan
        self.bees = []
        for bee in assault_plan.all_bees():
            self.add_insect(bee)
        # The following attributes are always None for a Hive
        self.entrance = None
        self.ant = None
        self.exit = None

    def strategy(self, gamestate):
        exits = [p for p in gamestate.places.values() if p.entrance is self]
        for bee in self.assault_plan.get(gamestate.time, []):
            bee.move_to(random.choice(exits))
            gamestate.active_bees.append(bee)

###################
# Game Components #
###################

class GameState:
    """An ant collective that manages global game state and simulates time.

    Attributes:
    time -- elapsed time
    food -- the colony's available food total
    places -- A list of all places in the colony (including a Hive)
    bee_entrances -- A list of places that bees can enter
    """

    def __init__(self, beehive, ant_types, create_places, dimensions, food=2):
        """Create an GameState for simulating a game.

        Arguments:
        beehive -- a Hive full of bees
        ant_types -- a list of ant classes
        create_places -- a function that creates the set of places
        dimensions -- a pair containing the dimensions of the game layout
        """
        self.time = 0
        self.food = food
        self.beehive = beehive
        self.ant_types = OrderedDict((a.name, a) for a in ant_types)
        self.dimensions = dimensions
        self.active_bees = []
        self.configure(beehive, create_places)

    def configure(self, beehive, create_places):
        """Configure the places in the colony."""
        self.base = AntHomeBase('Ant Home Base')
        self.places = OrderedDict()
        self.bee_entrances = []

        def register_place(place, is_bee_entrance):
            self.places[place.name] = place
            if is_bee_entrance:
                place.entrance = beehive
                self.bee_entrances.append(place)
        register_place(self.beehive, False)
        create_places(self.base, register_place,
                      self.dimensions[0], self.dimensions[1])

    def ants_take_actions(self): # Ask ants to take actions
        for ant in self.ants:
            if ant.health > 0:
                ant.action(self)

    def bees_take_actions(self, num_bees): # Ask bees to take actions
        for bee in self.active_bees[:]:
            if bee.health > 0:
                bee.action(self)
            if bee.health <= 0:
                num_bees -= 1
                self.active_bees.remove(bee)
        if num_bees == 0: # Check if player won
            raise AntsWinException()
        return num_bees

    def simulate(self):
        """Simulate an attack on the ant colony. This is called by the GUI to play the game."""
        num_bees = len(self.bees)
        try:
            while True:
                self.beehive.strategy(self) # Bees invade from hive
                yield None # After yielding, players have time to place ants
                self.ants_take_actions()
                self.time += 1
                yield None # After yielding, wait for throw leaf animation to play, then ask bees to take action
                num_bees = self.bees_take_actions(num_bees)
        except AntsWinException:
            print('All bees are vanquished. You win!')
            yield True
        except AntsLoseException:
            print('The bees reached homebase or the queen ant queen has perished. Please try again :(')
            yield False

    def deploy_ant(self, place_name, ant_type_name):
        """Place an ant if enough food is available.

        This method is called by the current strategy to deploy ants.
        """
        ant_type = self.ant_types[ant_type_name]
        if ant_type.food_cost > self.food:
            print('Not enough food remains to place ' + ant_type.__name__)
        else:
            ant = ant_type()
            self.places[place_name].add_insect(ant)
            self.food -= ant.food_cost
            return ant

    def remove_ant(self, place_name):
        """Remove an Ant from the game."""
        place = self.places[place_name]
        if place.ant is not None:
            place.remove_insect(place.ant)

    @property
    def ants(self):
        return [p.ant for p in self.places.values() if p.ant is not None]

    @property
    def bees(self):
        return [b for p in self.places.values() for b in p.bees]

    @property
    def insects(self):
        return self.ants + self.bees

    def __str__(self):
        status = ' (Food: {0}, Time: {1})'.format(self.food, self.time)
        return str([str(i) for i in self.ants + self.bees]) + status


class AntHomeBase(Place):
    """AntHomeBase at the end of the tunnel, where the queen normally resides."""

    def add_insect(self, insect):
        """Add an Insect to this Place.

        Can't actually add Ants to a AntHomeBase. However, if a Bee attempts to
        enter the AntHomeBase, a AntsLoseException is raised, signaling the end
        of a game.
        """
        assert isinstance(insect, Bee), 'Cannot add {0} to AntHomeBase'
        raise AntsLoseException()


def ants_win():
    """Signal that Ants win."""
    raise AntsWinException()


def ants_lose():
    """Signal that Ants lose."""
    raise AntsLoseException()


def ant_types():
    """Return a list of all implemented Ant classes."""
    all_ant_types = []
    new_types = [Ant]
    while new_types:
        new_types = [t for c in new_types for t in c.__subclasses__()]
        all_ant_types.extend(new_types)
    return [t for t in all_ant_types if t.implemented]


def bee_types():
    """Return a list of all implemented Bee classes."""
    all_bee_types = []
    new_types = [Bee]
    while new_types:
        new_types = [t for c in new_types for t in c.__subclasses__()]
        all_bee_types.extend(new_types)
    return all_bee_types


class GameOverException(Exception):
    """Base game over Exception."""
    pass


class AntsWinException(GameOverException):
    """Exception to signal that the ants win."""
    pass


class AntsLoseException(GameOverException):
    """Exception to signal that the ants lose."""
    pass


###########
# Layouts #
###########


def wet_layout(queen, register_place, tunnels=3, length=9, moat_frequency=3):
    """Register a mix of wet and and dry places."""
    for tunnel in range(tunnels):
        exit = queen
        for step in range(length):
            if moat_frequency != 0 and (step + 1) % moat_frequency == 0:
                exit = Water('water_{0}_{1}'.format(tunnel, step), exit)
            else:
                exit = Place('tunnel_{0}_{1}'.format(tunnel, step), exit)
            register_place(exit, step == length - 1)


def dry_layout(queen, register_place, tunnels=3, length=9):
    """Register dry tunnels."""
    wet_layout(queen, register_place, tunnels, length, 0)


#################
# Assault Plans #
#################

class AssaultPlan(dict):
    """The Bees' plan of attack for the colony.  Attacks come in timed waves.

    An AssaultPlan is a dictionary from times (int) to waves (list of Bees).

    >>> AssaultPlan().add_wave(4, 2)
    {4: [Bee(3, None), Bee(3, None)]}
    """

    def add_wave(self, bee_type, bee_health, time, count):
        """Add a wave at time with count Bees that have the specified health."""
        bees = [bee_type(bee_health) for _ in range(count)]
        self.setdefault(time, []).extend(bees)
        return self

    def all_bees(self):
        """Place all Bees in the beehive and return the list of Bees."""
        return [bee for wave in self.values() for bee in wave]
`,n=`import ants
import argparse
from ants import AssaultPlan


def make_test_assault_plan(ants_impl=None):
    ants_impl = ants_impl or ants
    return AssaultPlan().add_wave(ants_impl.Bee, 3, 2, 1).add_wave(ants_impl.Bee, 3, 3, 1)


def make_easy_assault_plan(ants_impl=None):
    ants_impl = ants_impl or ants_impl
    plan = AssaultPlan()
    for time in range(3, 16, 2):
        plan.add_wave(ants_impl.Bee, 3, time, 1) # Adding 1 bee of health 3 at timestamp TIME
    plan.add_wave(ants_impl.Wasp, 3, 4, 1) # Assing 1 wasp of health 3 at timestamp 4
    plan.add_wave(ants_impl.Wasp, 3, 8, 1)
    plan.add_wave(ants_impl.Wasp, 3, 12, 1)
    plan.add_wave(ants_impl.Boss, 15, 16, 1)
    return plan


def make_normal_assault_plan(ants_impl=None):
    ants_impl = ants_impl or ants
    plan = AssaultPlan()

    for time in range(3, 16, 2): # Adding 2 bees (1 bee for time = 3, 5) of health 3 at timestamp 3, 5, 7, 9, 11, 13, 15
        if time == 3 or time == 5:
            # Change number of bees to 1
            plan.add_wave(ants_impl.Bee, 3, time, 1)
        else:
            plan.add_wave(ants_impl.Bee, 3, time, 2)

    for time in range(6, 13, 3): # Adding 1 Wasp of health 2 at time 6, 9, 12
        plan.add_wave(ants_impl.Wasp, 2, time, 1)

    for time in range(7, 11, 3): # Adding 1 Ninja of health 1 at time 7, 10
        plan.add_wave(ants_impl.Wasp, 1, time, 1)

    for time in range(12, 15, 2): # Adding 1 Wasp (health 3) and 1 Ninja (health 2) at time 12, 14
        plan.add_wave(ants_impl.Wasp, 3, time, 1)
        plan.add_wave(ants_impl.Wasp, 2, time, 1)

    for time in range(13, 19, 2): # Adding 2 Wasp (health 3) + 2 Ninja (health 3) at time 13, 15, 17
        plan.add_wave(ants_impl.Wasp, 3, time, 2)
        plan.add_wave(ants_impl.Wasp, 3, time, 2)

    for time in range(16, 23, 2): # Adding 2 bees of health 5 at timestamp 16, 18, 20, 22
        plan.add_wave(ants_impl.Bee, 5, time, 2)

    for time in range(24, 31, 2): # Adding 2 bees of health 6 at timestamp 24, 26, 28, 30
        plan.add_wave(ants_impl.Bee, 6, time, 2)

    for time in range(20, 30, 3): # Adding 2 Ninja of health 3 at time 20, 23, 26, 29
        plan.add_wave(ants_impl.Wasp, 3, time, 2)

    for time in range(21, 26, 2): # Adding 1 Wasp of health 5 at time 21, 23, 25
        plan.add_wave(ants_impl.Wasp, 5, time, 1)

    for time in range(28, 31): # Adding 2 Wasp of health 6 at time 28, 29, 30
        plan.add_wave(ants_impl.Wasp, 6, time, 2)

    plan.add_wave(ants_impl.Boss, 50, 30, 1)

    return plan


def make_hard_assault_plan(ants_impl=None):
    ants_impl = ants_impl or ants
    plan = AssaultPlan()

    for time in range(3, 9, 2): # Adding 2 bees (1 bee for time = 3) of health 3 at timestamp 3, 5, 7
        if time == 3:
            # Change number of bees to 1
            plan.add_wave(ants_impl.Bee, 3, time, 1)
        else:
            plan.add_wave(ants_impl.Bee, 3, time, 2)

    for time in range(9, 16, 2): # Adding 3 bees of health 3 at timestamp 9, 11, 13, 15
        plan.add_wave(ants_impl.Bee, 3, time, 3)

    for time in range(5, 9, 3): # Adding 1 Wasp of health 2 at time 5, 8
        plan.add_wave(ants_impl.Wasp, 2, time, 1)

    for time in range(7, 12, 2): # Adding 3 Ninja of health 1 at time 7, 9
        plan.add_wave(ants_impl.Wasp, 1, time, 3)

    for time in range(10, 15, 2): # Adding 2 Wasp (health 3) and 1 Ninja (health 3) at time 10, 12, 14
        plan.add_wave(ants_impl.Wasp, 3, time, 2)
        plan.add_wave(ants_impl.Wasp, 3, time, 1)

    for time in range(13, 19, 2): # Adding 3 Wasp (health 3) + 3 Ninja (health 3) at time 13, 15, 17
        plan.add_wave(ants_impl.Wasp, 3, time, 3)
        plan.add_wave(ants_impl.Wasp, 3, time, 3)

    for time in range(16, 23, 2): # Adding 3 bees of health 5 at timestamp 16, 18, 20, 22
        plan.add_wave(ants_impl.Bee, 5, time, 3)

    for time in range(24, 31, 2): # Adding 3 bees of health 6 at timestamp 24, 26, 28, 30
        plan.add_wave(ants_impl.Bee, 6, time, 3)

    for time in range(20, 30, 2): # Adding 2 Ninja of health 3 at time 20, 22, 24, 26, 28
        plan.add_wave(ants_impl.Wasp, 3, time, 2)

    for time in range(21, 26, 2): # Adding 2 Wasp of health 6 at time 21, 23, 25
        plan.add_wave(ants_impl.Wasp, 6, time, 2)

    for time in range(28, 31): # Adding 4 Wasp of health 8 at time 28, 29, 30
        plan.add_wave(ants_impl.Wasp, 8, time, 4)

    plan.add_wave(ants_impl.Boss, 65, 30, 1)

    return plan


def make_extra_hard_assault_plan(ants_impl=None):
    ants_impl = ants_impl or ants
    plan = AssaultPlan()

    for time in range(3, 9, 2): # Adding 2 bees of health 3 at timestamp 3, 5, 7
        plan.add_wave(ants_impl.Bee, 3, time, 2)

    for time in range(9, 16, 2): # Adding 3 bees of health 3 at timestamp 9, 11, 13, 15
        plan.add_wave(ants_impl.Bee, 3, time, 3)

    for time in range(5, 12, 2): # Adding 1 Wasp of health 2 at time 5, 7, 9, 11
        plan.add_wave(ants_impl.Wasp, 2, time, 1)

    for time in range(7, 12, 2): # Adding 3 Ninja of health 2 at time 7, 9, 11
        plan.add_wave(ants_impl.Wasp, 2, time, 3)

    for time in range(10, 15, 2): # Adding 2 Wasp (health 3) and 2 Ninja (health 3) at time 10, 12, 14
        plan.add_wave(ants_impl.Wasp, 3, time, 2)
        plan.add_wave(ants_impl.Wasp, 3, time, 2)

    for time in range(13, 19, 2): # Adding 3 Wasp (health 4) + 3 Ninja (health 3) at time 13, 15, 17
        plan.add_wave(ants_impl.Wasp, 4, time, 3)
        plan.add_wave(ants_impl.Wasp, 3, time, 3)

    plan.add_wave(ants_impl.Boss, 10, 15, 1)

    for time in range(16, 25, 2): # Adding 3 bees of health 6 at timestamp 16, 18, 20, 22, 24
        plan.add_wave(ants_impl.Bee, 6, time, 3)

    for time in range(26, 31, 2): # Adding 4 bees of health 6 at timestamp 26, 28, 30
        plan.add_wave(ants_impl.Bee, 6, time, 4)

    for time in range(20, 30, 2): # Adding 2 Ninja of health 3 at time 20, 22, 24, 26, 28
        plan.add_wave(ants_impl.Wasp, 3, time, 2)

    for time in range(21, 26, 2): # Adding 2 Wasp of health 8 at time 21, 23, 25
        plan.add_wave(ants_impl.Wasp, 8, time, 2)

    for time in range(28, 31): # Adding 4 Wasp of health 10 at time 28, 29, 30
        plan.add_wave(ants_impl.Wasp, 10, time, 4)

    plan.add_wave(ants_impl.Boss, 75, 30, 1)

    return plan


def create_game_state():
    """Reads command-line arguments and returns a game state with these options."""

    parser = argparse.ArgumentParser(description="Play Ants vs. SomeBees")

    parser.add_argument('-d', type=str, metavar='DIFFICULTY', help='sets difficulty of game (test/easy/normal/hard/extra-hard)')
    parser.add_argument('-w', '--water', action='store_true', help='loads a full layout with water')
    parser.add_argument('--food', type=int, help='number of food to start with when testing', default=2)
    args = parser.parse_args()

    if args.d in ['t', 'test']:
        assault_plan = make_test_assault_plan(ants)
        num_tunnels = 1
    elif args.d in ['e', 'easy']:
        assault_plan = make_easy_assault_plan(ants)
        num_tunnels = 2
    elif args.d in ['h', 'hard']:
        assault_plan = make_hard_assault_plan(ants)
        num_tunnels = 4
    elif args.d in ['i', 'extra-hard']:
        assault_plan = make_extra_hard_assault_plan(ants)
        num_tunnels = 4
    else:
        assault_plan = make_normal_assault_plan(ants)
        num_tunnels = 4

    beehive = ants.Hive(assault_plan)
    layout = ants.wet_layout if args.water else ants.dry_layout
    food = args.food
    tunnel_length = 10
    dimensions = (num_tunnels, tunnel_length)

    return ants.GameState(beehive, ants.ant_types(), layout, dimensions, food)
`,a=`"""The UCB module contains functions specific to 61A projects at UC Berkeley."""

import code
import functools
import inspect
import re
import signal
import sys


def main(fn):
    """Call fn with command line arguments.  Used as a decorator.

    The main decorator marks the function that starts a program. For example,

    @main
    def my_run_function():
        # function body

    Use this instead of the typical __name__ == "__main__" predicate.
    """
    if inspect.stack()[1][0].f_locals['__name__'] == '__main__':
        args = sys.argv[1:] # Discard the script name from command line
        fn(*args) # Call the main function
    return fn

_PREFIX = ''
def trace(fn):
    """A decorator that prints a function's name, its arguments, and its return
    values each time the function is called. For example,

    @trace
    def compute_something(x, y):
        # function body
    """
    @functools.wraps(fn)
    def wrapped(*args, **kwds):
        global _PREFIX
        reprs = [repr(e) for e in args]
        reprs += [repr(k) + '=' + repr(v) for k, v in kwds.items()]
        log('{0}({1})'.format(fn.__name__, ', '.join(reprs)) + ':')
        _PREFIX += '    '
        try:
            result = fn(*args, **kwds)
            _PREFIX = _PREFIX[:-4]
        except Exception as e:
            log(fn.__name__ + ' exited via exception')
            _PREFIX = _PREFIX[:-4]
            raise
        # Here, print out the return value.
        log('{0}({1}) -> {2}'.format(fn.__name__, ', '.join(reprs), result))
        return result
    return wrapped


def log(message):
    """Print an indented message (used with trace)."""
    print(_PREFIX + re.sub('\\n', '\\n' + _PREFIX, str(message)))


def log_current_line():
    """Print information about the current line of code."""
    frame = inspect.stack()[1]
    log('Current line: File "{f[1]}", line {f[2]}, in {f[3]}'.format(f=frame))


def interact(msg=None):
    """Start an interactive interpreter session in the current environment.

    On Unix:
      <Control>-D exits the interactive session and returns to normal execution.
    In Windows:
      <Control>-Z <Enter> exits the interactive session and returns to normal
      execution.
    """
    # evaluate commands in current namespace
    frame = inspect.currentframe().f_back
    namespace = frame.f_globals.copy()
    namespace.update(frame.f_locals)

    # exit on interrupt
    def handler(signum, frame):
        print()
        exit(0)
    signal.signal(signal.SIGINT, handler)

    if not msg:
        _, filename, line, _, _, _ = inspect.stack()[1]
        msg = 'Interacting at File "{0}", line {1} \\n'.format(filename, line)
        msg += '    Unix:    <Control>-D continues the program; \\n'
        msg += '    Windows: <Control>-Z <Enter> continues the program; \\n'
        msg += '    exit() or <Control>-C exits the program'

    code.interact(msg, None, namespace)
`,t=`"""A pausable view of the original CS 61A GameState generator."""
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
`,s={"ants.py":e,"ants_plans.py":n,"ucb.py":a,"match.py":t};export{s as sources};
