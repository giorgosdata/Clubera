import 'dart:ui' as ui;

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../../core/providers/app_provider.dart';
import '../../../core/theme/app_theme.dart';
import '../../../models/game_model.dart';
import '../data/game_submit.dart';
import '../freekick/freekick_engine.dart';
import '../freekick/freekick_painter.dart';
import '../penalty/penalty_sounds.dart';

/// Φάουλ δεξιότητας: 5 φάουλ έξω από την περιοχή. Ο φίλαθλος στοχεύει,
/// διαλέγει φάλτσο και σταματά τη μπάρα δύναμης στο πράσινο. Χωρίς τύχη.
/// Ο server ξαναϋπολογίζει κάθε σουτ και δίνει τους πόντους (1–3 ανά γύρο).
class FreekickPlayScreen extends StatefulWidget {
  final GameModel game;
  const FreekickPlayScreen({super.key, required this.game});

  @override
  State<FreekickPlayScreen> createState() => _FreekickPlayScreenState();
}

class _FreekickPlayScreenState extends State<FreekickPlayScreen> with SingleTickerProviderStateMixin {
  static const _imageNames = [
    'stadium_fk', 'wall_stand', 'wall_jump', 'keeper_ready', 'keeper_push', 'keeper_high', 'keeper_low',
    'shooter_ready', 'shooter_run', 'shooter_windup', 'shooter_kick', 'shooter_follow',
  ];

  final FreekickScene _scene = FreekickScene();
  final PenaltySounds _sounds = PenaltySounds();
  final ValueNotifier<int> _frame = ValueNotifier<int>(0);
  final Map<String, ui.Image> _images = {};
  late final Ticker _ticker;
  Duration _last = Duration.zero;

  bool _checking = true;
  bool _canPlay = false;
  bool _loading = true;
  String? _limitMessage;
  bool _submitting = false;
  bool _submitted = false;
  int _pointsWon = 0;
  String? _submitError;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_tick);
    Future.microtask(_checkLimit);
    _loadImages();
  }

  @override
  void dispose() {
    _ticker.dispose();
    _sounds.dispose();
    _frame.dispose();
    super.dispose();
  }

  Future<void> _loadImages() async {
    for (final n in _imageNames) {
      try {
        final data = await rootBundle.load('assets/games/penalty/$n.webp');
        final codec = await ui.instantiateImageCodec(data.buffer.asUint8List());
        final frame = await codec.getNextFrame();
        _images[n] = frame.image;
      } catch (e) {
        debugPrint('Freekick: image $n failed: $e');
      }
    }
    if (!mounted) return;
    setState(() => _loading = false);
    _ticker.start();
  }

  Future<void> _checkLimit() async {
    final user = context.read<AppProvider>().user;
    if (user == null) {
      if (!mounted) return;
      setState(() {
        _checking = false;
        _canPlay = false;
        _limitMessage = 'Συνδέσου για να παίξεις.';
      });
      return;
    }
    final now = DateTime.now().toUtc();
    final startOfDay = DateTime.utc(now.year, now.month, now.day);
    try {
      final snap = await FirebaseFirestore.instance
          .collection('game_plays')
          .where('userId', isEqualTo: user.uid)
          .where('gameId', isEqualTo: widget.game.id)
          .where('playedAt', isGreaterThanOrEqualTo: Timestamp.fromDate(startOfDay))
          .get();
      if (!mounted) return;
      final played = snap.docs.length;
      setState(() {
        _checking = false;
        _canPlay = played < widget.game.dailyLimit;
        _limitMessage = _canPlay
            ? null
            : 'Έφτασες το ημερήσιο όριο (${widget.game.dailyLimit}/μέρα). Δοκίμασε αύριο!';
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _checking = false;
        _canPlay = false;
        _limitMessage = 'Δεν μπόρεσα να ελέγξω το όριο. Δοκίμασε ξανά.';
      });
    }
  }

  void _tick(Duration elapsed) {
    final dt = ((elapsed - _last).inMicroseconds / 1e6).clamp(0.0, 0.05);
    _last = elapsed;
    final before = _scene.phase;
    _scene.update(dt);
    for (final e in _scene.events) {
      _onEvent(e);
    }
    _scene.events.clear();
    _frame.value++;
    if (before != _scene.phase && mounted) setState(() {});
  }

  void _onEvent(String e) {
    switch (e) {
      case 'whistle':
        _sounds.play('whistle', volume: 0.7);
      case 'kick':
        _sounds.play('kick');
      case 'goal':
        HapticFeedback.heavyImpact();
        _sounds.play('goal');
      case 'wall':
      case 'save':
        HapticFeedback.lightImpact();
        _sounds.play('save', volume: 0.8);
      case 'post':
        HapticFeedback.mediumImpact();
        _sounds.play('post', volume: 0.8);
      case 'out':
        _sounds.play('out', volume: 0.8);
      case 'end':
        _submit();
    }
  }

  void _onTapScene(TapDownDetails d, Size size) {
    if (!_canPlay || _loading) return;
    _sounds.startCrowd();
    if (_scene.phase == FreekickPhase.power) {
      _scene.shoot();
      return;
    }
    final x = d.localPosition.dx * FreekickRules.w / size.width;
    final y = d.localPosition.dy * FreekickRules.h / size.height;
    if (_scene.aim(x, y)) setState(() {});
  }

  void _onShootButton() {
    _sounds.startCrowd();
    _scene.shoot();
  }

  Future<void> _submit() async {
    if (_submitting || _submitted) return;
    final provider = context.read<AppProvider>();
    final user = provider.user;
    if (user == null) return;
    setState(() {
      _submitting = true;
      _submitError = null;
    });
    try {
      final res = await submitGamePlay(widget.game.id, {
        'shots': _scene.inputs.map((s) => s.toJson()).toList(),
      });
      if (!mounted) return;
      setState(() {
        _pointsWon = res.pointsWon;
        _submitted = true;
        _submitting = false;
        _canPlay = false;
      });
      if (res.pointsWon > 0) {
        provider.updateUser(user.copyWith(points: user.points + res.pointsWon));
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _submitError = gameSubmitError(e);
      });
    }
  }

  String get _stepText {
    switch (_scene.phase) {
      case FreekickPhase.aim:
        return 'Πάτα μέσα στην εστία, εκεί που θέλεις να πάει η μπάλα';
      case FreekickPhase.curl:
        return 'Διάλεξε φάλτσο: ίσια ή να στρίψει γύρω από το τείχος';
      case FreekickPhase.power:
        return 'Πάτα «ΣΟΥΤ!» όταν η λευκή γραμμή είναι στο πράσινο';
      case FreekickPhase.end:
        return 'Τέλος!';
      default:
        return _scene.message.isEmpty ? '⚽' : _scene.message;
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      appBar: AppBar(
        title: Text(widget.game.title),
        backgroundColor: Colors.transparent,
        actions: [
          IconButton(
            tooltip: _sounds.muted ? 'Άνοιγμα ήχου' : 'Κλείσιμο ήχου',
            icon: Icon(_sounds.muted ? Icons.volume_off : Icons.volume_up),
            onPressed: () async {
              await _sounds.setMuted(!_sounds.muted);
              if (mounted) setState(() {});
            },
          ),
        ],
      ),
      body: (_checking || _loading)
          ? const Center(child: CircularProgressIndicator())
          : SafeArea(
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 480),
                  child: ListView(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
                    children: [
                      if (_limitMessage != null && _scene.phase != FreekickPhase.end)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 10),
                          child: Text(
                            _limitMessage!,
                            textAlign: TextAlign.center,
                            style: const TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w600),
                          ),
                        ),
                      _hud(),
                      const SizedBox(height: 8),
                      _step(),
                      const SizedBox(height: 10),
                      _sceneView(),
                      const SizedBox(height: 12),
                      if (_scene.phase != FreekickPhase.end) ...[
                        if (_scene.phase == FreekickPhase.curl) ...[_curlButtons(), const SizedBox(height: 12)],
                        _powerBar(),
                        const SizedBox(height: 12),
                        SizedBox(
                          height: 60,
                          child: ElevatedButton(
                            style: ElevatedButton.styleFrom(
                              backgroundColor: AppTheme.accent,
                              foregroundColor: AppTheme.surface,
                              disabledBackgroundColor: AppTheme.accent.withValues(alpha: 0.3),
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                              textStyle: const TextStyle(fontSize: 22, fontWeight: FontWeight.w900),
                            ),
                            onPressed: _canPlay && _scene.phase == FreekickPhase.power ? _onShootButton : null,
                            child: const Text('ΣΟΥΤ!'),
                          ),
                        ),
                        const SizedBox(height: 12),
                        const Text(
                          'Συμβουλή: πίσω από το τείχος ο τερματοφύλακας βλέπει τη μπάλα αργά. Ψηλά πάνω από το τείχος θέλει τέλειο χρονισμό· χαμηλά, μόνο με φάλτσο γύρω του.',
                          style: TextStyle(color: AppTheme.textSecondary, fontSize: 14),
                        ),
                      ] else
                        _resultCard(),
                    ],
                  ),
                ),
              ),
            ),
    );
  }

  Widget _hud() {
    return Row(
      children: [
        for (var i = 0; i < FreekickRules.shots; i++)
          Container(
            margin: const EdgeInsets.only(right: 8),
            width: 18,
            height: 18,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: _scene.results[i] == true
                  ? const Color(0xFF3DDC84)
                  : _scene.results[i] == false
                      ? const Color(0xFFFF6B6B)
                      : Colors.transparent,
              border: Border.all(
                width: 2,
                color: i == _scene.shot && _scene.phase != FreekickPhase.end
                    ? AppTheme.accent
                    : _scene.results[i] == null
                        ? const Color(0xFF4A63A8)
                        : Colors.transparent,
              ),
            ),
          ),
        const Spacer(),
        Text(
          '${_scene.goals} γκολ',
          style: const TextStyle(color: Colors.white, fontSize: 24, fontWeight: FontWeight.w900),
        ),
      ],
    );
  }

  Widget _step() {
    final n = _scene.phase == FreekickPhase.aim ? '1' : _scene.phase == FreekickPhase.curl ? '2' : _scene.phase == FreekickPhase.power ? '3' : '⚽';
    return Container(
      constraints: const BoxConstraints(minHeight: 56),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(color: const Color(0xFF0E2A73), borderRadius: BorderRadius.circular(14)),
      child: Row(
        children: [
          Container(
            width: 32,
            height: 32,
            alignment: Alignment.center,
            decoration: const BoxDecoration(color: AppTheme.accent, shape: BoxShape.circle),
            child: Text(n, style: const TextStyle(color: AppTheme.surface, fontWeight: FontWeight.w900, fontSize: 16)),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              _stepText,
              style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w700),
            ),
          ),
        ],
      ),
    );
  }

  Widget _sceneView() {
    return AspectRatio(
      aspectRatio: FreekickRules.w / FreekickRules.h,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(18),
        child: LayoutBuilder(
          builder: (context, c) {
            final size = Size(c.maxWidth, c.maxHeight);
            return GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTapDown: (d) => _onTapScene(d, size),
              child: CustomPaint(
                size: size,
                painter: FreekickPainter(_scene, _images, repaint: _frame),
              ),
            );
          },
        ),
      ),
    );
  }

  Widget _curlButtons() {
    Widget b(String label, int c) => Expanded(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4),
            child: SizedBox(
              height: 58,
              child: OutlinedButton(
                style: OutlinedButton.styleFrom(
                  backgroundColor: const Color(0xFF0E2A73),
                  foregroundColor: Colors.white,
                  side: const BorderSide(color: AppTheme.accent, width: 2),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                  textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                ),
                onPressed: () {
                  _sounds.startCrowd();
                  _scene.chooseCurl(c);
                  setState(() {});
                },
                child: Text(label, textAlign: TextAlign.center),
              ),
            ),
          ),
        );
    return Row(children: [b('↶ Φάλτσο\nαριστερά', -1), b('Ίσια', 0), b('Φάλτσο\nδεξιά ↷', 1)]);
  }

  Widget _powerBar() {
    final hw = FreekickRules.halfWidth(_scene.shot);
    return Column(
      children: [
        SizedBox(
          height: 34,
          child: LayoutBuilder(
            builder: (context, c) {
              final w = c.maxWidth;
              return ClipRRect(
                borderRadius: BorderRadius.circular(17),
                child: Stack(
                  children: [
                    Container(
                      decoration: const BoxDecoration(
                        gradient: LinearGradient(
                          colors: [Color(0xFF24407E), Color(0xFF3A5AA8), Color(0xFFFF8A5C)],
                          stops: [0, 0.55, 1],
                        ),
                      ),
                    ),
                    Positioned(
                      left: (FreekickRules.sweet - hw) * w,
                      width: hw * 2 * w,
                      top: 0,
                      bottom: 0,
                      child: Container(color: const Color(0xFF3DDC84)),
                    ),
                    ValueListenableBuilder<int>(
                      valueListenable: _frame,
                      builder: (context, _, __) => Positioned(
                        left: (_scene.power * w - 3).clamp(0.0, w - 6),
                        width: 6,
                        top: 0,
                        bottom: 0,
                        child: Container(
                          decoration: BoxDecoration(
                            color: Colors.white,
                            borderRadius: BorderRadius.circular(3),
                            boxShadow: const [BoxShadow(color: Colors.white, blurRadius: 8)],
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              );
            },
          ),
        ),
        const SizedBox(height: 4),
        const Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text('Αδύναμο', style: TextStyle(color: AppTheme.textSecondary, fontSize: 13)),
            Text('Τέλειο', style: TextStyle(color: AppTheme.textSecondary, fontSize: 13)),
            Text('Πολύ δυνατό', style: TextStyle(color: AppTheme.textSecondary, fontSize: 13)),
          ],
        ),
      ],
    );
  }

  Widget _resultCard() {
    final g = _scene.goals;
    final title = g >= 4 ? 'Εξαιρετικός εκτελεστής!' : g >= 2 ? 'Καλή προσπάθεια!' : 'Συνέχισε την προπόνηση!';
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(color: const Color(0xFF0E2A73), borderRadius: BorderRadius.circular(18)),
      child: Column(
        children: [
          Text(title, style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w700)),
          const SizedBox(height: 6),
          Text('$g/5', style: const TextStyle(color: AppTheme.accent, fontSize: 52, fontWeight: FontWeight.w900, height: 1)),
          const SizedBox(height: 6),
          Text(
            'Τέλειος χρονισμός σε ${_scene.perfect} από 5 σουτ.',
            style: const TextStyle(color: Colors.white70, fontSize: 15),
          ),
          const SizedBox(height: 10),
          if (_submitting)
            const Padding(padding: EdgeInsets.all(8), child: CircularProgressIndicator())
          else if (_submitError != null) ...[
            Text(_submitError!, textAlign: TextAlign.center, style: const TextStyle(color: Color(0xFFFFB0B0))),
            TextButton(onPressed: _submit, child: const Text('Ξαναδοκίμασε')),
          ] else if (_submitted)
            Text(
              _pointsWon > 0 ? 'Κέρδισες $_pointsWon ${_pointsWon == 1 ? 'πόντο' : 'πόντους'}!' : 'Καλή προπόνηση! Την επόμενη φορά θα μπει.',
              textAlign: TextAlign.center,
              style: const TextStyle(color: AppTheme.accent, fontSize: 18, fontWeight: FontWeight.bold),
            ),
          const SizedBox(height: 14),
          SizedBox(
            width: double.infinity,
            height: 56,
            child: ElevatedButton(
              style: ElevatedButton.styleFrom(
                backgroundColor: AppTheme.accent,
                foregroundColor: AppTheme.surface,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                textStyle: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900),
              ),
              onPressed: () => Navigator.pop(context),
              child: const Text('Επιστροφή'),
            ),
          ),
        ],
      ),
    );
  }
}
