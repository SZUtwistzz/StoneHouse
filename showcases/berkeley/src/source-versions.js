export const sourceVersions = {
  "cs61a": "c2ed473db12d659c",
  "cs61b": "efb799e7c59a9a24"
};
export const openingSources = {
  "cs61a": {
    "path": "project/cats/cats.py",
    "first": 233,
    "end": 274,
    "snippet": "\n\ndef minimum_mewtations(typed, source, limit):\n    \"\"\"A diff function that computes the edit distance from TYPED to SOURCE.\n    This function takes in a string TYPED, a string SOURCE, and a number LIMIT.\n    Arguments:\n        typed: a starting word\n        source: a string representing a desired goal word\n        limit: a number representing an upper bound on the number of edits\n    >>> big_limit = 10\n    >>> minimum_mewtations(\"cats\", \"scat\", big_limit)       # cats -> scats -> scat\n    2\n    >>> minimum_mewtations(\"purng\", \"purring\", big_limit)   # purng -> purrng -> purring\n    2\n    >>> minimum_mewtations(\"ckiteus\", \"kittens\", big_limit) # ckiteus -> kiteus -> kitteus -> kittens\n    3\n    \"\"\"\n    if limit<0: # Base cases should go here, you may add more base cases as needed.\n        # BEGIN\n        \"*** YOUR CODE HERE ***\"\n        return limit+1\n        # END\n    # Recursive cases should go below here\n    if typed==\"\":\n        return len(source)\n    if source == \"\":\n        return len(typed)\n    if typed[0]==source[0]: # Feel free to remove or add additional cases\n        # BEGIN\n        \"*** YOUR CODE HERE ***\"\n        return minimum_mewtations(typed[1:],source[1:],limit)\n        # END\n    else:\n        add = minimum_mewtations(typed,source[1:],limit-1) # Fill in these lines\n        remove = minimum_mewtations(typed[1:],source,limit-1)\n        substitute = minimum_mewtations(typed[1:],source[1:],limit-1)\n        # BEGIN\n        \"*** YOUR CODE HERE ***\"\n        return 1+min(add,remove,substitute)\n        # END\n\n"
  },
  "cs61b": {
    "path": "proj1c/src/gh2/GuitarString.java",
    "first": 57,
    "end": 75,
    "snippet": "     * the Karplus-Strong algorithm.\n     */\n    public void tic() {\n        // TODO: Dequeue the front sample and enqueue a new sample that is\n        //       the average of the two multiplied by the DECAY factor.\n        //       **Do not call StdAudio.play().**\n        double prev = sample();\n        buffer.removeFirst();\n\n        double newDouble = (sample()+prev)/2*DECAY;\n        buffer.addLast(newDouble);\n    }\n\n    /* Return the double at the front of the buffer. */\n    public double sample() {\n        // TODO: Return the correct thing.\n        return buffer.get(0);\n    }\n}"
  }
};
