const gp = require("../game_points");

const trivia = { type: "trivia", maxPoints: 100 };
const questions = {
  q1: { correctIndex: 2, pointsPerCorrect: 10 },
  q2: { correctIndex: 0, pointsPerCorrect: 10 },
  q3: { correctIndex: 1 },
};

describe("trivia", () => {
  test("μετρά μόνο τις σωστές, με πόντους από τον server", () => {
    const r = gp.scorePlay(trivia, { answers: { q1: 2, q2: 3, q3: 1 } }, questions);
    expect(r.points).toBe(20);
    expect(r.details).toEqual({ answered: 3, correct: 2 });
  });
  test("αγνοεί άγνωστες ερωτήσεις και τους πόντους που στέλνει η εφαρμογή", () => {
    const r = gp.scorePlay(trivia, { answers: { zz: 0 }, pointsWon: 999 }, questions);
    expect(r.points).toBe(0);
  });
  test("όχι πάνω από 5 ερωτήσεις και όχι πάνω από maxPoints", () => {
    const many = {};
    const answers = {};
    for (let i = 0; i < 9; i++) { many[`q${i}`] = { correctIndex: 0, pointsPerCorrect: 30 }; answers[`q${i}`] = 0; }
    const r = gp.scorePlay(trivia, { answers }, many);
    expect(r.details.answered).toBe(5);
    expect(r.points).toBe(100);
  });
});

describe("puzzle", () => {
  const puzzle = { type: "puzzle", maxPoints: 100, prizes: [
    { type: "nothing", title: "Τίποτα" },
    { type: "points", title: "50 πόντοι", pointsValue: 50 },
  ] };
  test("δίνει το πρώτο πραγματικό δώρο, όχι το «Τίποτα»", () => {
    const r = gp.scorePlay(puzzle, { moves: 20, seconds: 40 });
    expect(r.points).toBe(50);
    expect(r.prize.title).toBe("50 πόντοι");
  });
  test("απορρίπτει αδύνατη λύση", () => {
    expect(() => gp.scorePlay(puzzle, { moves: 0, seconds: 1 })).toThrow();
  });
  test("φυσικό δώρο: 0 πόντοι, αλλά δώρο", () => {
    const r = gp.scorePlay({ type: "puzzle", prizes: [{ type: "physical", title: "Φανέλα" }] }, { moves: 9, seconds: 30 });
    expect(r.points).toBe(0);
    expect(r.prize.title).toBe("Φανέλα");
  });
});

describe("penalty", () => {
  test("προπόνηση: 0 πόντοι μέχρι να γίνει δεξιότητας", () => {
    const r = gp.scorePlay({ type: "penalty" }, { goals: 5 });
    expect(r.points).toBe(0);
    expect(r.details).toEqual({ goals: 5, practice: true });
  });
});

describe("διαθεσιμότητα", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  test("παιχνίδια τύχης απορρίπτονται", () => {
    expect(gp.gameUnavailableReason({ type: "scratch_card" }, now)).not.toBeNull();
  });
  test("ανενεργό ή ληγμένο", () => {
    expect(gp.gameUnavailableReason({ type: "trivia", isActive: false }, now)).not.toBeNull();
    const past = { toDate: () => new Date("2026-11-01T00:00:00Z") };
    expect(gp.gameUnavailableReason({ type: "trivia", expiresAt: past }, now)).not.toBeNull();
    expect(gp.gameUnavailableReason({ type: "trivia" }, now)).toBeNull();
  });
  test("ημέρα UTC", () => {
    expect(gp.utcDayKey(new Date("2026-12-01T23:30:00Z"))).toBe("20261201");
  });
});
