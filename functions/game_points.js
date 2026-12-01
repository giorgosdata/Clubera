// Πόντοι παιχνιδιών από τον server.
//
// Ο φίλαθλος παίζει στο κινητό, αλλά οι πόντοι υπολογίζονται και γράφονται
// εδώ (callable `submitGamePlay`). Κάθε κίνηση πόντων καταγράφεται στο
// `points_ledger` με την αιτία της, ώστε η κατάταξη να ελέγχεται.
//
// Κανόνες (αποφάσεις Γιώργου):
// - Ποτέ τύχη. Πόντοι μόνο από γνώση ή δεξιότητα.
// - Το πέναλτι, μέχρι να γίνει παιχνίδι δεξιότητας, είναι «προπόνηση» και
//   δεν δίνει πόντους.
// - Ίδιο ημερήσιο όριο για όλους (`dailyLimit` του παιχνιδιού, ανά ημέρα UTC).

const PLAYABLE_TYPES = new Set(["trivia", "penalty", "puzzle"]);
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
    const goals = Math.min(Math.max(0, toInt(data.goals, 0)), 10);
    // Προπόνηση: δεν δίνει πόντους μέχρι να γίνει παιχνίδι δεξιότητας.
    return { points: 0, details: { goals, practice: true }, prize: null };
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
};
