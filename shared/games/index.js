import { battleships } from "./battleships.js";
import { chess } from "./chess.js";
import { wordtiles } from "./wordtiles.js";
import { doodle } from "./doodle.js";
import { avm } from "./avm.js";

// Registry of games. Each game module exposes the same interface:
// create, applyMove, resign, needsAction, isOver, view, and optionally botMove / botLine.
export const GAMES = { battleships, chess, "word-tiles": wordtiles, doodle, avm };

export const CATALOGUE = [
  { id: "battleships", title: "Battleships", status: "live", blurb: battleships.blurb },
  { id: "chess", title: "Chess", status: "live", blurb: chess.blurb },
  { id: "word-tiles", title: "Word Tiles", status: "live", blurb: wordtiles.blurb },
  { id: "doodle", title: "Guess My Doodle", status: "live", blurb: doodle.blurb },
  { id: "avm", title: "Animal, Vegetable or Mineral", status: "live", blurb: avm.blurb },
];
