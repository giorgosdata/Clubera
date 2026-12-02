import 'package:cloud_functions/cloud_functions.dart';

/// Πόντοι που δεν προέρχονται από παιχνίδια. Τους γράφει μόνο ο server·
/// η εφαρμογή απλώς ζητάει και δείχνει το αποτέλεσμα.
class PointsService {
  static HttpsCallable _fn(String name) =>
      FirebaseFunctions.instance.httpsCallable(name);

  /// Πόντοι για ένα «πρώτο βήμα» (0 αν δόθηκαν ήδη).
  static Future<int> claimFirstStep(String key) async {
    final res = await _fn('claimFirstStep').call<Map<String, dynamic>>({'key': key});
    return (Map<String, dynamic>.from(res.data)['pointsWon'] as num?)?.toInt() ?? 0;
  }

  /// Καθημερινό μπόνους εισόδου. null αν δόθηκε ήδη σήμερα.
  static Future<Map<String, dynamic>?> dailyCheckIn() async {
    final res = await _fn('dailyCheckIn').call<Map<String, dynamic>>();
    final r = Map<String, dynamic>.from(res.data)['result'];
    return r == null ? null : Map<String, dynamic>.from(r as Map);
  }

  /// Εξαργύρωση ανταμοιβής· επιστρέφει τους πόντους που αφαιρέθηκαν.
  static Future<int> redeemReward(String rewardId) async {
    final res = await _fn('redeemReward').call<Map<String, dynamic>>({'rewardId': rewardId});
    return (Map<String, dynamic>.from(res.data)['pointsSpent'] as num?)?.toInt() ?? 0;
  }

  /// Κείμενο λάθους για τον φίλαθλο.
  static String errorText(Object e) {
    if (e is FirebaseFunctionsException) {
      return e.message ?? 'Δεν ολοκληρώθηκε. Δοκίμασε ξανά.';
    }
    return 'Δεν ολοκληρώθηκε. Έλεγξε τη σύνδεσή σου.';
  }
}
