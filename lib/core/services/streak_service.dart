import 'package:flutter/foundation.dart';
import '../providers/app_provider.dart';
import 'points_service.dart';

class StreakResult {
  final int newStreak;
  final int bonusPoints;
  final bool isNewStreak;
  const StreakResult({
    required this.newStreak,
    required this.bonusPoints,
    required this.isNewStreak,
  });
}

class StreakService {
  /// Call once per app open. Returns a StreakResult if the server awarded
  /// today's login bonus, or null if it was already given today.
  /// Ο server υπολογίζει σερί και πόντους (dailyCheckIn).
  static Future<StreakResult?> check(AppProvider provider) async {
    final user = provider.user;
    if (user == null) return null;
    try {
      final r = await PointsService.dailyCheckIn();
      if (r == null) return null;
      final newStreak = (r['newStreak'] as num?)?.toInt() ?? 1;
      final bonus = (r['bonusPoints'] as num?)?.toInt() ?? 0;
      provider.updateUser(user.copyWith(
        streak: newStreak,
        points: user.points + bonus,
      ));
      return StreakResult(
        newStreak: newStreak,
        bonusPoints: bonus,
        isNewStreak: r['isNewStreak'] == true,
      );
    } catch (e) {
      debugPrint('StreakService error: $e');
      return null;
    }
  }
}
