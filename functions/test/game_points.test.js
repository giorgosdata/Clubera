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
  test("παλιά έκδοση χωρίς shots: προπόνηση, 0 πόντοι", () => {
    const r = gp.scorePlay({ type: "penalty" }, { goals: 5 });
    expect(r.points).toBe(0);
    expect(r.details).toEqual({ goals: 5, practice: true });
  });
  test("πάνω γωνία με τέλειο χρονισμό: γκολ", () => {
    expect(gp.resolvePenaltyShot(0, 75, 140, 0.72).goal).toBe(true);
    expect(gp.resolvePenaltyShot(0, 285, 140, 0.72).goal).toBe(true);
  });
  test("στο κέντρο: απόκρουση", () => {
    const r = gp.resolvePenaltyShot(0, 180, 180, 0.72);
    expect(r.saved).toBe(true);
  });
  test("πολύ δυνατό σουτ ψηλά: άουτ", () => {
    expect(gp.resolvePenaltyShot(0, 80, 140, 1).out).toBe(true);
  });
  test("ίδιο σουτ, ίδιο αποτέλεσμα (χωρίς τύχη)", () => {
    const a = gp.resolvePenaltyShot(2, 100, 150, 0.6), b = gp.resolvePenaltyShot(2, 100, 150, 0.6);
    expect(a).toEqual(b);
  });
  test("γύρος 5 σουτ: πόντοι από τα γκολ που ξαναϋπολογίζει ο server", () => {
    const corner = { tx: 75, ty: 140, p: 0.72 }, centre = { tx: 180, ty: 180, p: 0.72 };
    const r = gp.scorePlay({ type: "penalty", maxPoints: 100 }, { shots: [corner, corner, corner, corner, centre], goals: 5 });
    expect(r.details.goals).toBe(4);
    expect(r.points).toBe(3);
    const r2 = gp.scorePlay({ type: "penalty", maxPoints: 100 }, { shots: [centre, centre, centre, centre, corner] });
    expect(r2.points).toBe(1);
  });
  test("ελλιπής γύρος απορρίπτεται", () => {
    expect(() => gp.scorePlay({ type: "penalty" }, { shots: [{ tx: 75, ty: 140, p: 0.72 }] })).toThrow();
  });
  test("λάθος τιμές δεν σπάνε τον υπολογισμό", () => {
    const r = gp.scorePlay({ type: "penalty", maxPoints: 100 }, { shots: [{}, null, { tx: "x" }, { p: 9 }, {}] });
    expect(r.points).toBeGreaterThanOrEqual(0);
  });
});

describe("freekick", () => {
  test("πάνω από το τείχος, αριστερή γωνία, τέλειος χρονισμός: γκολ", () => {
    expect(gp.resolveFreekickShot(0, 124, 162, 0.72, 0).goal).toBe(true);
  });
  test("χαμηλά πίσω από το τείχος χωρίς φάλτσο: τείχος", () => {
    expect(gp.resolveFreekickShot(0, 124, 195, 0.72, 0).wall).toBe(true);
  });
  test("αδύναμο σουτ πίσω από το τείχος: τείχος", () => {
    expect(gp.resolveFreekickShot(0, 124, 162, 0.3, 0).wall).toBe(true);
  });
  test("χαμηλά αριστερά με φάλτσο αριστερά: γκολ", () => {
    expect(gp.resolveFreekickShot(0, 126, 195, 0.72, -1).goal).toBe(true);
  });
  test("δεξιά, στον τερματοφύλακα: απόκρουση", () => {
    expect(gp.resolveFreekickShot(0, 236, 165, 0.72, 0).saved).toBe(true);
  });
  test("γύρος: πόντοι από τα γκολ του server", () => {
    const g = { tx: 124, ty: 162, p: 0.72, c: 0 }, w = { tx: 124, ty: 195, p: 0.72, c: 0 };
    const r = gp.scorePlay({ type: "freekick", maxPoints: 100 }, { shots: [g, g, w, w, w] });
    expect(r.details.goals).toBe(2);
    expect(r.points).toBe(2);
    expect(() => gp.scorePlay({ type: "freekick" }, { goals: 5 })).toThrow();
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
