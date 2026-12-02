import 'dart:math' as math;

/// Κανόνες του «Φάουλ δεξιότητας». Χωρίς τύχη: ίδιο σουτ, ίδιο αποτέλεσμα.
///
/// ΠΡΟΣΟΧΗ: οι ίδιοι κανόνες υπάρχουν και στον server
/// (`functions/game_points.js`, `resolveFreekickShot`), που ξαναϋπολογίζει
/// κάθε σουτ και δίνει τους πόντους. Κάθε αλλαγή γίνεται και στα δύο.
///
/// Συντεταγμένες: λογική σκηνή 360x480 (όσο η εικόνα stadium_fk).
/// Το φάουλ εκτελείται έξω από την περιοχή· το τείχος καλύπτει την αριστερή
/// πλευρά της εστίας και ο τερματοφύλακας στέκεται δεξιά.
class FreekickRules {
  static const double w = 360, h = 480;
  static const double goalL = 117, goalR = 243, goalT = 157, goalB = 200;
  static const double spotX = 179, spotY = 422;
  static const double keeperX = 200, goalCenter = 180;
  static const double wallL = 131, wallR = 189, wallY = 268, wallW = 58;
  /// Σε ποιο κλάσμα της διαδρομής βρίσκεται το τείχος.
  static const double wallAt = 0.62;
  /// Πόσο ανοίγει η μπάλα με το φάλτσο στο ύψος του τείχους.
  static const double bend = 50;
  static const double sweet = 0.72;
  static const int shots = 5;

  static double barSpeed(int shot) => 1.3 + shot * 0.25;
  static double halfWidth(int shot) => 0.1 - shot * 0.011;

  static double clampTargetX(double x) => x.clamp(goalL - 6, goalR + 6).toDouble();
  static double clampTargetY(double y) => y.clamp(goalT - 6, goalB - 3).toDouble();

  /// [c]: φάλτσο −1 (αριστερά), 0 (ίσια), 1 (δεξιά).
  static FreekickResult resolve(int shot, double tx, double ty, double p, int c) {
    tx = clampTargetX(tx);
    ty = clampTargetY(ty);
    p = p.clamp(0.0, 1.0).toDouble();
    c = c < -1 ? -1 : (c > 1 ? 1 : c);
    final hw = halfWidth(shot);
    final err = p - sweet;
    final perfect = err.abs() <= hw;
    final extra = math.max(0.0, err.abs() - hw);
    final side = (tx - goalCenter) < 0 ? -1.0 : 1.0;
    final fx = tx + side * extra * 43;
    final fy = ty - err * (perfect ? 9 : 60);
    final v = 0.55 + 0.45 * p;
    final t = 0.9 / v * (c != 0 ? 0.85 : 1.0);
    final height = ((fy - goalT) / (goalB - goalT)).clamp(0.0, 1.0).toDouble();
    final xw = spotX + (fx - spotX) * wallAt - c * bend;
    final behind = xw > wallL - 6 && xw < wallR + 6;
    final wall = behind && (err < -hw || height >= 0.5);
    final react = behind ? 0.32 : (c != 0 ? 0.24 : 0.18);
    final tk = height < 0.3 ? 0.72 : (height < 0.65 ? 0.88 : 1.0);
    final travel = math.max(0.0, t - react) * 80 * tk;
    final reach = height < 0.3 ? 13.0 : (height < 0.65 ? 15.0 : 16.0);
    final kx = keeperX + (fx - keeperX).clamp(-travel, travel);
    final out = !wall && (fx < goalL + 2 || fx > goalR - 2 || fy < goalT + 2);
    final post = !wall && !out && (fx < goalL + 4 || fx > goalR - 4 || fy < goalT + 4);
    final saved = !wall && !out && !post && (fx - kx).abs() <= reach;
    final goal = !wall && !out && !post && !saved;
    return FreekickResult(
      fx: fx, fy: fy, flightTime: t, keeperX: kx, height: height, side: side, curl: c,
      behindWall: behind, wall: wall, goal: goal, saved: saved, out: out, post: post, perfect: perfect,
    );
  }

  static int pointsFor(int goals) => goals >= 4 ? 3 : goals >= 2 ? 2 : goals >= 1 ? 1 : 0;
}

class FreekickResult {
  final double fx, fy, flightTime, keeperX, height, side;
  final int curl;
  final bool behindWall, wall, goal, saved, out, post, perfect;
  const FreekickResult({
    required this.fx, required this.fy, required this.flightTime, required this.keeperX,
    required this.height, required this.side, required this.curl, required this.behindWall,
    required this.wall, required this.goal, required this.saved, required this.out,
    required this.post, required this.perfect,
  });
}

class FreekickInput {
  final double tx, ty, p;
  final int c;
  const FreekickInput(this.tx, this.ty, this.p, this.c);
  Map<String, num> toJson() => {'tx': tx, 'ty': ty, 'p': p, 'c': c};
}

typedef _R = FreekickRules;

enum FreekickPhase { aim, curl, power, run, fly, after, end }

/// Κατάσταση και κίνηση της σκηνής (καλείται κάθε frame με [update]).
class FreekickScene {
  static const double runTime = 0.75, afterTime = 1.6;
  FreekickPhase phase = FreekickPhase.aim;
  int shot = 0, goals = 0, perfect = 0, curl = 0;
  final List<bool?> results = List<bool?>.filled(FreekickRules.shots, null);
  final List<FreekickInput> inputs = [];
  double clock = 0, timer = 0, power = 0, powerDir = 1;
  double? targetX, targetY;
  FreekickResult? last;
  String message = '';

  double ballX = _R.spotX, ballY = _R.spotY, ballR = 10, spin = 0, ballAlpha = 1;
  double shadowX = _R.spotX, shadowY = _R.spotY + 2, vx = 0, vy = 0;
  bool beyondWall = false;
  final List<List<double>> trail = [];
  double kx = _R.keeperX, kLift = 0, kStretch = 0, kDir = 0;
  double shX = 108, shY = 480, run = 0;
  double wallJump = 0;
  double netX = 0, netY = 0, netAmp = 0, netT = 0, shake = 0, flash = 0;

  final List<String> events = [];

  void _resetActors() {
    ballX = _R.spotX; ballY = _R.spotY; ballR = 10; spin = 0; ballAlpha = 1;
    shadowX = _R.spotX; shadowY = _R.spotY + 2; trail.clear(); beyondWall = false;
    kx = _R.keeperX; kLift = 0; kStretch = 0; kDir = 0;
    shX = 108; shY = 480; run = 0; netAmp = 0; wallJump = 0;
    targetX = null; targetY = null; message = ''; curl = 0;
  }

  bool aim(double x, double y) {
    if (phase != FreekickPhase.aim) return false;
    if (y > _R.goalB + 30 || y < _R.goalT - 24) return false;
    targetX = _R.clampTargetX(x);
    targetY = _R.clampTargetY(y);
    phase = FreekickPhase.curl;
    return true;
  }

  void chooseCurl(int c) {
    if (phase != FreekickPhase.curl) return;
    curl = c < -1 ? -1 : (c > 1 ? 1 : c);
    phase = FreekickPhase.power;
    power = 0;
    powerDir = 1;
  }

  void shoot() {
    if (phase != FreekickPhase.power || targetX == null) return;
    inputs.add(FreekickInput(targetX!, targetY!, power, curl));
    last = _R.resolve(shot, targetX!, targetY!, power, curl);
    if (last!.perfect) perfect++;
    phase = FreekickPhase.run;
    timer = 0;
    events.add('whistle');
  }

  double _ease(double t) => 1 - (1 - t) * (1 - t);
  double _lerp(double a, double b, double t) => a + (b - a) * t;

  void update(double dt) {
    clock += dt;
    final s = last;
    if (phase == FreekickPhase.power) {
      power += powerDir * dt * _R.barSpeed(shot);
      if (power >= 1) { power = 1; powerDir = -1; }
      if (power <= 0) { power = 0; powerDir = 1; }
    }
    if (phase == FreekickPhase.run) {
      timer += dt;
      final t = (timer / runTime).clamp(0.0, 1.0);
      run = t;
      shX = _lerp(108, 131, _ease(t));
      shY = _lerp(480, 476, _ease(t));
      if (t >= 1) { phase = FreekickPhase.fly; timer = 0; events.add('kick'); }
    }
    if (phase == FreekickPhase.fly && s != null) {
      timer += dt;
      wallJump = (timer / 0.25).clamp(0.0, 1.0);
      final tEnd = s.wall ? 1 - math.sqrt(1 - _R.wallAt) : 1.0;
      final t = (timer / s.flightTime).clamp(0.0, tEnd), e = _ease(t);
      final cx = (_R.spotX + s.fx) / 2;
      final cy = math.min(_R.spotY, s.fy) - 55 * (1 - s.height) - 35;
      trail.insert(0, [ballX, ballY, ballR]);
      if (trail.length > 6) trail.removeLast();
      ballX = (1 - e) * (1 - e) * _R.spotX + 2 * (1 - e) * e * cx + e * e * s.fx -
          s.curl * _R.bend * 1.03 * math.sin(math.pi * e);
      ballY = (1 - e) * (1 - e) * _R.spotY + 2 * (1 - e) * e * cy + e * e * s.fy;
      beyondWall = e > _R.wallAt + 0.02;
      ballR = _lerp(10, 2.6, e);
      spin += dt * (18 + 12 * power);
      shadowX = _lerp(_R.spotX, s.fx, e);
      shadowY = _lerp(_R.spotY + 2, _R.goalB + 2, e);
      final kd = s.behindWall ? 0.3 : 0.14;
      final kt = s.wall ? 0.0 : ((timer - kd) / math.max(0.15, s.flightTime - kd)).clamp(0.0, 1.0);
      final ke = _ease(kt), moved = s.keeperX - _R.keeperX;
      kx = _R.keeperX + moved * ke;
      kDir = moved == 0 ? 0 : moved.sign;
      kStretch = moved.abs() > 8 ? ke : ke * 0.4;
      kLift = (1 - s.height) * 18 * ke * (moved.abs() > 8 ? 1 : 1.3);
      if (t >= tEnd) {
        phase = FreekickPhase.after;
        timer = 0;
        trail.clear();
        if (s.wall) {
          vx = ballX - _R.wallL > (_R.wallR - _R.wallL) / 2 ? 70.0 : -70.0;
          vy = 170;
        } else if (s.goal) {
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
        message = s.goal ? 'ΓΚΟΛ!' : s.wall ? 'Τείχος!' : s.saved ? 'Απόκρουση!' : s.post ? 'Δοκάρι!' : 'Άουτ!';
        events.add(s.goal ? 'goal' : (s.wall || s.saved) ? 'save' : s.post ? 'post' : 'out');
      }
    }
    if (phase == FreekickPhase.after && s != null) {
      timer += dt;
      if (s.goal) {
        ballY = math.min(_R.goalB - 3, ballY + dt * 90 * (timer * 3).clamp(0.0, 1.0));
        ballR = math.max(2.4, ballR - dt * 0.6);
        spin += dt * 4;
      } else {
        ballX += vx * dt;
        ballY += vy * dt;
        vy += (s.saved || s.post || s.wall ? 260 : -20) * dt;
        ballR += dt * (s.out ? -1.5 : 6);
        spin += dt * 14;
        if (s.out) ballAlpha = math.max(0.0, 1 - timer * 1.4);
        shadowX = ballX;
        shadowY = math.max(shadowY, _R.goalB + 2);
      }
      wallJump = math.max(0.0, wallJump - dt * 2);
      kLift = math.max(0.0, kLift - dt * 120);
      if (timer > afterTime) {
        shot++;
        if (shot >= _R.shots) {
          phase = FreekickPhase.end;
          events.add('end');
        } else {
          _resetActors();
          phase = FreekickPhase.aim;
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
