// Πόντοι παιχνιδιών από τον server.
//
// Ο φίλαθλος παίζει στο κινητό, αλλά οι πόντοι υπολογίζονται και γράφονται
// εδώ (callable `submitGamePlay`). Κάθε κίνηση πόντων καταγράφεται στο
// `points_ledger` με την αιτία της, ώστε η κατάταξη να ελέγχεται.
//
// Κανόνες (αποφάσεις Γιώργου):
// - Ποτέ τύχη. Πόντοι μόνο από γνώση ή δεξιότητα.
// - Πέναλτι: παιχνίδι δεξιότητας, 1–3 πόντοι ανά γύρο 5 σουτ. Οι παλιές
//   εκδόσεις (χωρίς `shots`) παίζουν «προπόνηση» χωρίς πόντους.
// - Ίδιο ημερήσιο όριο για όλους (`dailyLimit` του παιχνιδιού, ανά ημέρα UTC).

const PLAYABLE_TYPES = new Set(["trivia", "penalty", "freekick", "puzzle"]);
const TRIVIA_MAX_QUESTIONS = 5;
const TRIVIA_DEFAULT_POINTS = 10;
// Λιγότερο από αυτό δεν είναι ανθρώπινη λύση παζλ 3x3.
const PUZZLE_MIN_SECONDS = 5;
const PUZZLE_MIN_MOVES = 1;

// Η ημέρα UTC (yyyymmdd), όπως τη μετρά και η εφαρμογή για το όριο.
function utcDayKey(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function toInt(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

// Ελέγχει αν το παιχνίδι μπορεί να παιχτεί τώρα. Επιστρέφει κείμενο λάθους ή null.
function gameUnavailableReason(game, now) {
  if (!game) return "Το παιχνίδι δεν βρέθηκε.";
  if (!PLAYABLE_TYPES.has(game.type)) return "Αυτό το παιχνίδι δεν είναι διαθέσιμο.";
  if (game.isActive === false) return "Το παιχνίδι δεν είναι ενεργό.";
  const exp = game.expiresAt && typeof game.expiresAt.toDate === "function"
    ? game.expiresAt.toDate()
    : null;
  if (exp && now > exp) return "Το παιχνίδι έληξε.";
  return null;
}

// Το πρώτο πραγματικό δώρο (τα παλιά δώρα «Τίποτα» αγνοούνται).
function firstRealPrize(game) {
  const prizes = Array.isArray(game.prizes) ? game.prizes : [];
  return prizes.find((p) => p && p.type !== "nothing") || null;
}

// ─── Πέναλτι δεξιότητας ──────────────────────────────────────────────────
// ΙΔΙΟΙ κανόνες με την εφαρμογή (lib/features/gamification/penalty/
// penalty_engine.dart). Ο server ξαναϋπολογίζει κάθε σουτ από τη στόχευση
// (tx, ty) και τη δύναμη (p): χωρίς τύχη, ίδιο σουτ → ίδιο αποτέλεσμα.
const PENALTY = { goalL: 62, goalR: 298, goalT: 132, goalB: 211, keeperX: 180, sweet: 0.72, shots: 5 };
const clampN = (v, a, b) => Math.max(a, Math.min(b, Number.isFinite(v) ? v : a));

function resolvePenaltyShot(shot, tx, ty, p) {
  const P = PENALTY;
  tx = clampN(tx, P.goalL - 10, P.goalR + 10);
  ty = clampN(ty, P.goalT - 10, P.goalB - 6);
  p = clampN(p, 0, 1);
  const hw = 0.11 - shot * 0.012;
  const err = p - P.sweet;
  const perfect = Math.abs(err) <= hw;
  const extra = Math.max(0, Math.abs(err) - hw);
  const side = tx - P.keeperX < 0 ? -1 : 1;
  const fx = tx + side * extra * 80;
  const fy = ty - err * (perfect ? 16 : 110);
  const v = 0.55 + 0.45 * p;
  const t = 0.52 / v;
  const height = Math.max(0, Math.min(1, (fy - P.goalT) / (P.goalB - P.goalT)));
  const tk = height < 0.3 ? 0.72 : height < 0.65 ? 0.88 : 1;
  const travel = Math.max(0, t - 0.18) * 180 * tk;
  const reach = height < 0.3 ? 26 : height < 0.65 ? 31 : 38;
  const kx = P.keeperX + Math.max(-travel, Math.min(travel, fx - P.keeperX));
  const out = fx < P.goalL + 3 || fx > P.goalR - 3 || fy < P.goalT + 3;
  const post = !out && (fx < P.goalL + 8 || fx > P.goalR - 8 || fy < P.goalT + 8);
  const saved = !out && !post && Math.abs(fx - kx) <= reach;
  return { goal: !out && !post && !saved, saved, out, post, perfect, fx, fy };
}

function penaltyPoints(goals) {
  return goals >= 4 ? 3 : goals >= 2 ? 2 : goals >= 1 ? 1 : 0;
}

// ─── Φάουλ δεξιότητας ────────────────────────────────────────────────────
// ΙΔΙΟΙ κανόνες με lib/features/gamification/freekick/freekick_engine.dart.
// Κάθε σουτ: στόχος (tx, ty), δύναμη p, φάλτσο c (−1, 0, 1).
const FREEKICK = {
  goalL: 117, goalR: 243, goalT: 157, goalB: 200, spotX: 179, keeperX: 200, goalCenter: 180,
  wallL: 131, wallR: 189, wallAt: 0.62, bend: 50, sweet: 0.72, shots: 5,
};

function resolveFreekickShot(shot, tx, ty, p, c) {
  const F = FREEKICK;
  tx = clampN(tx, F.goalL - 6, F.goalR + 6);
  ty = clampN(ty, F.goalT - 6, F.goalB - 3);
  p = clampN(p, 0, 1);
  c = Math.round(clampN(c, -1, 1));
  if (Object.is(c, -0)) c = 0;
  const hw = 0.1 - shot * 0.011;
  const err = p - F.sweet;
  const perfect = Math.abs(err) <= hw;
  const extra = Math.max(0, Math.abs(err) - hw);
  const side = tx - F.goalCenter < 0 ? -1 : 1;
  const fx = tx + side * extra * 43;
  const fy = ty - err * (perfect ? 9 : 60);
  const v = 0.55 + 0.45 * p;
  const t = (0.9 / v) * (c !== 0 ? 0.85 : 1);
  const height = Math.max(0, Math.min(1, (fy - F.goalT) / (F.goalB - F.goalT)));
  const xw = F.spotX + (fx - F.spotX) * F.wallAt - c * F.bend;
  const behind = xw > F.wallL - 6 && xw < F.wallR + 6;
  const wall = behind && (err < -hw || height >= 0.5);
  const react = behind ? 0.32 : c !== 0 ? 0.24 : 0.18;
  const tk = height < 0.3 ? 0.72 : height < 0.65 ? 0.88 : 1;
  const travel = Math.max(0, t - react) * 80 * tk;
  const reach = height < 0.3 ? 13 : height < 0.65 ? 15 : 16;
  const kx = F.keeperX + Math.max(-travel, Math.min(travel, fx - F.keeperX));
  const out = !wall && (fx < F.goalL + 2 || fx > F.goalR - 2 || fy < F.goalT + 2);
  const post = !wall && !out && (fx < F.goalL + 4 || fx > F.goalR - 4 || fy < F.goalT + 4);
  const saved = !wall && !out && !post && Math.abs(fx - kx) <= reach;
  return { goal: !wall && !out && !post && !saved, wall, saved, out, post, perfect, fx, fy };
}

// Υπολογίζει το αποτέλεσμα μιας συμμετοχής. Καθαρή συνάρτηση για τα tests.
//   game:      το έγγραφο του παιχνιδιού
//   input:     ό,τι στέλνει η εφαρμογή (answers / moves, seconds / goals)
//   questions: για trivia, { [id]: { correctIndex, pointsPerCorrect } }
// Επιστρέφει { points, details, prize } ή ρίχνει Error με μήνυμα για τον χρήστη.
function scorePlay(game, input, questions) {
  const maxPoints = Math.max(0, toInt(game.maxPoints, 100));
  const data = input || {};

  if (game.type === "trivia") {
    const answers = data.answers && typeof data.answers === "object" ? data.answers : {};
    const ids = Object.keys(answers).slice(0, TRIVIA_MAX_QUESTIONS);
    let correct = 0;
    let points = 0;
    for (const id of ids) {
      const q = questions && questions[id];
      if (!q) continue;
      if (toInt(answers[id], -1) === toInt(q.correctIndex, -2)) {
        correct++;
        points += Math.max(0, toInt(q.pointsPerCorrect, TRIVIA_DEFAULT_POINTS));
      }
    }
    return {
      points: Math.min(points, maxPoints),
      details: { answered: ids.length, correct },
      prize: null,
    };
  }

  if (game.type === "puzzle") {
    const moves = toInt(data.moves, 0);
    const seconds = toInt(data.seconds, 0);
    if (moves < PUZZLE_MIN_MOVES || seconds < PUZZLE_MIN_SECONDS) {
      throw new Error("Η λύση δεν έγινε δεκτή.");
    }
    const prize = firstRealPrize(game);
    const isPoints = prize && (prize.type || "points") === "points";
    const points = isPoints ? Math.min(Math.max(0, toInt(prize.pointsValue, 0)), maxPoints) : 0;
    return { points, details: { moves, seconds }, prize };
  }

  if (game.type === "penalty") {
    const shots = Array.isArray(data.shots) ? data.shots.slice(0, PENALTY.shots) : null;
    if (!shots) {
      // Παλιές εκδόσεις της εφαρμογής: προπόνηση χωρίς πόντους.
      const goals = Math.min(Math.max(0, toInt(data.goals, 0)), 10);
      return { points: 0, details: { goals, practice: true }, prize: null };
    }
    if (shots.length !== PENALTY.shots) throw new Error("Ο γύρος δεν ολοκληρώθηκε.");
    let goals = 0;
    let perfect = 0;
    shots.forEach((sh, i) => {
      const r = resolvePenaltyShot(i, Number(sh && sh.tx), Number(sh && sh.ty), Number(sh && sh.p));
      if (r.goal) goals++;
      if (r.perfect) perfect++;
    });
    const points = Math.min(penaltyPoints(goals), maxPoints);
    return { points, details: { goals, perfect, practice: false }, prize: null };
  }

  if (game.type === "freekick") {
    const shots = Array.isArray(data.shots) ? data.shots.slice(0, FREEKICK.shots) : [];
    if (shots.length !== FREEKICK.shots) throw new Error("Ο γύρος δεν ολοκληρώθηκε.");
    let goals = 0;
    let perfect = 0;
    shots.forEach((sh, i) => {
      const r = resolveFreekickShot(i, Number(sh && sh.tx), Number(sh && sh.ty), Number(sh && sh.p), Number(sh && sh.c));
      if (r.goal) goals++;
      if (r.perfect) perfect++;
    });
    return { points: Math.min(penaltyPoints(goals), maxPoints), details: { goals, perfect }, prize: null };
  }

  throw new Error("Αυτό το παιχνίδι δεν είναι διαθέσιμο.");
}

module.exports = {
  PLAYABLE_TYPES,
  TRIVIA_MAX_QUESTIONS,
  utcDayKey,
  gameUnavailableReason,
  firstRealPrize,
  scorePlay,
  resolvePenaltyShot,
  resolveFreekickShot,
  penaltyPoints,
};
