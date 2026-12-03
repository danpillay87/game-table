// Animal, Vegetable or Mineral: a 20-questions game. One player thinks of something; the other asks
// yes/no questions. The secret lives only in the server's game state: it is never in the asker's view,
// never in an event or change text, and only appears for everyone once the round is over.
import { pick, cleanText } from "../util.js";

export const ROUNDS = 6;
export const MAX_QUESTIONS = 20;
export const CATEGORIES = { animal: "Animal", vegetable: "Vegetable", mineral: "Mineral", other: "Something else" };
export const ANSWERS = { yes: "Yes", no: "No", sometimes: "Sometimes", dont_know: "Don't know" };

// Ideas for a thinker who is stuck (optional): [secret, category]
export const IDEAS = [
  ["giraffe", "animal"], ["penguin", "animal"], ["goldfish", "animal"], ["elephant", "animal"], ["hedgehog", "animal"], ["butterfly", "animal"],
  ["carrot", "vegetable"], ["banana", "vegetable"], ["sunflower", "vegetable"], ["strawberry", "vegetable"], ["oak tree", "vegetable"], ["potato", "vegetable"],
  ["diamond", "mineral"], ["a pebble", "mineral"], ["a coin", "mineral"], ["salt", "mineral"], ["a spoon", "mineral"], ["a window", "mineral"],
  ["a football", "other"], ["a bicycle", "other"], ["the moon", "other"], ["a teddy bear", "other"], ["a rainbow", "other"], ["a pizza", "other"],
];

const clean = (s, max) => cleanText(String(s ?? ""), max).replace(/[^\p{L}\p{N} '\-?,.!]/gu, "").replace(/\s+/g, " ").trim();

export function parseCategory(x) {
  const t = String(x ?? "").toLowerCase().trim();
  if (!t) return null;
  if (/^(animal|an animal|creature)/.test(t)) return "animal";
  if (/^(veg|a veg|plant)/.test(t)) return "vegetable";
  if (/^(min|a min|rock|metal)/.test(t)) return "mineral";
  if (/^(oth|something|else|none|neither)/.test(t)) return "other";
  return null;
}
export function parseAnswer(x) {
  const t = String(x ?? "").toLowerCase().replace(/[^a-z' ]/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (/(don'?t know|dont know|dunno|idk|not sure|no idea|unknown|dont_know|dontknow)/.test(t)) return "dont_know";
  if (/^(sometimes|some|maybe|depends|it depends|kind of|sort of|partly)/.test(t)) return "sometimes";
  if (/^(yes|yeah|yep|yup|y|true|correct|right)\b/.test(t)) return "yes";
  if (/^(no|nope|nah|n|false|wrong)\b/.test(t)) return "no";
  return null;
}

function resetRound(gs) {
  gs.secret = null;
  gs.category = null;
  gs.log = [];
  gs.qcount = 0;
  gs.pending = null;
  gs.pendingGuess = null;
  gs.phase = "think";
  gs.turn = gs.thinker;
}

function finishGame(gs, how = "all rounds played") {
  gs.phase = "finished";
  gs.turn = null;
  gs.winner = gs.scores[0] === gs.scores[1] ? null : gs.scores[0] > gs.scores[1] ? 0 : 1;
  gs.result = how;
}

function endRound(gs, found, how) {
  const asker = 1 - gs.thinker;
  if (found) { gs.scores[asker] += 2; gs.scores[gs.thinker] += 1; }
  else { gs.scores[gs.thinker] += 2; gs.scores[asker] += 1; }
  gs.history.push({ round: gs.roundNo, thinker: gs.thinker, secret: gs.secret, found, how, questions: gs.qcount });
  gs.lastRound = { round: gs.roundNo, thinker: gs.thinker, secret: gs.secret, category: gs.category, found, how, questions: gs.qcount };
  gs.pending = null;
  gs.pendingGuess = null;
  gs.turn = null;
  if (gs.roundNo >= ROUNDS) finishGame(gs);
  else gs.phase = "roundover";
}

const a_an = (s) => (/^(a|an|the|some)\s/i.test(s) ? s : (/^[aeiou]/i.test(s) ? "an " : "a ") + s);

export const avm = {
  id: "avm",
  title: "Animal, Vegetable or Mineral",
  blurb: "One of you thinks of something. The other asks questions to find out what!",
  seats: 2,
  noBot: true, // the practice friend can't judge free-text questions
  rules: [
    `Twenty questions. One player (the thinker) secretly thinks of something; the other (the asker) has ${MAX_QUESTIONS} yes/no questions to work out what it is. The child thinks first, then you swap roles each round (up to ${ROUNDS} rounds).`,
    "The secret is kept on the server. The asker never sees it, in any tool result, until the round is over.",
    'THINKER move 1: make_move({"secret":"a giraffe"}) (any real thing, up to 40 characters; or {"random":true} for an idea). Do not say it aloud. You may add the category in the same move: {"secret":"a giraffe","category":"animal"}.',
    'QUESTION 1 is always the category ("is it an animal, a vegetable, a mineral, or something else?"). The thinker answers it: make_move({"category":"animal"}) with animal, vegetable, mineral or other. (Animal = alive and moves; vegetable = a plant or food; mineral = a rock, metal or any made object; other = anything else.)',
    `ASKER: ask a yes/no question: make_move({"ask":"Is it bigger than a cat?"}) (or just the question as plain text). You get ${MAX_QUESTIONS} questions in total, counting the category. state.board.questions_left tells you how many remain.`,
    'THINKER: answer the pending question (shown to you as state.board.pending_question) with make_move({"answer":"yes"}). The answers are yes, no, sometimes or dont_know.',
    'FINAL GUESS: the asker can guess at any time, even after the 20 questions are used: make_move({"guess":"a giraffe"}). The thinker confirms: make_move({"verdict":"right"}) or {"verdict":"wrong"}. A wrong guess just carries on, unless all the questions are used, in which case the thinker wins the round. The asker can also give up: make_move({"giveup":true}).',
    "Scoring: asker finds it = 2 for the asker, 1 for the thinker. Not found = 2 for the thinker, 1 for the asker. The secret is then shown to both players.",
    'NEXT ROUND: either player makes make_move({"next":true}); the roles swap. make_move({"end":true}) finishes the game.',
    "wait_for_turn returns a plain-English message you can say aloud, e.g. \"Dan asked: Is it bigger than a cat? Your answer.\" Robots can play either role using only tool calls: all the move formats above work as JSON or, where simple, as plain text.",
  ],

  create(rng = Math.random) {
    const gs = { phase: "waiting", roundNo: 1, thinker: 0, turn: null, scores: [0, 0], history: [], winner: null, last: null, moves: 0 };
    resetRound(gs);
    gs.phase = "waiting";
    gs.turn = null;
    return gs;
  },

  start(gs, ctx) {
    if (gs.phase !== "waiting") return;
    gs.thinker = ctx.firstSeat ?? 0;
    resetRound(gs);
  },

  applyMove(gs, seat, move, ctx) {
    if (gs.phase === "finished") return { error: "The game is over." };
    if (gs.phase === "waiting") return { error: "Waiting for a second player to sit down." };
    const thinking = seat === gs.thinker;
    let m = move;
    if (typeof move === "string") {
      const t = move.trim();
      if (/^(end|finish|finish game)$/i.test(t)) m = { end: true };
      else if (/^(next|next round|again)$/i.test(t)) m = { next: true };
      else if (/^(give up|giveup|i give up)$/i.test(t)) m = { giveup: true };
      else if (gs.phase === "think" && thinking) m = { secret: move };
      else if (gs.phase === "category" && thinking) m = { category: move };
      else if (gs.phase === "answer" && thinking) m = { answer: move };
      else if (gs.phase === "judge" && thinking) m = { verdict: move };
      else if (gs.phase === "ask" && !thinking) m = /^(guess|my guess)\b[:\s]/i.test(t) ? { guess: t.replace(/^(my )?guess\b[:\s]*/i, "") } : { ask: move };
      else m = {};
    } else m = move || {};
    gs.moves++;

    if (m.end) {
      if (gs.phase === "roundover" || gs.phase === "think" || gs.phase === "category" || gs.phase === "ask" || gs.phase === "answer" || gs.phase === "judge") {
        finishGame(gs, "finished early");
        gs.last = { seat, type: "end" };
        return { ok: true, event: { kind: "end", text: "finished the game" } };
      }
    }

    if (m.next) {
      if (gs.phase !== "roundover") return { error: "The next round starts when this one is over." };
      gs.thinker = 1 - gs.thinker;
      gs.roundNo++;
      resetRound(gs);
      gs.last = { seat, type: "next" };
      return { ok: true, event: { kind: "next", text: "started the next round (swap roles)" } };
    }

    if (m.secret !== undefined || m.random) {
      if (gs.phase !== "think") return { error: gs.phase === "roundover" ? "This round is over. Start the next round." : "The secret is already set." };
      if (!thinking) return { error: "Only the thinker chooses the secret." };
      let secret, cat = parseCategory(m.category);
      if (m.random && m.secret === undefined) { const [s, c] = pick(IDEAS, ctx?.rng || Math.random); secret = s; cat = cat || c; }
      else secret = clean(m.secret, 40);
      if (!secret || secret.length < 2) return { error: "Think of something and give it in a few words, like \"a giraffe\"." };
      gs.secret = secret;
      gs.last = { seat, type: "secret" };
      if (cat) return answerCategory(gs, seat, cat);
      gs.phase = "category";
      return { ok: true, event: { kind: "secret", text: "has thought of something" } };
    }

    if (m.category !== undefined && gs.phase === "category") {
      if (!thinking) return { error: "The thinker answers the category question." };
      const cat = parseCategory(m.category);
      if (!cat) return { error: 'Say animal, vegetable, mineral or other: {"category":"animal"}.' };
      return answerCategory(gs, seat, cat);
    }

    if (m.ask !== undefined) {
      if (thinking) return { error: "You're the thinker, so you answer the questions." };
      if (gs.phase === "think" || gs.phase === "category") return { error: "Wait: your friend is still thinking of something." };
      if (gs.phase === "answer") return { error: "Wait for your friend to answer the last question first." };
      if (gs.phase === "judge") return { error: "Wait for your friend to say if your guess was right." };
      if (gs.phase !== "ask") return { error: "No question needed right now." };
      if (gs.qcount >= MAX_QUESTIONS) return { error: `That's all ${MAX_QUESTIONS} questions! Make your final guess: {"guess":"..."}.` };
      const q = clean(m.ask, 100);
      if (q.length < 2) return { error: 'Ask a yes/no question, like "Is it bigger than a cat?"' };
      gs.qcount++;
      gs.log.push({ n: gs.qcount, kind: "question", text: q, answer: null });
      gs.pending = q;
      gs.phase = "answer";
      gs.turn = gs.thinker;
      gs.last = { seat, type: "ask", n: gs.qcount };
      return { ok: true, event: { kind: "ask", n: gs.qcount, text: `asked: ${q}` } };
    }

    if (m.answer !== undefined) {
      if (!thinking) return { error: "Only the thinker answers." };
      if (gs.phase !== "answer") return { error: "No question to answer right now." };
      const ans = parseAnswer(m.answer);
      if (!ans) return { error: 'Answer yes, no, sometimes or dont_know: {"answer":"yes"}.' };
      const entry = gs.log[gs.log.length - 1];
      entry.answer = ans;
      gs.pending = null;
      gs.phase = "ask";
      gs.turn = 1 - gs.thinker;
      gs.last = { seat, type: "answer", n: entry.n, answer: ans };
      return { ok: true, event: { kind: "answer", n: entry.n, answer: ans, text: `answered: ${ANSWERS[ans]}` } };
    }

    if (m.guess !== undefined) {
      if (thinking) return { error: "You're the thinker. Your friend does the guessing." };
      if (gs.phase !== "ask") return { error: gs.phase === "answer" ? "Wait for the answer to your last question first." : "You can't guess just yet." };
      const g = clean(m.guess, 40);
      if (g.length < 2) return { error: 'Guess with a few words, like "a giraffe".' };
      gs.log.push({ n: null, kind: "guess", text: g, right: null });
      gs.pendingGuess = g;
      gs.phase = "judge";
      gs.turn = gs.thinker;
      gs.last = { seat, type: "guess" };
      return { ok: true, event: { kind: "guess", text: `guessed: ${g}` } };
    }

    if (m.verdict !== undefined || m.right !== undefined) {
      if (!thinking) return { error: "Only the thinker says if the guess was right." };
      if (gs.phase !== "judge") return { error: "No guess to check right now." };
      const raw = m.verdict !== undefined ? m.verdict : m.right;
      const t = String(raw).toLowerCase();
      const yes = raw === true || /^(right|yes|y|correct|true|it is|that's it)/.test(t);
      const no = raw === false || /^(wrong|no|n|not|nope|false|incorrect)/.test(t);
      if (!yes && !no) return { error: 'Say {"verdict":"right"} or {"verdict":"wrong"}.' };
      const entry = gs.log[gs.log.length - 1];
      const text = gs.pendingGuess;
      entry.right = yes;
      gs.pendingGuess = null;
      if (yes) {
        gs.last = { seat, type: "verdict", right: true };
        endRound(gs, true, "guessed");
        return { ok: true, event: { kind: "verdict", right: true, text: `said YES, "${text}" is right!` } };
      }
      gs.last = { seat, type: "verdict", right: false };
      if (gs.qcount >= MAX_QUESTIONS) {
        endRound(gs, false, "out of questions");
        return { ok: true, event: { kind: "verdict", right: false, text: `said no, it isn't "${text}". All the questions are used up!` } };
      }
      gs.phase = "ask";
      gs.turn = 1 - gs.thinker;
      return { ok: true, event: { kind: "verdict", right: false, text: `said no, it isn't "${text}"` } };
    }

    if (m.giveup) {
      if (thinking || gs.phase !== "ask") return { error: "Only the asker can give up, while asking." };
      gs.last = { seat, type: "giveup" };
      endRound(gs, false, "gave up");
      return { ok: true, event: { kind: "giveup", text: "gave up" } };
    }

    return { error: 'Moves: {"secret":"a giraffe"}, {"category":"animal"}, {"ask":"Is it big?"}, {"answer":"yes"}, {"guess":"a giraffe"}, {"verdict":"right"}, {"giveup":true}, {"next":true} or {"end":true}.' };
  },

  resign(gs, seat) {
    gs.phase = "finished";
    gs.winner = 1 - seat;
    gs.turn = null;
    gs.resigned = seat;
    gs.result = "resignation";
  },

  isOver: (gs) => gs.phase === "finished",
  needsAction(gs, seat) {
    if (gs.phase === "think" || gs.phase === "category" || gs.phase === "answer" || gs.phase === "judge") return seat === gs.thinker;
    if (gs.phase === "ask") return seat !== gs.thinker;
    return false;
  },

  // Words a robot can say / act on from wait_for_turn.message
  turnPrompt(gs, seat, actionable) {
    if (gs.phase === "roundover") return 'Round over. Either player can start the next round: make_move({"next":true}).';
    if (!actionable) return null;
    if (gs.phase === "think") return 'Your turn: think of something (a few words) and keep it secret: make_move({"secret":"a giraffe"}).';
    if (gs.phase === "category") return 'Your answer: is it animal, vegetable, mineral or other? make_move({"category":"animal"}).';
    if (gs.phase === "answer") return 'Your answer.';
    if (gs.phase === "judge") return `Is "${gs.pendingGuess}" right? Your answer: make_move({"verdict":"right"}) or {"verdict":"wrong"}.`;
    if (gs.phase === "ask") return `Your turn to ask (${MAX_QUESTIONS - gs.qcount} question${MAX_QUESTIONS - gs.qcount === 1 ? "" : "s"} left), or make a final guess.`;
    return null;
  },

  view(gs, seat, ctx) {
    const names = ctx.names;
    const me = seat === 0 || seat === 1 ? seat : null;
    const thinking = me !== null && me === gs.thinker;
    const asking = me !== null && me !== gs.thinker;
    const revealed = gs.phase === "roundover" || gs.phase === "finished";
    const left = MAX_QUESTIONS - gs.qcount;
    const thinkerName = thinking ? "You" : names[gs.thinker] || "They";
    const parts = [];
    const lr = gs.lastRound;
    if (gs.phase === "waiting") parts.push("Animal, Vegetable or Mineral: waiting for both players.");
    else if (gs.phase === "finished") {
      parts.push(`Final score: ${names[0]} ${gs.scores[0]}, ${names[1]} ${gs.scores[1]}.`);
      parts.push(gs.winner === null ? "It's a draw!" : gs.winner === me ? "You won!" : `${names[gs.winner]} won.`);
    } else if (gs.phase === "roundover") {
      parts.push(`Round ${gs.roundNo} is over. The secret was ${lr?.secret}. ${lr?.found ? "It was guessed!" : "It wasn't found."} Start the next round with {"next":true}.`);
    } else {
      parts.push(`Round ${gs.roundNo} of ${ROUNDS}. ${thinkerName === "You" ? "You are" : thinkerName + " is"} the thinker.`);
      if (thinking) parts.push(gs.secret ? `Your secret is "${gs.secret}". Keep it to yourself.` : "Think of something and set it with {\"secret\":\"...\"}.");
      if (gs.phase === "think") parts.push(asking ? "Your friend is thinking of something." : "");
      if (gs.phase === "category") parts.push(thinking ? 'Say if it is animal, vegetable, mineral or other: {"category":"animal"}.' : "Waiting to hear if it is animal, vegetable, mineral or other (question 1).");
      if (gs.phase === "answer") parts.push(thinking ? `Question ${gs.qcount} of ${MAX_QUESTIONS}: "${gs.pending}" Answer: yes, no, sometimes or dont_know.` : `Waiting for an answer to: "${gs.pending}".`);
      if (gs.phase === "ask" && asking) parts.push(`${gs.category ? `It is ${gs.category === "other" ? "something else" : a_an(gs.category)}. ` : ""}${left} question${left === 1 ? "" : "s"} left. Ask a yes/no question, or make a final guess.`);
      if (gs.phase === "ask" && thinking) parts.push("Waiting for the next question.");
      if (gs.phase === "judge") parts.push(thinking ? `They guess "${gs.pendingGuess}". Is that right? {"verdict":"right"} or {"verdict":"wrong"}.` : `Waiting for ${names[gs.thinker]} to say if "${gs.pendingGuess}" is right.`);
      const qa = gs.log.filter((e) => e.kind !== "guess" && e.answer).slice(-6).map((e) => `${e.n}. ${e.kind === "category" ? "Category" : e.text} ${e.answer_text || ANSWERS[e.answer]}`);
      if (qa.length) parts.push(`So far: ${qa.join(" | ")}.`);
    }
    if (me !== null && gs.phase !== "waiting" && gs.phase !== "finished") parts.push(`Score: you ${gs.scores[me]}, ${names[1 - me] || "them"} ${gs.scores[1 - me]}.`);
    const legal = [];
    if (me !== null) {
      if (gs.phase === "think" && thinking) legal.push('{"secret":"..."}', '{"random":true}');
      if (gs.phase === "category" && thinking) legal.push(...Object.keys(CATEGORIES).map((c) => `{"category":"${c}"}`));
      if (gs.phase === "answer" && thinking) legal.push(...Object.keys(ANSWERS).map((a) => `{"answer":"${a}"}`));
      if (gs.phase === "judge" && thinking) legal.push('{"verdict":"right"}', '{"verdict":"wrong"}');
      if (gs.phase === "ask" && asking) { if (left > 0) legal.push('{"ask":"<yes/no question>"}'); legal.push('{"guess":"<final guess>"}', '{"giveup":true}'); }
      if (gs.phase === "roundover") legal.push('{"next":true}', '{"end":true}');
    }
    return {
      phase: gs.phase,
      legal_moves: legal,
      summary: parts.filter(Boolean).join(" "),
      board: {
        round: gs.roundNo, rounds: ROUNDS,
        thinker_seat: gs.thinker,
        you_are: me === null ? null : thinking ? "thinker" : "asker",
        // The secret only reaches the thinker, or everyone once the round is over.
        secret: thinking || revealed ? gs.secret : null,
        secret_set: !!gs.secret,
        category: gs.category,
        questions_used: gs.qcount, questions_max: MAX_QUESTIONS, questions_left: left,
        pending_question: gs.phase === "answer" ? gs.pending : null,
        pending_guess: gs.phase === "judge" ? gs.pendingGuess : null,
        log: gs.log.map((e) => ({ ...e, by: e.kind === "category" ? (me === null ? null : thinking ? "you" : "opponent") : e.kind === "question" || e.kind === "guess" ? (me === null ? null : asking ? "you" : "opponent") : undefined, answer_text: e.answer ? e.answer_text || ANSWERS[e.answer] : undefined })),
        answer_options: gs.phase === "answer" && thinking ? Object.keys(ANSWERS) : null,
        category_options: gs.phase === "category" && thinking ? Object.keys(CATEGORIES) : null,
        scores: gs.scores,
        last_round: lr ? { ...lr } : null,
        history: gs.history.map((h) => ({ round: h.round, thinker: h.thinker, secret: h.secret, found: h.found, questions: h.questions })),
        result: gs.result ?? null,
      },
    };
  },
};

// The thinker's answer to question 1 (the category) puts it in the log and opens the questions.
function answerCategory(gs, seat, cat) {
  gs.category = cat;
  gs.qcount = 1;
  gs.log.push({ n: 1, kind: "category", text: "Is it an animal, a vegetable, a mineral or something else?", answer: cat, answer_text: CATEGORIES[cat] });
  gs.phase = "ask";
  gs.turn = 1 - gs.thinker;
  gs.pending = null;
  gs.last = { seat, type: "category", n: 1 };
  return { ok: true, event: { kind: "category", category: cat, text: `answered: ${CATEGORIES[cat]}` } };
}
