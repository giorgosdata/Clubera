import 'package:clubera/features/gamification/penalty/penalty_engine.dart';
import 'package:flutter_test/flutter_test.dart';

// Ίδιες περιπτώσεις με functions/test/game_points.test.js: εφαρμογή και
// server πρέπει να βγάζουν το ίδιο αποτέλεσμα για κάθε σουτ.
void main() {
  test('πάνω γωνία με τέλειο χρονισμό: γκολ', () {
    expect(PenaltyRules.resolve(0, 75, 140, 0.72).goal, isTrue);
    expect(PenaltyRules.resolve(0, 285, 140, 0.72).goal, isTrue);
  });
  test('στο κέντρο: απόκρουση', () {
    expect(PenaltyRules.resolve(0, 180, 180, 0.72).saved, isTrue);
  });
  test('πολύ δυνατό σουτ ψηλά: άουτ', () {
    expect(PenaltyRules.resolve(0, 80, 140, 1).out, isTrue);
  });
  test('ίδιο σουτ, ίδιο αποτέλεσμα', () {
    final a = PenaltyRules.resolve(2, 100, 150, 0.6), b = PenaltyRules.resolve(2, 100, 150, 0.6);
    expect(a.goal, b.goal);
    expect(a.fx, b.fx);
    expect(a.fy, b.fy);
  });
  test('πόντοι γύρου', () {
    expect(PenaltyRules.pointsFor(5), 3);
    expect(PenaltyRules.pointsFor(4), 3);
    expect(PenaltyRules.pointsFor(3), 2);
    expect(PenaltyRules.pointsFor(1), 1);
    expect(PenaltyRules.pointsFor(0), 0);
  });
  test('η σκηνή ολοκληρώνει 5 σουτ και κρατά τις επιλογές', () {
    final s = PenaltyScene();
    for (var i = 0; i < PenaltyRules.shots; i++) {
      expect(s.aim(75, 140), isTrue);
      s.power = 0.72;
      s.shoot();
      for (var k = 0; k < 400 && s.phase != PenaltyPhase.aim && s.phase != PenaltyPhase.end; k++) {
        s.update(1 / 60);
      }
    }
    expect(s.phase, PenaltyPhase.end);
    expect(s.inputs.length, 5);
    expect(s.goals, greaterThanOrEqualTo(1));
  });
}
