import 'dart:math' as math;

/// Κανόνες του «Πέναλτι δεξιότητας». Χωρίς τύχη: ίδιο σουτ, ίδιο αποτέλεσμα.
///
/// ΠΡΟΣΟΧΗ: οι ίδιοι κανόνες υπάρχουν και στον server
/// (`functions/game_points.js`, `resolvePenaltyShot`), που ξαναϋπολογίζει
/// κάθε σουτ και δίνει τους πόντους. Κάθε αλλαγή γίνεται και στα δύο.
///
/// Συντεταγμένες: λογική σκηνή 360x480 (όσο η εικόνα του γηπέδου).
class PenaltyRules {
  static const double w = 360, h = 480;
  static const double goalL = 62, goalR = 298, goalT = 132, goalB = 211;
  static const double spotX = 179, spotY = 422;
  static const double keeperX = 180;
  static const double sweet = 0.72;
  static const int shots = 5;

  /// Ταχύτητα της μπάρας δύναμης (κύκλοι/δευτ.) στο σουτ [shot] (0..4).
  static double barSpeed(int shot) => 0.9 + shot * 0.22;

  /// Μισό πλάτος της πράσινης ζώνης στο σουτ [shot].
  static double halfWidth(int shot) => 0.11 - shot * 0.012;

  static double clampTargetX(double x) => x.clamp(goalL - 10, goalR + 10).toDouble();
  static double clampTargetY(double y) => y.clamp(goalT - 10, goalB - 6).toDouble();

  static ShotResult resolve(int shot, double tx, double ty, double p) {
    tx = clampTargetX(tx);
    ty = clampTargetY(ty);
    p = p.clamp(0.0, 1.0).toDouble();
    final hw = halfWidth(shot);
    final err = p - sweet;
    final perfect = err.abs() <= hw;
    final extra = math.max(0.0, err.abs() - hw);
    final side = (tx - keeperX) < 0 ? -1.0 : 1.0;
    final fx = tx + side * extra * 80;
    final fy = ty - err * (perfect ? 16 : 110);
    final v = 0.55 + 0.45 * p;
    final t = 0.52 / v;
    final height = ((fy - goalT) / (goalB - goalT)).clamp(0.0, 1.0).toDouble();
    final tk = height < 0.3 ? 0.72 : (height < 0.65 ? 0.88 : 1.0);
    final travel = math.max(0.0, t - 0.18) * 180 * tk;
    final reach = height < 0.3 ? 26.0 : (height < 0.65 ? 31.0 : 38.0);
    final kx = keeperX + (fx - keeperX).clamp(-travel, travel);
    final out = fx < goalL + 3 || fx > goalR - 3 || fy < goalT + 3;
    final post = !out && (fx < goalL + 8 || fx > goalR - 8 || fy < goalT + 8);
    final saved = !out && !post && (fx - kx).abs() <= reach;
    final goal = !out && !post && !saved;
    return ShotResult(
      fx: fx, fy: fy, flightTime: t, keeperX: kx, height: height, side: side,
      goal: goal, saved: saved, out: out, post: post, perfect: perfect,
    );
  }

  /// Πόντοι για τον γύρο των 5 σουτ.
  static int pointsFor(int goals) => goals >= 4 ? 3 : goals >= 2 ? 2 : goals >= 1 ? 1 : 0;
}

class ShotResult {
  final double fx, fy, flightTime, keeperX, height, side;
  final bool goal, saved, out, post, perfect;
  const ShotResult({
    required this.fx, required this.fy, required this.flightTime, required this.keeperX,
    required this.height, required this.side, required this.goal, required this.saved,
    required this.out, required this.post, required this.perfect,
  });
}

/// Ένα σουτ όπως το στέλνουμε στον server.
class ShotInput {
  final double tx, ty, p;
  const ShotInput(this.tx, this.ty, this.p);
  Map<String, double> toJson() => {'tx': tx, 'ty': ty, 'p': p};
}

enum PenaltyPhase { aim, power, run, fly, after, end }

/// Κατάσταση και κίνηση της σκηνής (καλείται κάθε frame με [update]).
class PenaltyScene {
  static const double runTime = 0.75, afterTime = 1.6;

  PenaltyPhase phase = PenaltyPhase.aim;
  int shot = 0, goals = 0, perfect = 0;
  final List<bool?> results = List<bool?>.filled(PenaltyRules.shots, null);
  final List<ShotInput> inputs = [];
  double clock = 0, timer = 0, power = 0, powerDir = 1;
  double? targetX, targetY;
  ShotResult? last;
  String message = '';

  // Μπάλα
  double ballX = PenaltyRules.spotX, ballY = PenaltyRules.spotY, ballR = 10, spin = 0, ballAlpha = 1;
  double shadowX = PenaltyRules.spotX, shadowY = PenaltyRules.spotY + 2, vx = 0, vy = 0;
  final List<List<double>> trail = [];
  // Τερματοφύλακας
  double kx = PenaltyRules.keeperX, kLift = 0, kStretch = 0, kDir = 0;
  // Εκτελεστής
  double shX = 108, shY = 480, run = 0;
  // Δίχτυ / εφέ
  double netX = 0, netY = 0, netAmp = 0, netT = 0, shake = 0, flash = 0;

  /// Επιστρέφει γεγονότα ήχου που συνέβησαν σε αυτό το frame.
  final List<String> events = [];

  void _resetActors() {
    ballX = PenaltyRules.spotX; ballY = PenaltyRules.spotY; ballR = 10; spin = 0; ballAlpha = 1;
    shadowX = PenaltyRules.spotX; shadowY = PenaltyRules.spotY + 2; trail.clear();
    kx = PenaltyRules.keeperX; kLift = 0; kStretch = 0; kDir = 0;
    shX = 108; shY = 480; run = 0; netAmp = 0;
    targetX = null; targetY = null; message = '';
  }

  bool aim(double x, double y) {
    if (phase != PenaltyPhase.aim) return false;
    if (y > PenaltyRules.goalB + 40 || y < PenaltyRules.goalT - 30) return false;
    targetX = PenaltyRules.clampTargetX(x);
    targetY = PenaltyRules.clampTargetY(y);
    phase = PenaltyPhase.power;
    power = 0;
    powerDir = 1;
    return true;
  }

  void shoot() {
    if (phase != PenaltyPhase.power || targetX == null) return;
    inputs.add(ShotInput(targetX!, targetY!, power));
    last = PenaltyRules.resolve(shot, targetX!, targetY!, power);
    if (last!.perfect) perfect++;
    phase = PenaltyPhase.run;
    timer = 0;
    events.add('whistle');
  }

  double _ease(double t) => 1 - (1 - t) * (1 - t);
  double _lerp(double a, double b, double t) => a + (b - a) * t;

  void update(double dt) {
    clock += dt;
    final s = last;
    if (phase == PenaltyPhase.power) {
      power += powerDir * dt * PenaltyRules.barSpeed(shot);
      if (power >= 1) { power = 1; powerDir = -1; }
      if (power <= 0) { power = 0; powerDir = 1; }
    }
    if (phase == PenaltyPhase.run) {
      timer += dt;
      final t = (timer / runTime).clamp(0.0, 1.0);
      run = t;
      shX = _lerp(108, 131, _ease(t));
      shY = _lerp(480, 476, _ease(t));
      if (t >= 1) { phase = PenaltyPhase.fly; timer = 0; events.add('kick'); }
    }
    if (phase == PenaltyPhase.fly && s != null) {
      timer += dt;
      final t = (timer / s.flightTime).clamp(0.0, 1.0), e = _ease(t);
      final cx = (PenaltyRules.spotX + s.fx) / 2 + s.side * 14;
      final cy = math.min(PenaltyRules.spotY, s.fy) - 40 * (1 - s.height) - 10;
      trail.insert(0, [ballX, ballY, ballR]);
      if (trail.length > 6) trail.removeLast();
      ballX = (1 - e) * (1 - e) * PenaltyRules.spotX + 2 * (1 - e) * e * cx + e * e * s.fx;
      ballY = (1 - e) * (1 - e) * PenaltyRules.spotY + 2 * (1 - e) * e * cy + e * e * s.fy;
      ballR = _lerp(10, 4.2, e);
      spin += dt * (18 + 12 * power);
      shadowX = _lerp(PenaltyRules.spotX, s.fx, e);
      shadowY = _lerp(PenaltyRules.spotY + 2, PenaltyRules.goalB + 2, e);
      final kt = ((timer - 0.14) / math.max(0.15, s.flightTime - 0.14)).clamp(0.0, 1.0);
      final ke = _ease(kt), moved = s.keeperX - PenaltyRules.keeperX;
      kx = PenaltyRules.keeperX + moved * ke;
      kDir = moved == 0 ? 0 : moved.sign;
      kStretch = moved.abs() > 14 ? ke : ke * 0.4;
      kLift = (1 - s.height) * 34 * ke * (moved.abs() > 14 ? 1 : 1.3);
      if (t >= 1) {
        phase = PenaltyPhase.after;
        timer = 0;
        trail.clear();
        if (s.goal) {
          netX = s.fx; netY = s.fy; netAmp = 9; netT = 0; vx = 0; vy = 0;
        } else if (s.saved) {
          vx = s.side * 150; vy = 70;
        } else if (s.post) {
          vx = -s.side * 40; vy = 150;
        } else {
          vx = s.side * 60; vy = -120;
        }
        results[shot] = s.goal;
        if (s.goal) { goals++; shake = 1; flash = 1; }
        message = s.goal ? 'ΓΚΟΛ!' : s.saved ? 'Απόκρουση!' : s.post ? 'Δοκάρι!' : 'Άουτ!';
        events.add(s.goal ? 'goal' : s.saved ? 'save' : s.post ? 'post' : 'out');
      }
    }
    if (phase == PenaltyPhase.after && s != null) {
      timer += dt;
      if (s.goal) {
        ballY = math.min(PenaltyRules.goalB - 5, ballY + dt * 90 * (timer * 3).clamp(0.0, 1.0));
        ballR = math.max(4.0, ballR - dt * 1.2);
        spin += dt * 4;
      } else {
        ballX += vx * dt;
        ballY += vy * dt;
        vy += (s.saved || s.post ? 260 : -20) * dt;
        ballR += dt * (s.out ? -1.5 : 6);
        spin += dt * 14;
        if (s.out) ballAlpha = math.max(0.0, 1 - timer * 1.4);
        shadowX = ballX;
        shadowY = math.max(shadowY, PenaltyRules.goalB + 2);
      }
      kLift = math.max(0.0, kLift - dt * 120);
      if (timer > afterTime) {
        shot++;
        if (shot >= PenaltyRules.shots) {
          phase = PenaltyPhase.end;
          events.add('end');
        } else {
          _resetActors();
          phase = PenaltyPhase.aim;
        }
      }
    }
    if (netAmp > 0) {
      netT += dt;
      netAmp *= math.pow(0.12, dt);
      if (netAmp < 0.2) netAmp = 0;
    }
    shake = math.max(0.0, shake - dt * 2.5);
    flash = math.max(0.0, flash - dt * 1.2);
  }
}
