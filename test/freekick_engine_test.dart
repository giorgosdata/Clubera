import 'package:clubera/features/gamification/freekick/freekick_engine.dart';
import 'package:flutter_test/flutter_test.dart';

// Ίδιες περιπτώσεις με functions/test/game_points.test.js (freekick).
void main() {
  test('πάνω από το τείχος, τέλειος χρονισμός: γκολ', () {
    expect(FreekickRules.resolve(0, 124, 162, 0.72, 0).goal, isTrue);
  });
  test('χαμηλά πίσω από το τείχος: τείχος', () {
    expect(FreekickRules.resolve(0, 124, 195, 0.72, 0).wall, isTrue);
  });
  test('αδύναμο σουτ: τείχος', () {
    expect(FreekickRules.resolve(0, 124, 162, 0.3, 0).wall, isTrue);
  });
  test('χαμηλά με φάλτσο αριστερά: γκολ', () {
    expect(FreekickRules.resolve(0, 126, 195, 0.72, -1).goal, isTrue);
  });
  test('δεξιά, στον τερματοφύλακα: απόκρουση', () {
    expect(FreekickRules.resolve(0, 236, 165, 0.72, 0).saved, isTrue);
  });
  test('η σκηνή ολοκληρώνει 5 φάουλ', () {
    final s = FreekickScene();
    for (var i = 0; i < FreekickRules.shots; i++) {
      expect(s.aim(124, 162), isTrue);
      s.chooseCurl(0);
      s.power = 0.72;
      s.shoot();
      for (var k = 0; k < 500 && s.phase != FreekickPhase.aim && s.phase != FreekickPhase.end; k++) {
        s.update(1 / 60);
      }
    }
    expect(s.phase, FreekickPhase.end);
    expect(s.inputs.length, 5);
    expect(s.inputs.first.toJson()['c'], 0);
  });
}
