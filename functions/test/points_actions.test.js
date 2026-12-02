const p = require("../points_actions");

describe("streakBonus", () => {
  test("κλίμακα", () => {
    expect(p.streakBonus(1)).toBe(10);
    expect(p.streakBonus(3)).toBe(15);
    expect(p.streakBonus(7)).toBe(25);
    expect(p.streakBonus(14)).toBe(50);
    expect(p.streakBonus(30)).toBe(100);
  });
});

describe("nextCheckIn", () => {
  const now = new Date("2026-12-02T10:00:00Z"); // 12:00 Ελλάδα

  test("πρώτη είσοδος", () => {
    expect(p.nextCheckIn(null, 0, now)).toEqual({ newStreak: 1, bonusPoints: 10, isNewStreak: true });
  });
  test("ίδια μέρα: τίποτα", () => {
    expect(p.nextCheckIn(new Date("2026-12-01T23:30:00Z"), 4, now)).toBeNull(); // 01:30 Ελλάδα, 2/12
  });
  test("χθες: σερί +1", () => {
    expect(p.nextCheckIn(new Date("2026-12-01T08:00:00Z"), 6, now)).toEqual({ newStreak: 7, bonusPoints: 25, isNewStreak: false });
  });
  test("κενό ημερών: από την αρχή", () => {
    expect(p.nextCheckIn(new Date("2026-11-28T08:00:00Z"), 20, now)).toEqual({ newStreak: 1, bonusPoints: 10, isNewStreak: true });
  });
  test("ημερομηνία στο μέλλον: τίποτα", () => {
    expect(p.nextCheckIn(new Date("2026-12-05T08:00:00Z"), 3, now)).toBeNull();
  });
  test("ώρα Ελλάδας στα μεσάνυχτα", () => {
    // 21:59Z = 23:59 Ελλάδα 1/12, 22:01Z = 00:01 Ελλάδα 2/12
    expect(p.nextCheckIn(new Date("2026-12-01T21:59:00Z"), 1, new Date("2026-12-01T22:01:00Z")))
      .toEqual({ newStreak: 2, bonusPoints: 10, isNewStreak: false });
  });
});

describe("redeemBlockReason", () => {
  test("επιτρέπεται", () => {
    expect(p.redeemBlockReason({ pointsCost: 50, isActive: true }, 50)).toBeNull();
  });
  test("λίγοι πόντοι", () => {
    expect(p.redeemBlockReason({ pointsCost: 50 }, 49)).toMatch(/αρκετούς/);
  });
  test("ανενεργή / ανύπαρκτη / λάθος κόστος", () => {
    expect(p.redeemBlockReason({ pointsCost: 50, isActive: false }, 100)).toBeTruthy();
    expect(p.redeemBlockReason(null, 100)).toBeTruthy();
    expect(p.redeemBlockReason({ pointsCost: 0 }, 100)).toBeTruthy();
    expect(p.redeemBlockReason({ pointsCost: -5 }, 100)).toBeTruthy();
  });
});

describe("FIRST_STEPS", () => {
  test("γνωστά βήματα", () => {
    expect(p.FIRST_STEPS).toEqual({ team: 10, penalty: 10 });
  });
});
