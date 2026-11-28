import proj0 from "./java-projects/model.js";
import { proj1a, proj1b } from "./java-projects/stages.js";
import guitar from "./java-projects/guitar.js";
import { deques } from "./java-projects/deques.js";
import { ngrams } from "./java-projects/ngrams.js";
import { wordnet, rankItems } from "./java-projects/wordnet.js";
import { roomItems } from "./java-projects/rooms.js";
import { worldItems } from "./java-projects/world.js";

function inherited(entry, stage) {
  return {
    ...entry,
    path: entry.path.replace(stage, "proj2c"),
    summary: "沿用 Project " + (stage === "proj2a" ? "2A" : "2B") + " 的实现。" + entry.summary,
    related: {
      assignment: stage,
      exercise: entry.id,
      label: "查看 Project " + (stage === "proj2a" ? "2A" : "2B") + " 的同题",
    },
  };
}
export default {
  proj0,
  proj1a,
  proj1b,
  proj1c: [...guitar, ...deques],
  proj2a: ngrams,
  proj2b: wordnet,
  proj2c: [
    ...rankItems,
    ...wordnet.filter((e) => e.id !== "wordnet-handler").map((e) => inherited(e, "proj2b")),
    ...ngrams.filter((e) => e.path.includes("/ngrams/")).map((e) => inherited(e, "proj2a")),
  ],
  proj3: [...roomItems, ...worldItems],
};
