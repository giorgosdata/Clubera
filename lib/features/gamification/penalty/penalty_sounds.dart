import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/foundation.dart';

/// Ήχοι του πέναλτι: κερκίδα, σφύριγμα, σουτ, «ΓΚΟΛ!», απόκρουση, δοκάρι, άουτ.
/// Κάθε λάθος ήχου αγνοείται: το παιχνίδι συνεχίζει και χωρίς ήχο.
class PenaltySounds {
  static const _dir = 'games/penalty/';
  final AudioPlayer _crowd = AudioPlayer();
  bool muted = false;
  bool _crowdStarted = false;

  Future<void> startCrowd() async {
    if (muted || _crowdStarted) return;
    _crowdStarted = true;
    try {
      await _crowd.setReleaseMode(ReleaseMode.loop);
      await _crowd.play(AssetSource('${_dir}crowd.mp3'), volume: 0.35);
    } catch (e) {
      _crowdStarted = false;
      debugPrint('PenaltySounds: crowd error: $e');
    }
  }

  Future<void> play(String name, {double volume = 1}) async {
    if (muted) return;
    try {
      final p = AudioPlayer();
      p.onPlayerComplete.listen((_) => p.dispose());
      await p.play(AssetSource('$_dir$name.mp3'), volume: volume);
    } catch (e) {
      debugPrint('PenaltySounds: $name error: $e');
    }
  }

  Future<void> setMuted(bool value) async {
    muted = value;
    try {
      if (value) {
        await _crowd.pause();
      } else if (_crowdStarted) {
        await _crowd.resume();
      } else {
        await startCrowd();
      }
    } catch (_) {}
  }

  void dispose() {
    try {
      _crowd.dispose();
    } catch (_) {}
  }
}
