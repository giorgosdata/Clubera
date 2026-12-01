import 'package:cloud_functions/cloud_functions.dart';

/// Στέλνει στον server τι έπαιξε ο φίλαθλος. Ο server ελέγχει το ημερήσιο
/// όριο, υπολογίζει τους πόντους και τους γράφει (με καταγραφή αιτίας).
/// Η εφαρμογή δεν γράφει ποτέ η ίδια πόντους παιχνιδιών.
class GameSubmitResult {
  final int pointsWon;
  const GameSubmitResult(this.pointsWon);
}

Future<GameSubmitResult> submitGamePlay(
  String gameId,
  Map<String, dynamic> payload,
) async {
  final res = await FirebaseFunctions.instance
      .httpsCallable('submitGamePlay')
      .call<Map<String, dynamic>>({'gameId': gameId, ...payload});
  final data = Map<String, dynamic>.from(res.data);
  return GameSubmitResult((data['pointsWon'] as num?)?.toInt() ?? 0);
}

/// Κείμενο λάθους για τον φίλαθλο.
String gameSubmitError(Object e) {
  if (e is FirebaseFunctionsException) {
    return e.message ?? 'Δεν αποθηκεύτηκε. Δοκίμασε ξανά.';
  }
  return 'Δεν αποθηκεύτηκε. Έλεγξε τη σύνδεσή σου.';
}
