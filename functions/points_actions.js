// Κανόνες για πόντους που δεν προέρχονται από παιχνίδια: πρώτα βήματα,
// καθημερινό μπόνους εισόδου (σερί) και εξαργύρωση ανταμοιβών.
// Καθαρές συναρτήσεις, ώστε να ελέγχονται με τεστ· οι εγγραφές γίνονται
// στο index.js μέσα σε transaction.

// Πόντοι ανά «πρώτο βήμα» (μία φορά ανά λογαριασμό).
const FIRST_STEPS = { team: 10, penalty: 10 };

function streakBonus(streak) {
  if (streak >= 30) return 100;
  if (streak >= 14) return 50;
  if (streak >= 7) return 25;
  if (streak >= 3) return 15;
  return 10;
}

// Ημέρα σε ώρα Ελλάδας, ως "YYYY-MM-DD".
function athensDayKey(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Athens",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function dayDiff(fromKey, toKey) {
  return Math.round((Date.parse(toKey + "T00:00:00Z") - Date.parse(fromKey + "T00:00:00Z")) / 86400000);
}

// Επιστρέφει null αν ο χρήστης πήρε ήδη το μπόνους σήμερα,
// αλλιώς { newStreak, bonusPoints, isNewStreak }.
function nextCheckIn(lastLogin, currentStreak, now) {
  const today = athensDayKey(now);
  if (lastLogin) {
    const diff = dayDiff(athensDayKey(lastLogin), today);
    if (diff <= 0) return null;
    const newStreak = diff === 1 ? (Number(currentStreak) || 0) + 1 : 1;
    return { newStreak, bonusPoints: streakBonus(newStreak), isNewStreak: diff > 1 };
  }
  return { newStreak: 1, bonusPoints: streakBonus(1), isNewStreak: true };
}

// Λόγος που δεν γίνεται η εξαργύρωση, ή null αν γίνεται.
function redeemBlockReason(reward, userPoints) {
  if (!reward) return "Η ανταμοιβή δεν βρέθηκε.";
  if (reward.isActive === false) return "Η ανταμοιβή δεν είναι διαθέσιμη.";
  const cost = Number(reward.pointsCost);
  if (!Number.isInteger(cost) || cost <= 0) return "Η ανταμοιβή δεν έχει σωστό κόστος.";
  if ((Number(userPoints) || 0) < cost) return "Δεν έχεις αρκετούς πόντους.";
  return null;
}

module.exports = { FIRST_STEPS, streakBonus, athensDayKey, nextCheckIn, redeemBlockReason };
