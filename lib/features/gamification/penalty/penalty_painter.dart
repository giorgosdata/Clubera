import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';

import 'penalty_engine.dart';

/// Ζωγραφίζει τη σκηνή του πέναλτι (λογικό μέγεθος 360x480).
class PenaltyPainter extends CustomPainter {
  final PenaltyScene scene;
  final Map<String, ui.Image> images;

  PenaltyPainter(this.scene, this.images, {super.repaint});

  static const _w = PenaltyRules.w, _h = PenaltyRules.h;
  static final List<List<double>> _ico = () {
    const p = 1.618;
    const v = [
      [0.0, 1.0, p], [0.0, -1.0, p], [0.0, 1.0, -p], [0.0, -1.0, -p],
      [1.0, p, 0.0], [-1.0, p, 0.0], [1.0, -p, 0.0], [-1.0, -p, 0.0],
      [p, 0.0, 1.0], [-p, 0.0, 1.0], [p, 0.0, -1.0], [-p, 0.0, -1.0],
    ];
    return v.map((e) {
      final l = math.sqrt(e[0] * e[0] + e[1] * e[1] + e[2] * e[2]);
      return [e[0] / l, e[1] / l, e[2] / l];
    }).toList();
  }();

  @override
  void paint(Canvas canvas, Size size) {
    final s = scene;
    canvas.save();
    canvas.clipRect(Offset.zero & size);
    canvas.scale(size.width / _w, size.height / _h);
    if (s.shake > 0) {
      canvas.translate(math.sin(s.clock * 60) * 3 * s.shake, math.cos(s.clock * 53) * 2 * s.shake);
    }
    _background(canvas);
    final goalBehind = s.phase == PenaltyPhase.after && (s.last?.goal ?? false);
    if (goalBehind) _ball(canvas);
    _keeper(canvas);
    _aim(canvas);
    final front = s.ballY > s.shY - 40;
    if (!goalBehind && !front) _ball(canvas);
    _shooter(canvas);
    if (!goalBehind && front) _ball(canvas);
    if (s.flash > 0) {
      canvas.drawRect(const Rect.fromLTWH(0, 0, _w, _h),
          Paint()..color = const Color(0xFFC6F432).withValues(alpha: s.flash * 0.18));
    }
    if (s.phase == PenaltyPhase.aim) _pill(canvas, 'Πάτα στην εστία για να στοχεύσεις');
    if (s.phase == PenaltyPhase.after && s.message.isNotEmpty) _bigText(canvas, s.message);
    canvas.restore();
  }

  void _background(Canvas c) {
    final bg = images['stadium'];
    if (bg == null) {
      c.drawRect(const Rect.fromLTWH(0, 0, _w, _h), Paint()..color = const Color(0xFF1D6B34));
      return;
    }
    final src = Rect.fromLTWH(0, 0, bg.width.toDouble(), bg.height.toDouble());
    const dst = Rect.fromLTWH(0, 0, _w, _h);
    c.drawImageRect(bg, src, dst, Paint()..filterQuality = FilterQuality.medium);
    // Το δίχτυ «φουσκώνει» στο σημείο του γκολ.
    final s = scene;
    if (s.netAmp > 0) {
      final k = bg.width / _w, r = 34.0;
      final z = 1 + s.netAmp * 0.012 * math.max(0.0, math.cos(s.netT * 9));
      c.save();
      c.clipPath(Path()..addOval(Rect.fromCircle(center: Offset(s.netX, s.netY), radius: r)));
      c.drawImageRect(
        bg,
        Rect.fromLTWH((s.netX - r / z) * k, (s.netY - r / z) * k, 2 * r / z * k, 2 * r / z * k),
        Rect.fromLTWH(s.netX - r, s.netY - r, 2 * r, 2 * r),
        Paint()..filterQuality = FilterQuality.medium,
      );
      c.restore();
    }
  }

  /// Ζωγραφίζει μια εικόνα πλάτους [w], με σημείο αγκύρωσης (ax, ay) στο (x, y).
  void _sprite(Canvas c, String name, double x, double y, double w, double ax, double ay,
      {bool flip = false, double rot = 0, double alpha = 1}) {
    final im = images[name];
    if (im == null || alpha <= 0) return;
    final h = w * im.height / im.width;
    c.save();
    c.translate(x, y);
    if (rot != 0) c.rotate(rot);
    if (flip) c.scale(-1, 1);
    c.drawImageRect(
      im,
      Rect.fromLTWH(0, 0, im.width.toDouble(), im.height.toDouble()),
      Rect.fromLTWH(-w * ax, -h * ay, w, h),
      Paint()
        ..filterQuality = FilterQuality.medium
        ..color = Colors.white.withValues(alpha: alpha.clamp(0.0, 1.0)),
    );
    c.restore();
  }

  void _shadow(Canvas c, double x, double y, double rx, double ry, double a) {
    c.drawOval(Rect.fromCenter(center: Offset(x, y), width: rx * 2, height: ry * 2),
        Paint()..color = Colors.black.withValues(alpha: a));
  }

  void _keeper(Canvas c) {
    final s = scene, r = s.last;
    final idle = s.phase == PenaltyPhase.aim || s.phase == PenaltyPhase.power || s.phase == PenaltyPhase.run;
    final bob = idle ? -(math.sin(s.clock * 5)).abs() * 2.2 : 0.0;
    final sway = idle ? math.sin(s.clock * 2.2) * 3 : 0.0;
    const ground = PenaltyRules.goalB + 2;
    final diving = !idle && s.kStretch > 0.12;
    final high = r != null && r.height < 0.55;
    final dir = s.kDir == 0 ? 1.0 : s.kDir;
    _shadow(c, s.kx + sway, ground, diving ? 34 : 20, 5, 0.3);
    if (!diving) {
      _sprite(c, 'keeper_ready', s.kx + sway, ground + bob - s.kLift * 0.6, 45, 0.5, 1);
      return;
    }
    final f = ((s.kStretch - 0.12) / 0.25).clamp(0.0, 1.0);
    if (f < 1) {
      _sprite(c, 'keeper_push', s.kx, ground - s.kLift * 0.3, 54, 0.4, 1, flip: dir < 0, alpha: 1 - f);
    }
    final lying = s.phase == PenaltyPhase.after && s.kLift == 0;
    double cy = high
        ? math.max(PenaltyRules.goalT + 26, _lerp(ground - 30, r!.fy + 18, 1 - (1 - s.kStretch) * (1 - s.kStretch)))
        : ground - 18;
    if (lying) cy = ground - 14;
    _sprite(c, (lying || !high) ? 'keeper_low' : 'keeper_high', s.kx - dir * 14, cy, 88, 0.5, 0.5,
        flip: dir < 0, rot: dir * ((high && !lying) ? -0.08 : 0.04), alpha: f);
  }

  void _shooter(Canvas c) {
    final s = scene, t = s.run, ph = t * math.pi * 5;
    _shadow(c, s.shX, s.shY, 26, 6, 0.32);
    if (s.phase == PenaltyPhase.aim || s.phase == PenaltyPhase.power) {
      _sprite(c, 'shooter_ready', s.shX, s.shY, 48, 0.5, 1);
      return;
    }
    if (s.phase == PenaltyPhase.run && t < 0.5) {
      _sprite(c, 'shooter_run', s.shX, s.shY - math.sin(ph).abs() * 4, 61, 0.45, 1, flip: math.sin(ph) < 0);
      return;
    }
    if (s.phase == PenaltyPhase.run && t < 0.86) {
      _sprite(c, 'shooter_windup', s.shX, s.shY, 102, 0.39, 1);
      return;
    }
    final follow = (s.phase == PenaltyPhase.fly && s.timer > 0.12) ||
        s.phase == PenaltyPhase.after || s.phase == PenaltyPhase.end;
    if (follow) {
      _sprite(c, 'shooter_follow', s.shX, s.shY, 100, 0.51, 1);
    } else {
      _sprite(c, 'shooter_kick', s.shX, s.shY, 98, 0.48, 1);
    }
  }

  void _ball(Canvas c) {
    final s = scene;
    final a = s.ballAlpha;
    if (a <= 0) return;
    _shadow(c, s.shadowX, s.shadowY, s.ballR * 1.1, s.ballR * 0.35, 0.29 * a);
    for (var i = 0; i < s.trail.length; i++) {
      final p = s.trail[i];
      c.drawCircle(Offset(p[0], p[1]), p[2] * 0.95,
          Paint()..color = Colors.white.withValues(alpha: (0.18 - i * 0.028).clamp(0.0, 1.0) * a));
    }
    final center = Offset(s.ballX, s.ballY);
    final r = s.ballR;
    c.drawCircle(
      center,
      r,
      Paint()
        ..shader = ui.Gradient.radial(
          Offset(s.ballX - r * 0.4, s.ballY - r * 0.45),
          r * 1.3,
          [Colors.white.withValues(alpha: a), const Color(0xFFE9EDF5).withValues(alpha: a), const Color(0xFF9AA6BD).withValues(alpha: a)],
          [0.0, 0.6, 1.0],
        ),
    );
    c.save();
    c.clipPath(Path()..addOval(Rect.fromCircle(center: center, radius: r)));
    final sp = s.spin, ca = math.cos(sp), sa = math.sin(sp), cb = math.cos(sp * 0.37), sb = math.sin(sp * 0.37);
    final paint = Paint()..color = const Color(0xFF1C2233).withValues(alpha: a);
    for (final v in _ico) {
      final y = v[1] * ca - v[2] * sa;
      var z = v[1] * sa + v[2] * ca;
      final x = v[0] * cb + z * sb;
      z = -v[0] * sb + z * cb;
      if (z < 0.05) continue;
      final px = s.ballX + x * r * 0.92, py = s.ballY + y * r * 0.92, rr = r * 0.36 * (0.45 + 0.55 * z);
      final path = Path();
      for (var i = 0; i < 5; i++) {
        final an = i * 1.2566 + sp * 0.5;
        final pt = Offset(px + math.cos(an) * rr, py + math.sin(an) * rr * (0.6 + 0.4 * z));
        if (i == 0) {
          path.moveTo(pt.dx, pt.dy);
        } else {
          path.lineTo(pt.dx, pt.dy);
        }
      }
      path.close();
      c.drawPath(path, paint);
    }
    c.restore();
  }

  void _aim(Canvas c) {
    final s = scene;
    final tx = s.targetX, ty = s.targetY;
    if (tx == null || ty == null || s.phase == PenaltyPhase.after || s.phase == PenaltyPhase.end) return;
    final pul = 1 + math.sin(s.clock * 6) * 0.08;
    final p = Paint()
      ..color = const Color(0xFFC6F432)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3;
    c.drawCircle(Offset(tx, ty), 10 * pul, p);
    for (final d in const [[-16.0, 0.0, -6.0, 0.0], [6.0, 0.0, 16.0, 0.0], [0.0, -16.0, 0.0, -6.0], [0.0, 6.0, 0.0, 16.0]]) {
      c.drawLine(Offset(tx + d[0], ty + d[1]), Offset(tx + d[2], ty + d[3]), p);
    }
  }

  void _pill(Canvas c, String text) {
    final tp = TextPainter(
      text: TextSpan(text: text, style: const TextStyle(color: Colors.white, fontSize: 14, fontWeight: FontWeight.w600)),
      textDirection: TextDirection.ltr,
    )..layout(maxWidth: _w - 20);
    final w = tp.width + 24;
    c.drawRRect(
      RRect.fromRectAndRadius(Rect.fromLTWH(_w / 2 - w / 2, 282, w, 28), const Radius.circular(14)),
      Paint()..color = const Color(0xD0061230),
    );
    tp.paint(c, Offset(_w / 2 - tp.width / 2, 296 - tp.height / 2));
  }

  void _bigText(Canvas c, String text) {
    final goal = scene.last?.goal ?? false;
    final style = TextStyle(fontSize: 48, fontWeight: FontWeight.w900, height: 1);
    final stroke = TextPainter(
      text: TextSpan(
        text: text,
        style: style.copyWith(
          foreground: Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = 7
            ..color = const Color(0xFF061230),
        ),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    final fill = TextPainter(
      text: TextSpan(text: text, style: style.copyWith(color: goal ? const Color(0xFFC6F432) : const Color(0xFFFFB0B0))),
      textDirection: TextDirection.ltr,
    )..layout();
    final o = Offset(_w / 2 - fill.width / 2, 290);
    stroke.paint(c, o);
    fill.paint(c, o);
  }

  double _lerp(double a, double b, double t) => a + (b - a) * t;

  @override
  bool shouldRepaint(covariant PenaltyPainter oldDelegate) => true;
}
