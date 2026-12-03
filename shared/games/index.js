import { battleships } from "./battleships.js";
import { chess } from "./chess.js";
import { wordtiles } from "./wordtiles.js";

// Registry of games. Each game module exposes the same interface:
// create, applyMove, resign, needsAction, isOver, view, and optionally botMove / botLine.
export const GAMES = { battleships, chess, "word-tiles": wordtiles };

export const CATALOGUE = [
  { id: "battleships", title: "Battleships", status: "live", blurb: battleships.blurb },
  { id: "chess", title: "Chess", status: "live", blurb: chess.blurb },
  { id: "word-tiles", title: "Word Tiles", status: "live", blurb: wordtiles.blurb },
];
