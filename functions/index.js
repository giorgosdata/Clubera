// Clubera Cloud Functions — push notifications via FCM.
// Triggered by Firestore document writes; sends notifications to users.

const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onRequest, onCall, HttpsError } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");

// Heavier runtime config for functions that may fan-out to many docs.
const HEAVY = { memory: "512MiB", timeoutSeconds: 300 };

admin.initializeApp();
const db = admin.firestore();
const messaging = admin.messaging();

// Write an in-app notification doc for a user.
async function writeNotification(userId, title, body, emoji, data) {
  try {
    await db.collection("notifications").add({
      userId,
      title,
      body,
      emoji,
      data: data || {},
      read: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (e) {
    console.error("writeNotification failed:", e);
  }
}

// Helper: send to a topic (anyone subscribed). Also writes in-app docs to
// followers of a club, if topic looks like "club_XXX".
async function sendTopic(topic, title, body, data = {}, emoji = "🔔") {
  try {
    await messaging.send({
      topic,
      notification: { title, body },
      data: Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, String(v)])
      ),
      android: { priority: "high" },
      apns: { payload: { aps: { sound: "default" } } },
    });
  } catch (e) {
    console.error(`sendTopic(${topic}) failed:`, e);
  }
  // Fan-out in-app notifications for club followers (chunked for batch limit)
  if (topic.startsWith("club_")) {
    const clubId = topic.substring("club_".length);
    try {
      const followers = await db
        .collection("users")
        .where("followedClubs", "array-contains", clubId)
        .get();
      await chunkedNotificationFanOut(followers.docs.map((d) => d.id), title, body, emoji, data);
    } catch (e) {
      console.error("fan-out followers failed:", e);
    }
  }
}

// Firestore batch limit is 500 ops; we keep a safety margin.
const BATCH_CHUNK = 450;

async function chunkedNotificationFanOut(userIds, title, body, emoji, data) {
  for (let i = 0; i < userIds.length; i += BATCH_CHUNK) {
    const slice = userIds.slice(i, i + BATCH_CHUNK);
    const batch = db.batch();
    for (const uid of slice) {
      const ref = db.collection("notifications").doc();
      batch.set(ref, {
        userId: uid,
        title,
        body,
        emoji,
        data: data || {},
        read: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
  }
}

// Helper: send to a single user (via stored fcmToken). Also writes in-app doc.
async function sendUser(uid, title, body, data = {}, emoji = "🔔") {
  await writeNotification(uid, title, body, emoji, data);
  try {
    const snap = await db.collection("users").doc(uid).get();
    const token = snap.data()?.fcmToken;
    if (!token) return;
    await messaging.send({
      token,
      notification: { title, body },
      data: Object.fromEntries(
        Object.entries(data).map(([k, v]) => [k, String(v)])
      ),
      android: { priority: "high" },
      apns: { payload: { aps: { sound: "default" } } },
    });
  } catch (e) {
    console.error(`sendUser(${uid}) failed:`, e);
  }
}

// ─── FAN STATS ───────────────────────────────────────────────────────────────
// Per-(user, club) engagement record. Document id = `${userId}_${clubId}`.
const FAN_PTS_VOTE = 5;
const FAN_PTS_FOLLOW = 2;
const FAN_PTS_DONATION_PER_EURO = 1;

// Atomic, race-safe bump using set({merge:true}) + FieldValue.increment.
// Safe to invoke in parallel for the same (userId, clubId) — Firestore serializes.
async function bumpFanStats(userId, clubId, opts = {}) {
  if (!userId || !clubId) return;
  const id = `${userId}_${clubId}`;
  const ref = db.collection("fan_stats").doc(id);

  const update = {
    userId,
    clubId,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  if (opts.score) update.clubScore = admin.firestore.FieldValue.increment(opts.score);
  if (opts.predictionsCorrect) update.predictionsCorrect = admin.firestore.FieldValue.increment(opts.predictionsCorrect);
  if (opts.predictionsExact) update.predictionsExact = admin.firestore.FieldValue.increment(opts.predictionsExact);
  if (opts.donations) update.donations = admin.firestore.FieldValue.increment(opts.donations);
  if (opts.votes) update.votes = admin.firestore.FieldValue.increment(opts.votes);
  if (opts.isFollower !== undefined) update.isFollower = opts.isFollower;

  // On first write we need to seed denormalized user/club metadata.
  const snap = await ref.get();
  if (!snap.exists) {
    const [userSnap, clubSnap] = await Promise.all([
      db.collection("users").doc(userId).get(),
      db.collection("clubs").doc(clubId).get(),
    ]);
    if (!userSnap.exists || !clubSnap.exists) return;
    const u = userSnap.data() || {};
    const c = clubSnap.data() || {};
    update.userName = u.name || "";
    update.userPhotoUrl = u.photoUrl || "";
    update.clubName = c.name || "";
    const isFollower =
      opts.isFollower !== undefined
        ? opts.isFollower
        : Array.isArray(u.followedClubs) && u.followedClubs.includes(clubId);
    update.isFollower = isFollower;
    if (isFollower) update.followedAt = admin.firestore.FieldValue.serverTimestamp();
  } else if (opts.isFollower && !snap.data().followedAt) {
    update.followedAt = admin.firestore.FieldValue.serverTimestamp();
  }

  await ref.set(update, { merge: true });
}

// Club rename → propagate clubName across denormalized fan_stats docs.
exports.onClubUpdated = onDocumentUpdated({ document: "clubs/{clubId}", ...HEAVY }, async (event) => {
  const before = event.data?.before.data() || {};
  const after = event.data?.after.data() || {};
  if ((before.name || "") === (after.name || "")) return;
  try {
    const fansSnap = await db
      .collection("fan_stats")
      .where("clubId", "==", event.params.clubId)
      .get();
    for (let i = 0; i < fansSnap.docs.length; i += BATCH_CHUNK) {
      const batch = db.batch();
      fansSnap.docs
        .slice(i, i + BATCH_CHUNK)
        .forEach((d) => batch.update(d.ref, { clubName: after.name || "" }));
      await batch.commit();
    }
  } catch (e) {
    console.error("club rename propagation failed:", e);
  }
});

// Donation → bump fan_stats for that club.
exports.onDonationCreated = onDocumentCreated("donations/{donationId}", async (event) => {
  const d = event.data?.data();
  if (!d || !d.userId || !d.clubId) return;
  const amount = (d.amount || 0);
  await bumpFanStats(d.userId, d.clubId, {
    donations: amount,
    score: Math.round(amount * FAN_PTS_DONATION_PER_EURO),
  });
});

// Vote → bump fan_stats for that club.
exports.onVoteCreated = onDocumentCreated("clubs/{clubId}/votes/{voterId}", async (event) => {
  const { clubId, voterId } = event.params;
  await bumpFanStats(voterId, clubId, { votes: 1, score: FAN_PTS_VOTE });
});

// Follow toggle → mark isFollower + bonus on first follow.
// Profile updates → propagate userName/userPhotoUrl across the user's fan_stats.
exports.onUserUpdated = onDocumentUpdated({ document: "users/{userId}", ...HEAVY }, async (event) => {
  const before = event.data?.before.data() || {};
  const after = event.data?.after.data() || {};
  const userId = event.params.userId;

  // Follow / unfollow diff
  const beforeList = Array.isArray(before.followedClubs) ? before.followedClubs : [];
  const afterList = Array.isArray(after.followedClubs) ? after.followedClubs : [];
  const added = afterList.filter((c) => !beforeList.includes(c));
  const removed = beforeList.filter((c) => !afterList.includes(c));
  await Promise.all([
    ...added.map((clubId) =>
      bumpFanStats(userId, clubId, { isFollower: true, score: FAN_PTS_FOLLOW })
    ),
    ...removed.map((clubId) =>
      bumpFanStats(userId, clubId, { isFollower: false })
    ),
  ]);

  // Profile name / photo propagation across denormalized fan_stats docs.
  const nameChanged = (before.name || "") !== (after.name || "");
  const photoChanged = (before.photoUrl || "") !== (after.photoUrl || "");
  if (nameChanged || photoChanged) {
    try {
      const fansSnap = await db
        .collection("fan_stats")
        .where("userId", "==", userId)
        .get();
      const update = {};
      if (nameChanged) update.userName = after.name || "";
      if (photoChanged) update.userPhotoUrl = after.photoUrl || "";
      for (let i = 0; i < fansSnap.docs.length; i += BATCH_CHUNK) {
        const batch = db.batch();
        fansSnap.docs.slice(i, i + BATCH_CHUNK).forEach((d) => batch.update(d.ref, update));
        await batch.commit();
      }
    } catch (e) {
      console.error("user profile propagation failed:", e);
    }
  }
});

// ─── NEW MATCH ───────────────────────────────────────────────────────────────
exports.onMatchCreated = onDocumentCreated("matches/{matchId}", async (event) => {
  const m = event.data?.data();
  if (!m) return;
  const title = "⚽ Νέο Ματς";
  const body = `${m.homeClubName || "Ομάδα"} vs ${m.awayClubName || "Ομάδα"}`;
  // Notify followers of either club
  if (m.homeClubId) await sendTopic(`club_${m.homeClubId}`, title, body, { matchId: event.params.matchId });
  if (m.awayClubId) await sendTopic(`club_${m.awayClubId}`, title, body, { matchId: event.params.matchId });
});

// Predict scoring (must match prediction_model.dart)
const PREDICT_EXACT_PTS = 10;
const PREDICT_OUTCOME_PTS = 5;

function pickFromScore(h, a) {
  return h > a ? "1" : h < a ? "2" : "X";
}

// Exported for unit testing only.
module.exports._pickFromScore = pickFromScore;
module.exports._PREDICT_EXACT_PTS = PREDICT_EXACT_PTS;
module.exports._PREDICT_OUTCOME_PTS = PREDICT_OUTCOME_PTS;

// Resolve all coupon_picks + score_predictions for a finished match.
// Awards points, marks docs as resolved, sends per-user notifications.
async function resolvePredictionsForMatch(matchId, homeScore, awayScore, homeName, awayName, homeClubId, awayClubId) {
  const outcome = pickFromScore(homeScore, awayScore);

  async function handleCoupon(doc) {
    const d = doc.data();
    if (d.resolved === true) return;
    const exactH = d.predictedHomeScore;
    const exactA = d.predictedAwayScore;
    let pts = 0;
    if (exactH != null && exactA != null) {
      if (exactH === homeScore && exactA === awayScore) {
        pts = PREDICT_EXACT_PTS;
      } else if (d.pick === outcome) {
        pts = PREDICT_OUTCOME_PTS;
      }
    } else if (d.pick === outcome) {
      pts = PREDICT_OUTCOME_PTS;
    }
    try {
      // Atomic transaction: mark resolved AND award points together.
      // Prevents both double-award (concurrent invocations) and point-loss
      // (crash after resolved:true but before points increment).
      let awarded = false;
      await db.runTransaction(async (tx) => {
        const fresh = await tx.get(doc.ref);
        if (fresh.data()?.resolved === true) return;
        tx.update(doc.ref, {
          resolved: true,
          pointsEarned: pts,
          resolvedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        if (pts > 0 && d.userId) {
          tx.update(db.collection("users").doc(d.userId), {
            points: admin.firestore.FieldValue.increment(pts),
            seasonScore: admin.firestore.FieldValue.increment(pts),
          });
          tx.set(db.collection("points_ledger").doc(), {
            userId: d.userId,
            delta: pts,
            reason: "coupon",
            matchId,
            label: `${homeName || ""} ${homeScore}-${awayScore} ${awayName || ""}`.trim(),
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
        awarded = pts > 0 && !!d.userId;
      });
      // Non-critical side effects (notification + fan stats) outside transaction.
      if (awarded) {
        const exact = pts === PREDICT_EXACT_PTS;
        const bump = { score: pts, predictionsCorrect: 1, predictionsExact: exact ? 1 : 0 };
        await Promise.all([
          sendUser(
            d.userId,
            "🎯 Κέρδισες πόντους!",
            `+${pts} πόντοι από το coupon: ${homeName} ${homeScore}-${awayScore} ${awayName}`,
            { matchId },
            "🎯"
          ),
          homeClubId ? bumpFanStats(d.userId, homeClubId, bump) : null,
          awayClubId ? bumpFanStats(d.userId, awayClubId, bump) : null,
        ].filter(Boolean));
      }
    } catch (e) {
      console.error("resolve coupon failed:", e);
    }
  }

  async function handleScorePrediction(doc) {
    const d = doc.data();
    if (d.pointsEarned != null) return;
    const pH = d.homeScore ?? 0;
    const pA = d.awayScore ?? 0;
    let pts = 0;
    if (pH === homeScore && pA === awayScore) {
      pts = PREDICT_EXACT_PTS;
    } else if (pickFromScore(pH, pA) === outcome) {
      pts = PREDICT_OUTCOME_PTS;
    }
    try {
      // Atomic transaction: mark pointsEarned AND award points together.
      // Prevents both double-award (concurrent invocations) and point-loss
      // (crash after pointsEarned write but before points increment).
      let awarded = false;
      await db.runTransaction(async (tx) => {
        const fresh = await tx.get(doc.ref);
        if (fresh.data()?.pointsEarned != null) return;
        tx.update(doc.ref, {
          pointsEarned: pts,
          resolvedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        if (pts > 0 && d.userId) {
          tx.update(db.collection("users").doc(d.userId), {
            points: admin.firestore.FieldValue.increment(pts),
            seasonScore: admin.firestore.FieldValue.increment(pts),
          });
          tx.set(db.collection("points_ledger").doc(), {
            userId: d.userId,
            delta: pts,
            reason: "score_prediction",
            matchId,
            label: `${homeName || ""} ${homeScore}-${awayScore} ${awayName || ""}`.trim(),
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
        awarded = pts > 0 && !!d.userId;
      });
      // Non-critical side effects outside transaction.
      if (awarded) {
        const exact = pts === PREDICT_EXACT_PTS;
        const bump = { score: pts, predictionsCorrect: 1, predictionsExact: exact ? 1 : 0 };
        await Promise.all([
          sendUser(
            d.userId,
            "🎯 Κέρδισες πόντους!",
            `+${pts} πόντοι από πρόβλεψη: ${homeName} ${homeScore}-${awayScore} ${awayName}`,
            { matchId },
            "🎯"
          ),
          homeClubId ? bumpFanStats(d.userId, homeClubId, bump) : null,
          awayClubId ? bumpFanStats(d.userId, awayClubId, bump) : null,
        ].filter(Boolean));
      }
    } catch (e) {
      console.error("resolve score prediction failed:", e);
    }
  }

  const [couponSnap, scoreSnap] = await Promise.all([
    db.collection("coupon_picks").where("matchId", "==", matchId).get(),
    db.collection("score_predictions").where("matchId", "==", matchId).get(),
  ]);
  // Process in chunks of 25 to avoid overwhelming Firestore connection pool.
  await runInChunks(couponSnap.docs, 25, handleCoupon);
  await runInChunks(scoreSnap.docs, 25, handleScorePrediction);
}

async function runInChunks(items, size, fn) {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(fn));
  }
}

module.exports._runInChunks = runInChunks;

// Resolves a prediction/pick immediately if its match was already finished
// before the doc was created. onMatchUpdated only fires once, at the moment
// status flips to "finished" — a prediction created afterwards (e.g. on
// stale/test data, or a race with the status write) would otherwise be
// permanently stuck as pending.
async function resolveIfMatchAlreadyFinished(matchId) {
  if (!matchId) return;
  try {
    const matchSnap = await db.collection("matches").doc(matchId).get();
    const m = matchSnap.data();
    if (!m || m.status !== "finished" || m.homeScore == null || m.awayScore == null) return;
    await resolvePredictionsForMatch(
      matchId,
      m.homeScore || 0,
      m.awayScore || 0,
      m.homeClubName || "",
      m.awayClubName || "",
      m.homeClubId || "",
      m.awayClubId || ""
    );
  } catch (e) {
    console.error(`resolveIfMatchAlreadyFinished(${matchId}) failed:`, e);
  }
}

// ─── MATCH SCORE / STATUS UPDATE ─────────────────────────────────────────────
exports.onMatchUpdated = onDocumentUpdated({ document: "matches/{matchId}", ...HEAVY }, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after) return;

  const matchId = event.params.matchId;
  const scoreChanged =
    before.homeScore !== after.homeScore || before.awayScore !== after.awayScore;
  const statusChanged = before.status !== after.status;

  if (scoreChanged && (after.status === "live" || after.status === "halftime")) {
    const title = "⚽ GOAL!";
    const body = `${after.homeClubName} ${after.homeScore} - ${after.awayScore} ${after.awayClubName}`;
    if (after.homeClubId) await sendTopic(`club_${after.homeClubId}`, title, body, { matchId, type: "goal" });
    if (after.awayClubId) await sendTopic(`club_${after.awayClubId}`, title, body, { matchId, type: "goal" });
  } else if (statusChanged && after.status === "finished") {
    const title = "🏁 Τελικό";
    const body = `${after.homeClubName} ${after.homeScore} - ${after.awayScore} ${after.awayClubName}`;
    if (after.homeClubId) await sendTopic(`club_${after.homeClubId}`, title, body, { matchId, type: "match_end" });
    if (after.awayClubId) await sendTopic(`club_${after.awayClubId}`, title, body, { matchId, type: "match_end" });
    // Skip resolution if scores were not recorded (data integrity guard)
    if (after.homeScore == null || after.awayScore == null) return;
    // Resolve predictions and award points
    await resolvePredictionsForMatch(
      matchId,
      after.homeScore || 0,
      after.awayScore || 0,
      after.homeClubName || "",
      after.awayClubName || "",
      after.homeClubId || "",
      after.awayClubId || ""
    );
  } else if (statusChanged && after.status === "live") {
    const title = "🔴 LIVE";
    const body = `Ξεκίνησε ο αγώνας ${after.homeClubName} vs ${after.awayClubName}`;
    if (after.homeClubId) await sendTopic(`club_${after.homeClubId}`, title, body, { matchId, type: "match_start" });
    if (after.awayClubId) await sendTopic(`club_${after.awayClubId}`, title, body, { matchId, type: "match_start" });
  }
});

// ─── NEW GAME (mini game) ────────────────────────────────────────────────────
exports.onGameCreated = onDocumentCreated("games/{gameId}", async (event) => {
  const g = event.data?.data();
  if (!g || g.isActive === false) return;
  await sendTopic(
    "global",
    "🎮 Νέο Παιχνίδι",
    `${g.title} — κέρδισε έως ${g.maxPoints} πόντους!`,
    { gameId: event.params.gameId }
  );
});

// ─── NEW REWARD ──────────────────────────────────────────────────────────────
exports.onRewardCreated = onDocumentCreated("rewards/{rewardId}", async (event) => {
  const r = event.data?.data();
  if (!r) return;
  const target = r.clubId ? `club_${r.clubId}` : "global";
  await sendTopic(
    target,
    "🎁 Νέα Ανταμοιβή",
    `${r.title} — ${r.pointsCost} πόντοι`,
    { rewardId: event.params.rewardId }
  );
});

// ─── NEW NEWS ARTICLE ────────────────────────────────────────────────────────
exports.onNewsCreated = onDocumentCreated("news/{newsId}", async (event) => {
  const n = event.data?.data();
  if (!n) return;
  await sendTopic(
    "global",
    `📰 ${n.title || "Νέο άρθρο"}`,
    n.excerpt || n.summary || "Διάβασε τις τελευταίες ειδήσεις",
    { newsId: event.params.newsId }
  );
});

// ─── NEW PLAYER IN CLUB ──────────────────────────────────────────────────────
exports.onPlayerCreated = onDocumentCreated("clubs/{clubId}/players/{playerId}", async (event) => {
  const p = event.data?.data();
  if (!p) return;
  const clubSnap = await db.collection("clubs").doc(event.params.clubId).get();
  const clubName = clubSnap.data()?.name || "Η ομάδα";
  await sendTopic(
    `club_${event.params.clubId}`,
    "👕 Νέος Παίκτης",
    `${clubName}: ${p.name} (${p.position || "—"})`,
    { clubId: event.params.clubId }
  );
});

// ─── NEW TRANSFER ────────────────────────────────────────────────────────────
exports.onTransferCreated = onDocumentCreated("clubs/{clubId}/transfers/{transferId}", async (event) => {
  const t = event.data?.data();
  if (!t) return;
  const clubSnap = await db.collection("clubs").doc(event.params.clubId).get();
  const clubName = clubSnap.data()?.name || "Η ομάδα";
  const verb = t.type === "in" ? "Νέα Μεταγραφή ➜" : "Αποχώρηση ➜";
  await sendTopic(
    `club_${event.params.clubId}`,
    `🔄 ${verb}`,
    `${clubName}: ${t.playerName}`,
    { clubId: event.params.clubId }
  );
});

// ─── NEW ANNOUNCEMENT ────────────────────────────────────────────────────────
exports.onAnnouncementCreated = onDocumentCreated("clubs/{clubId}/announcements/{announcementId}", async (event) => {
  const data = event.data?.data();
  if (!data) return;
  const clubSnap = await db.collection("clubs").doc(event.params.clubId).get();
  const clubName = clubSnap.data()?.name || "Σωματείο";
  await sendTopic(
    `club_${event.params.clubId}`,
    `📢 ${clubName}`,
    data.title || "Νέα ανακοίνωση",
    { clubId: event.params.clubId, announcementId: event.params.announcementId, type: "announcement" },
    "📢"
  );
});

// ─── CLUB REQUEST APPROVED ───────────────────────────────────────────────────
exports.onClubRequestUpdated = onDocumentUpdated("club_requests/{reqId}", async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after) return;
  if (before.status !== after.status && after.status === "approved" && after.userId) {
    await sendUser(
      after.userId,
      "✅ Η αίτηση εγκρίθηκε!",
      `Η ομάδα "${after.clubName}" δημιουργήθηκε. Καλώς ήρθες!`,
      { clubId: after.clubId || "" }
    );
  }
  if (before.status !== after.status && after.status === "rejected" && after.userId) {
    await sendUser(
      after.userId,
      "❌ Η αίτηση απορρίφθηκε",
      "Δες την εφαρμογή για περισσότερες πληροφορίες.",
      {}
    );
  }
});

// ─── GAME PLAY (notify user of points won) ───────────────────────────────────
exports.onGamePlay = onDocumentCreated("game_plays/{playId}", async (event) => {
  const p = event.data?.data();
  if (!p || !p.userId) return;
  await sendUser(
    p.userId,
    "🎉 Κέρδισες πόντους!",
    `+${p.pointsWon} πόντοι από ${p.gameTitle}`,
    { gameId: p.gameId || "" }
  );
});

// ─── MONTHLY TOP FANS BONUS ─────────────────────────────────────────────────
// 1st of each month at 09:00 Athens: top 3 fans per club get bonus points
// (+50, +30, +20) and a notification.
exports.monthlyTopFansBonus = onSchedule(
  { schedule: "0 9 1 * *", timeZone: "Europe/Athens", ...HEAVY },
  async () => {
    const bonuses = [50, 30, 20];
    // Idempotency key: YYYY-MM — prevents double-award on retry/re-run
    const now = new Date();
    const monthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const clubsSnap = await db.collection("clubs").get();

    async function processClub(clubDoc) {
      const clubId = clubDoc.id;
      const clubName = clubDoc.data().name || "";
      const fansSnap = await db
        .collection("fan_stats")
        .where("clubId", "==", clubId)
        .orderBy("clubScore", "desc")
        .limit(3)
        .get();
      await Promise.all(fansSnap.docs.map(async (fanDoc, i) => {
        const fan = fanDoc.data();
        const bonus = bonuses[i];
        if (!fan.userId || !bonus) return;
        const rank = i + 1; // 1-based
        // Skip if already awarded this month
        if (fan.bonusAwardedMonth === monthKey) return;
        try {
          const badgeCode = rank === 1 ? "topFan1" : "topFan3";
          await Promise.all([
            fanDoc.ref.update({
              clubScore: admin.firestore.FieldValue.increment(bonus),
              bonusAwardedMonth: monthKey,
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }),
            db.collection("users").doc(fan.userId).update({
              points: admin.firestore.FieldValue.increment(bonus),
              seasonScore: admin.firestore.FieldValue.increment(bonus),
            }),
            db.collection("points_ledger").add({
              userId: fan.userId,
              delta: bonus,
              reason: "top_fan_bonus",
              clubId,
              label: `#${rank} fan · ${clubName}`,
              createdAt: admin.firestore.FieldValue.serverTimestamp(),
            }),
            sendUser(
              fan.userId,
              "🏆 Top Fan Bonus!",
              `Είσαι #${rank} fan του ${clubName} αυτόν τον μήνα! +${bonus} πόντοι`,
              { clubId },
              "🏆"
            ),
            awardBadge(fan.userId, badgeCode, clubId, clubName),
          ]);
        } catch (e) {
          console.error(`monthly bonus failed for ${fan.userId}:`, e);
        }
      }));
    }

    await runInChunks(clubsSnap.docs, 10, processClub);
  }
);

// ─── MATCH REMINDERS (every 5 min) ──────────────────────────────────────────
// Finds matches starting in the next 55-65 min, sends reminder to club followers.
exports.matchReminder = onSchedule(
  { schedule: "*/5 * * * *", timeZone: "Europe/Athens" },
  async () => {
    const now = Date.now();
    const windowStart = admin.firestore.Timestamp.fromMillis(now + 55 * 60 * 1000);
    const windowEnd   = admin.firestore.Timestamp.fromMillis(now + 65 * 60 * 1000);

    const snap = await db.collection("matches")
      .where("status", "==", "upcoming")
      .where("scheduledAt", ">=", windowStart)
      .where("scheduledAt", "<=", windowEnd)
      .get();

    for (const doc of snap.docs) {
      const m = doc.data();
      if (m.reminderSent === true) continue;
      try {
        await doc.ref.update({ reminderSent: true });
        const title = "⏰ Σε 1 ώρα ξεκινά ο αγώνας!";
        const body  = `${m.homeClubName || "?"} vs ${m.awayClubName || "?"}`;
        if (m.homeClubId) await sendTopic(`club_${m.homeClubId}`, title, body, { matchId: doc.id }, "⏰");
        if (m.awayClubId) await sendTopic(`club_${m.awayClubId}`, title, body, { matchId: doc.id }, "⏰");
      } catch (e) {
        console.error("matchReminder failed for", doc.id, e);
      }
    }
  }
);

// ─── BADGES ──────────────────────────────────────────────────────────────────
// user_badges/{userId}_{badgeCode}  (global badges)
// user_badges/{userId}_{badgeCode}_{clubId}  (club-specific badges)

const BADGE_META = {
  firstPrediction: { emoji: "🎯", name: "Πρώτη Πρόβλεψη" },
  exactScore:      { emoji: "💎", name: "Exact Score" },
  predictions10:   { emoji: "🔮", name: "10 Σωστές" },
  predictions50:   { emoji: "🧠", name: "Αναλυτής" },
  firstDonation:   { emoji: "❤️", name: "Υποστηρικτής" },
  donor50:         { emoji: "💪", name: "Μεγάλος Χορηγός" },
  firstMvpVote:    { emoji: "⭐", name: "Κριτής MVP" },
  topFan3:         { emoji: "🏅", name: "Top 3 Fan" },
  topFan1:         { emoji: "🏆", name: "#1 Fan" },
  silverTier:      { emoji: "🥈", name: "Silver Fan" },
  goldTier:        { emoji: "🥇", name: "Gold Fan" },
  platinumTier:    { emoji: "💎", name: "Platinum Fan" },
};

// Atomically awards a badge if not already awarded. Returns true if newly awarded.
async function awardBadge(userId, badgeCode, clubId = null, clubName = null) {
  const meta = BADGE_META[badgeCode];
  if (!meta) return false;
  const suffix = clubId ? `${badgeCode}_${clubId}` : badgeCode;
  const docId  = `${userId}_${suffix}`;
  const ref = db.collection("user_badges").doc(docId);
  const snap = await ref.get();
  if (snap.exists) return false;
  try {
    await Promise.all([
      ref.set({
        userId,
        badgeCode,
        clubId: clubId || null,
        clubName: clubName || null,
        awardedAt: admin.firestore.FieldValue.serverTimestamp(),
      }),
      sendUser(
        userId,
        `${meta.emoji} Νέο Badge: ${meta.name}!`,
        clubName
          ? `Κέρδισες το badge στην ομάδα ${clubName}`
          : "Κέρδισες ένα νέο badge!",
        { badgeCode },
        meta.emoji
      ),
    ]);
    return true;
  } catch (e) {
    console.error(`awardBadge(${userId}, ${badgeCode}) failed:`, e);
    return false;
  }
}

// Trigger: first score prediction → firstPrediction badge, and resolve
// immediately if the referenced match had already finished.
exports.onScorePredictionCreated = onDocumentCreated(
  "score_predictions/{predId}",
  async (event) => {
    const p = event.data?.data();
    if (!p?.userId) return;
    await awardBadge(p.userId, "firstPrediction");
    await resolveIfMatchAlreadyFinished(p.matchId);
  }
);

// Trigger: resolve a coupon pick immediately if the referenced match had
// already finished before the pick was created.
exports.onCouponPickCreated = onDocumentCreated(
  "coupon_picks/{pickId}",
  async (event) => {
    const p = event.data?.data();
    await resolveIfMatchAlreadyFinished(p?.matchId);
  }
);

// Trigger: first MVP vote → firstMvpVote badge
exports.onMvpVoteCreated = onDocumentCreated(
  "matches/{matchId}/mvp_votes/{voterId}",
  async (event) => {
    const voterId = event.params.voterId;
    if (!voterId) return;
    await awardBadge(voterId, "firstMvpVote");
  }
);

// Trigger: first donation → firstDonation badge
exports.onDonationBadge = onDocumentCreated(
  "donations/{donId}",
  async (event) => {
    const d = event.data?.data();
    if (!d?.userId) return;
    await awardBadge(d.userId, "firstDonation");
  }
);

// Trigger: fan_stats written → tier badges, prediction count badges, donor50
exports.onFanStatsWritten = onDocumentWritten(
  "fan_stats/{statId}",
  async (event) => {
    const after = event.data?.after?.data();
    if (!after?.userId) return;
    const { userId, clubId, clubName, clubScore, predictionsCorrect, predictionsExact, donations } = after;

    const checks = [];

    // Tier badges (club-specific, keyed by clubId)
    if (clubScore >= 500) checks.push(awardBadge(userId, "platinumTier", clubId, clubName));
    else if (clubScore >= 200) checks.push(awardBadge(userId, "goldTier", clubId, clubName));
    else if (clubScore >= 50)  checks.push(awardBadge(userId, "silverTier", clubId, clubName));

    // Prediction count badges (global across all clubs)
    if (predictionsCorrect >= 50) checks.push(awardBadge(userId, "predictions50"));
    else if (predictionsCorrect >= 10) checks.push(awardBadge(userId, "predictions10"));

    // Exact score badge (global)
    if (predictionsExact >= 1) checks.push(awardBadge(userId, "exactScore"));

    // Donation badge (global)
    if (donations >= 50) checks.push(awardBadge(userId, "donor50"));

    await Promise.all(checks);
  }
);

// ─── LIVE SCORE NOTIFICATIONS ────────────────────────────────────────────────
// When a goal event is added to a live match, notify followers of both clubs.
exports.onMatchEventCreated = onDocumentCreated(
  { document: "matches/{matchId}/events/{eventId}", ...HEAVY },
  async (event) => {
    const data = event.data?.data();
    if (!data || data.type !== "goal") return;

    const matchId = event.params.matchId;
    const matchSnap = await db.collection("matches").doc(matchId).get();
    if (!matchSnap.exists) return;
    const match = matchSnap.data();
    if (match.status !== "live" && match.status !== "halftime") return;

    const homeScore = match.homeScore ?? 0;
    const awayScore = match.awayScore ?? 0;
    const scorer = data.playerName ? ` ⚽ ${data.playerName}` : "";
    const minute = data.minute ? ` (${data.minute}')` : "";
    const title = `ΓΚΟΛ!${scorer}${minute}`;
    const body = `${match.homeClubName} ${homeScore} – ${awayScore} ${match.awayClubName}`;

    const clubIds = [match.homeClubId, match.awayClubId].filter(Boolean);
    const notifyPromises = clubIds.map((clubId) =>
      sendTopic(`club_${clubId}`, title, body, { matchId }, "⚽").catch((e) =>
        console.error(`live-score notify club ${clubId}:`, e)
      )
    );
    await Promise.all(notifyPromises);
  }
);

// ─── PLAYER CAREER STATS ──────────────────────────────────────────────────────
// When a match transitions to 'finished', aggregate events into player stat counters.
exports.onMatchFinished = onDocumentUpdated(
  { document: "matches/{matchId}", ...HEAVY },
  async (event) => {
    const before = event.data.before.data();
    const after  = event.data.after.data();
    if (before.status === "finished" || after.status !== "finished") return;

    const matchId = event.params.matchId;
    const matchRef = db.collection("matches").doc(matchId);

    // Idempotency guard: check BEFORE starting work, set AFTER completing it.
    // Setting early (before the loop) would permanently drop stats if the
    // function crashes mid-loop with no retry possible.
    const guardSnap = await matchRef.get();
    if (!guardSnap.exists || guardSnap.data()?.statsProcessed) return;

    // Fetch all events for this match
    const eventsSnap = await db
      .collection("matches").doc(matchId).collection("events").get();

    // Accumulate event-based stats by clubId+playerName
    const statsMap = {};
    for (const doc of eventsSnap.docs) {
      const e = doc.data();
      if (!e.clubId || !e.playerName) continue;
      const key = `${e.clubId}::${e.playerName}`;
      if (!statsMap[key]) {
        statsMap[key] = { clubId: e.clubId, playerName: e.playerName, goals: 0, yellowCards: 0, redCards: 0 };
      }
      if (e.type === "goal")         statsMap[key].goals++;
      if (e.type === "yellow_card")  statsMap[key].yellowCards++;
      if (e.type === "red_card")     statsMap[key].redCards++;
    }

    // Collect appearance entries from both lineups
    const appearanceKeys = new Set();
    const appearances = [];
    function addAppearance(clubId, playerName) {
      if (!clubId || !playerName) return;
      const key = `${clubId}::${playerName}`;
      if (!appearanceKeys.has(key)) {
        appearanceKeys.add(key);
        appearances.push({ clubId, playerName });
      }
    }
    for (const p of (after.homeLineup || [])) addAppearance(after.homeClubId, p.name);
    for (const p of (after.awayLineup || [])) addAppearance(after.awayClubId, p.name);

    // Helper: find player doc by name within a club and apply increments
    const inc = admin.firestore.FieldValue.increment;
    async function updatePlayerStats(clubId, playerName, delta) {
      const snap = await db
        .collection("clubs").doc(clubId)
        .collection("players")
        .where("name", "==", playerName)
        .limit(1)
        .get();
      if (snap.empty) return;
      const updates = {};
      if (delta.goals)        updates.goals = inc(delta.goals);
      if (delta.yellowCards)  updates.yellowCards = inc(delta.yellowCards);
      if (delta.redCards)     updates.redCards = inc(delta.redCards);
      if (delta.appearances)  updates.appearances = inc(1);
      if (Object.keys(updates).length === 0) return;
      await snap.docs[0].ref.update(updates);
    }

    // Merge event stats + appearances into a single update per player
    for (const a of appearances) {
      const key = `${a.clubId}::${a.playerName}`;
      if (!statsMap[key]) statsMap[key] = { clubId: a.clubId, playerName: a.playerName, goals: 0, yellowCards: 0, redCards: 0 };
      statsMap[key].appearances = true;
    }

    const entries = Object.values(statsMap);
    await runInChunks(entries, 10, async (s) => {
      try {
        await updatePlayerStats(s.clubId, s.playerName, s);
      } catch (e) {
        console.error(`onMatchFinished: updatePlayerStats failed for ${s.playerName}:`, e);
      }
    });

    // Mark stats done AFTER all writes succeed so a crash mid-loop
    // allows a clean retry rather than silently dropping remaining players.
    await matchRef.update({ statsProcessed: true });

    // ── Auto-update club standings ────────────────────────────────────────────
    const homeScore = after.homeScore ?? 0;
    const awayScore = after.awayScore ?? 0;
    const homeId = after.homeClubId;
    const awayId = after.awayClubId;
    if (!homeId || !awayId) return;

    const incF = admin.firestore.FieldValue.increment;
    let homeUpdate, awayUpdate;
    if (homeScore > awayScore) {
      homeUpdate = { wins: incF(1), played: incF(1), goalsFor: incF(homeScore), goalsAgainst: incF(awayScore) };
      awayUpdate  = { losses: incF(1), played: incF(1), goalsFor: incF(awayScore), goalsAgainst: incF(homeScore) };
    } else if (homeScore < awayScore) {
      homeUpdate = { losses: incF(1), played: incF(1), goalsFor: incF(homeScore), goalsAgainst: incF(awayScore) };
      awayUpdate  = { wins: incF(1), played: incF(1), goalsFor: incF(awayScore), goalsAgainst: incF(homeScore) };
    } else {
      homeUpdate = { draws: incF(1), played: incF(1), goalsFor: incF(homeScore), goalsAgainst: incF(awayScore) };
      awayUpdate  = { draws: incF(1), played: incF(1), goalsFor: incF(awayScore), goalsAgainst: incF(homeScore) };
    }
    // Use a transaction to guarantee idempotency: if retried or the match is
    // re-finished, we do not double-count.
    await db.runTransaction(async (tx) => {
      const matchSnap = await tx.get(matchRef);
      if (!matchSnap.exists) return; // match was deleted after trigger fired
      if (matchSnap.data()?.standingsProcessed) return;
      tx.update(matchRef, { standingsProcessed: true });
      tx.update(db.collection("clubs").doc(homeId), homeUpdate);
      tx.update(db.collection("clubs").doc(awayId), awayUpdate);
    });
  }
);

// ─── Seasonal Reset ──────────────────────────────────────────────────────────
// Runs on the 1st of every month at 00:05 UTC.
// Archives the top 10 users by seasonScore into seasons/{year-month},
// then batch-resets every user's seasonScore to 0.
exports.seasonalReset = onSchedule(
  { schedule: "5 0 1 * *", timeZone: "UTC", region: "us-central1" },
  async () => {
    const now = new Date();
    // The season that just ended is the previous month
    const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const year = prevMonth.getFullYear();
    const month = String(prevMonth.getMonth() + 1).padStart(2, "0");
    const seasonKey = `${year}-${month}`;

    // 1. Archive top 10 by seasonScore
    const topSnap = await db
      .collection("users")
      .orderBy("seasonScore", "desc")
      .limit(10)
      .get();

    if (!topSnap.empty) {
      const winners = topSnap.docs.map((d, i) => ({
        rank: i + 1,
        userId: d.id,
        name: d.data().name ?? "Unknown",
        photoUrl: d.data().photoUrl ?? null,
        seasonScore: d.data().seasonScore ?? 0,
      }));
      await db.collection("seasons").doc(seasonKey).set({
        season: seasonKey,
        archivedAt: admin.firestore.FieldValue.serverTimestamp(),
        winners,
      });
    }

    // 2. Reset all users' seasonScore in batches of 400
    let lastDoc = null;
    while (true) {
      let q = db.collection("users").orderBy("__name__").limit(400);
      if (lastDoc) q = q.startAfter(lastDoc);
      const snap = await q.get();
      if (snap.empty) break;
      const batch = db.batch();
      snap.docs.forEach((d) => batch.update(d.ref, { seasonScore: 0 }));
      await batch.commit();
      lastDoc = snap.docs[snap.docs.length - 1];
    }

    console.log(`[seasonalReset] season ${seasonKey} archived and scores reset.`);
  }
);

// ─── PRIZE WON NOTIFICATION ──────────────────────────────────────────────────
exports.onPrizeWon = onDocumentCreated("user_prizes/{prizeId}", async (event) => {
  const prize = event.data.data();
  if (!prize) return;

  const { userId, prizeTitle, prizeEmoji, prizeType, gameTitle } = prize;
  if (!userId) return;

  const emoji = prizeEmoji || "🎁";
  const typeLabel = prizeType === "points"   ? "Πόντοι"
                  : prizeType === "physical"  ? "Φυσικό Δώρο"
                  : prizeType === "digital"   ? "Ψηφιακό Δώρο"
                  : "Δώρο";

  const title = `${emoji} Κέρδισες ${typeLabel}!`;
  const body  = prizeType === "nothing"
    ? `Δοκίμασε ξανά στο "${gameTitle}"`
    : `${prizeTitle} — από το παιχνίδι "${gameTitle}". Δες το στα Δώρα σου!`;

  await sendUser(userId, title, body, { screen: "my_prizes" }, emoji);
});


// ─── Clubera Studio: AI Discovery ────────────────────────────────────────────
const { defineSecret } = require("firebase-functions/params");
const Anthropic = require("@anthropic-ai/sdk");

const ANTHROPIC_KEY = defineSecret("ANTHROPIC_API_KEY");
const API_FOOTBALL_KEY = defineSecret("API_FOOTBALL_KEY");
const BREVO_API_KEY = defineSecret("BREVO_API_KEY");

// Country name (Greek) → English for api-football.com
const COUNTRY_EN = {
  "Ελλάδα": "Greece", "Αλβανία": "Albania", "Βουλγαρία": "Bulgaria",
  "Κύπρος": "Cyprus", "Τουρκία": "Turkey", "Σερβία": "Serbia",
  "Ρουμανία": "Romania", "Κροατία": "Croatia", "Σλοβενία": "Slovenia",
  "Βόρεια Μακεδονία": "North Macedonia", "Κόσοβο": "Kosovo",
};

async function fetchFromApiFootball(apiKey, countryCode, countryName, association, competition, season) {
  const seasonYear = parseInt((season || "2024-2025").split("-")[0]);
  const countryEn = COUNTRY_EN[countryName] || countryName;
  const base = "https://v3.football.api-sports.io";
  const headers = { "x-apisports-key": apiKey, "x-rapidapi-host": "v3.football.api-sports.io" };

  // Search leagues by country
  const leagueRes = await fetch(
    `${base}/leagues?country=${encodeURIComponent(countryEn)}&search=${encodeURIComponent(association)}`,
    { headers }
  );
  const leagueData = await leagueRes.json();
  const leagues = leagueData.response || [];
  if (leagues.length === 0) return null;

  // Pick best match: prefer exact name match, else first result
  const compLower = competition.toLowerCase();
  const best = leagues.find(l =>
    l.league.name.toLowerCase().includes(compLower) ||
    compLower.includes(l.league.name.toLowerCase())
  ) || leagues[0];

  const leagueId = best.league.id;
  console.log(`api-football: found league "${best.league.name}" (id=${leagueId})`);

  // Get teams
  const teamsRes = await fetch(`${base}/teams?league=${leagueId}&season=${seasonYear}`, { headers });
  const teamsData = await teamsRes.json();
  const teams = teamsData.response || [];
  if (teams.length === 0) return null;

  console.log(`api-football: found ${teams.length} teams`);

  // Fetch fixtures/matches
  const fixturesRes = await fetch(`${base}/fixtures?league=${leagueId}&season=${seasonYear}`, { headers });
  const fixturesData = await fixturesRes.json();
  const fixtures = fixturesData.response || [];
  console.log(`api-football: found ${fixtures.length} fixtures`);

  return {
    clubs: teams.map((t, i) => ({
      cluberaId: `CLB-${countryCode || "XX"}-${String(i + 1).padStart(3, "0")}`,
      name: t.team.name,
      shortName: t.team.code || undefined,
      city: t.venue?.city || undefined,
      stadium: t.venue?.name || undefined,
      confidence: 0.95,
      sources: [`api-football.com league/${leagueId}`],
      verificationStatus: "verified",
      logoUrl: t.team.logo || undefined,
      foundationYear: t.team.founded ? String(t.team.founded) : undefined,
    })),
    matches: fixtures.map(f => ({
      homeTeam: f.teams.home.name,
      awayTeam: f.teams.away.name,
      date: f.fixture.date || null,
      round: f.league.round || null,
      score: f.goals.home !== null ? `${f.goals.home}-${f.goals.away}` : null,
    })),
    leagueName: best.league.name,
    leagueId,
    source: "api-football",
  };
}

const CLAUDE_SYSTEM = `Act as the Clubera Football Mapping Engine.
Use your training knowledge to list the clubs in the requested competition.
Rules:
- List EVERY club you know. Do not stop early.
- If unsure, include with lower confidence (30-50). If confident, use 70-90.
- Do NOT invent clubs. Return ONLY a JSON object — no markdown, no backticks.`;

exports.discover = onRequest(
  { secrets: [ANTHROPIC_KEY, API_FOOTBALL_KEY], timeoutSeconds: 300, memory: "512MiB", cors: true },
  async (req, res) => {
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed" }); return; }

    const { country, countryCode, federation, association, competition, season } = req.body;
    if (!country || !association || !competition) {
      res.status(400).json({ error: "Missing context fields" }); return;
    }

    const s = season || "2024-2025";

    // ── 1. Try api-football.com ──────────────────────────────────────────────
    try {
      const apiResult = await fetchFromApiFootball(
        API_FOOTBALL_KEY.value(), countryCode, country, association, competition, s
      );
      if (apiResult && apiResult.clubs.length > 0) {
        const { clubs, matches, leagueName, leagueId } = apiResult;
        const stadiums = [...new Set(clubs.map(c => c.stadium).filter(Boolean))];
        return res.json({
          context: { country, countryCode, federation, association, competition, season: s },
          clubs,
          matches: matches || [],
          stadiums,
          totalRounds: undefined,
          agentLogs: [
            { agentId: 1, query: `api-football.com: ${leagueName} (id=${leagueId})`, status: "done", foundClubs: clubs.map(c => c.name) },
          ],
        });
      }
    } catch (e) {
      console.warn("api-football failed, falling back to Claude:", e.message);
    }

    // ── 2. Fallback: Claude training knowledge ───────────────────────────────
    const client = new Anthropic.default({ apiKey: ANTHROPIC_KEY.value() });
    const userPrompt = `List all clubs in: ${competition} — ${association}, ${country}, season ${s}.
From your training knowledge, list every club you know. Include clubs from previous seasons too.

Return ONLY this JSON (no backticks):
{
  "regional_associations": [{
    "name": "${association}",
    "competitions": [{
      "name": "${competition}",
      "clubs": [
        {
          "clubera_id": "CLB-${countryCode || "XX"}-001",
          "official_name": "Club Name",
          "short_name": null,
          "stadium": { "name": null, "city": "City" },
          "verification_status": "unverified",
          "confidence_score": 70,
          "sources": [],
          "current_competition": "${competition}"
        }
      ]
    }]
  }],
  "matches": [],
  "search_queries_used": []
}`;

    try {
      const response = await client.messages.create({
        model: "claude-sonnet-5",
        max_tokens: 4000,
        system: CLAUDE_SYSTEM,
        messages: [{ role: "user", content: userPrompt }],
      });

      let jsonText = "";
      for (const block of response.content) {
        if (block.type === "text") jsonText = block.text;
      }

      let raw = {};
      try { raw = JSON.parse(jsonText.trim()); }
      catch {
        const m = jsonText.match(/\{[\s\S]*\}/);
        if (m) try { raw = JSON.parse(m[0]); } catch { /* ignore */ }
      }

      const rawClubs = (raw.regional_associations || [])
        .flatMap(a => a.competitions || [])
        .flatMap(c => c.clubs || [])
        .filter(c => c.official_name && c.official_name !== "Club Name" && c.official_name.trim() !== "");

      const clubs = rawClubs.map(c => ({
        cluberaId: c.clubera_id,
        name: c.official_name || "",
        shortName: c.short_name || undefined,
        city: c.stadium?.city || undefined,
        stadium: c.stadium?.name || undefined,
        confidence: ((c.confidence_score || 0) / 100),
        sources: c.sources || [],
        verificationStatus: c.verification_status || "unverified",
        foundationYear: c.foundation_year ? String(c.foundation_year) : undefined,
      }));

      const stadiums = [...new Set(clubs.map(c => c.stadium).filter(Boolean))];
      const queries = (raw.search_queries_used && raw.search_queries_used.length > 0)
        ? raw.search_queries_used
        : [`${association} ${competition} ${s}`, `βαθμολογία ${association} ${s}`];

      res.json({
        context: { country, countryCode, federation, association, competition, season: s },
        clubs,
        matches: raw.matches || [],
        stadiums,
        totalRounds: raw.total_rounds || undefined,
        agentLogs: queries.map((q, i) => ({
          agentId: i + 1,
          query: q,
          status: "done",
          foundClubs: clubs.slice(
            Math.floor(i * clubs.length / queries.length),
            Math.floor((i + 1) * clubs.length / queries.length)
          ).map(c => c.name),
        })),
      });
    } catch (err) {
      console.error("discover error:", err);
      res.status(500).json({ error: err.message || "Discovery failed" });
    }
  }
);

// ─── Password Reset via Brevo ────────────────────────────────────────────────
exports.sendPasswordReset = onRequest(
  { secrets: [BREVO_API_KEY], cors: true },
  async (req, res) => {
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed" });
    }

    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: "Email is required" });
    }

    try {
      // Generate Firebase password reset link
      const resetLink = await admin.auth().generatePasswordResetLink(email);

      // Send via Brevo
      const brevoRes = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          "api-key": BREVO_API_KEY.value(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          sender: { name: "Clubera", email: "noreply@clubera.app" },
          to: [{ email }],
          subject: "Επαναφορά κωδικού — Clubera",
          htmlContent: `
            <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px;">
              <h2 style="color:#111;">Επαναφορά κωδικού</h2>
              <p style="color:#444;line-height:1.6;">
                Λάβαμε αίτημα επαναφοράς κωδικού για τον λογαριασμό σας στο <strong>Clubera</strong>.
              </p>
              <a href="${resetLink}"
                style="display:inline-block;margin:24px 0;padding:14px 28px;background:#22c55e;color:#000;font-weight:bold;border-radius:8px;text-decoration:none;">
                Επαναφορά κωδικού
              </a>
              <p style="color:#888;font-size:13px;">
                Ο σύνδεσμος λήγει σε 1 ώρα. Αν δεν ζητήσατε επαναφορά κωδικού, αγνοήστε αυτό το email.
              </p>
              <hr style="border:none;border-top:1px solid #eee;margin:24px 0;" />
              <p style="color:#bbb;font-size:11px;">Clubera · Το ποδόσφαιρό σου, παντού.</p>
            </div>
          `,
        }),
      });

      if (!brevoRes.ok) {
        const err = await brevoRes.text();
        console.error("[brevo]", brevoRes.status, err);
        return res.status(500).json({ error: "Email delivery failed" });
      }

      return res.json({ ok: true });
    } catch (err) {
      console.error("[sendPasswordReset]", err);
      // User not found → still return ok (don't reveal existence)
      if (err.code === "auth/user-not-found") {
        return res.json({ ok: true });
      }
      return res.status(500).json({ error: err.message || "Failed" });
    }
  }
);

// ─── WALLET (deposit / withdrawal) ──────────────────────────────────────────
// Server-side balance mutation. Firestore rules block clients from writing
// their own `users/{uid}.balance` directly (same as role/points/streak), so
// this is the only legitimate way to move money in or out of a wallet.
exports.walletTransaction = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in required.");
  }

  const type = request.data?.type;
  const amount = Number(request.data?.amount);

  if (type !== "deposit" && type !== "withdrawal") {
    throw new HttpsError("invalid-argument", "type must be 'deposit' or 'withdrawal'.");
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new HttpsError("invalid-argument", "amount must be a positive number.");
  }

  const userRef = db.collection("users").doc(uid);
  const paymentRef = db.collection("payments").doc();
  const delta = type === "deposit" ? amount : -amount;

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) {
      throw new HttpsError("not-found", "User not found.");
    }
    const balance = snap.data().balance ?? 0;
    if (type === "withdrawal" && balance < amount) {
      throw new HttpsError("failed-precondition", "Insufficient balance.");
    }
    tx.update(userRef, { balance: admin.firestore.FieldValue.increment(delta) });
    tx.set(paymentRef, {
      userId: uid,
      userName: snap.data().name ?? "",
      type,
      amount,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });

  return { success: true };
});

// ─── GAME POINTS (server-side) ──────────────────────────────────────────────
// Η εφαρμογή στέλνει τι έπαιξε ο φίλαθλος· ο server ελέγχει το παιχνίδι και
// το ημερήσιο όριο, υπολογίζει τους πόντους, και τα γράφει όλα μαζί:
// game_plays, users.points, points_ledger (αιτία κάθε πόντου) και, στο
// παζλ, user_prizes. Λογική πόντων: functions/game_points.js.
const gamePoints = require("./game_points");

exports.submitGamePlay = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Συνδέσου για να παίξεις.");

  const gameId = String(request.data?.gameId || "");
  if (!gameId) throw new HttpsError("invalid-argument", "Λείπει το παιχνίδι.");

  const gameRef = db.collection("games").doc(gameId);
  const gameSnap = await gameRef.get();
  const game = gameSnap.exists ? gameSnap.data() : null;
  const now = new Date();
  const unavailable = gamePoints.gameUnavailableReason(game, now);
  if (unavailable) throw new HttpsError("failed-precondition", unavailable);

  let questions = null;
  if (game.type === "trivia") {
    const qSnap = await gameRef.collection("questions").get();
    questions = {};
    for (const d of qSnap.docs) questions[d.id] = d.data();
  }

  let result;
  try {
    result = gamePoints.scorePlay(game, request.data, questions);
  } catch (e) {
    throw new HttpsError("invalid-argument", e.message);
  }

  const dailyLimit = Math.max(1, Number(game.dailyLimit) || 1);
  const day = gamePoints.utcDayKey(now);
  const counterRef = db.collection("game_daily").doc(`${uid}_${gameId}_${day}`);
  const userRef = db.collection("users").doc(uid);
  const playRef = db.collection("game_plays").doc();
  const ledgerRef = db.collection("points_ledger").doc();
  const ts = admin.firestore.FieldValue.serverTimestamp();

  await db.runTransaction(async (tx) => {
    const [counterSnap, userSnap] = await Promise.all([tx.get(counterRef), tx.get(userRef)]);
    if (!userSnap.exists) throw new HttpsError("not-found", "Ο χρήστης δεν βρέθηκε.");
    const count = counterSnap.exists ? Number(counterSnap.data().count) || 0 : 0;
    if (count >= dailyLimit) {
      throw new HttpsError(
        "resource-exhausted",
        `Έφτασες το ημερήσιο όριο (${dailyLimit}/μέρα). Δοκίμασε αύριο!`
      );
    }
    const user = userSnap.data();

    tx.set(counterRef, { userId: uid, gameId, day, count: count + 1, updatedAt: ts }, { merge: true });
    tx.set(playRef, {
      userId: uid,
      userName: user.name || "",
      gameId,
      gameTitle: game.title || "",
      gameType: game.type,
      pointsWon: result.points,
      ...result.details,
      source: "server",
      playedAt: ts,
    });
    if (result.points > 0) {
      tx.update(userRef, { points: admin.firestore.FieldValue.increment(result.points) });
      tx.set(ledgerRef, {
        userId: uid,
        delta: result.points,
        reason: `game_${game.type}`,
        gameId,
        playId: playRef.id,
        clubId: user.clubId || null,
        createdAt: ts,
      });
    }
    const prize = result.prize;
    if (prize) {
      const isPoints = (prize.type || "points") === "points";
      const prizeDoc = {
        userId: uid,
        gameId,
        gameTitle: game.title || "",
        gameType: game.type,
        prizeTitle: prize.title || "",
        prizeEmoji: prize.emoji || "🎁",
        prizeType: prize.type || "points",
        pointsValue: Number(prize.pointsValue) || 0,
        description: prize.description || "",
        wonAt: ts,
        status: isPoints ? "redeemed" : "pending",
      };
      for (const k of ["photoUrl", "digitalContent", "redeemByDate"]) {
        if (prize[k] != null) prizeDoc[k] = prize[k];
      }
      tx.set(db.collection("user_prizes").doc(), prizeDoc);
    }
  });

  return {
    pointsWon: result.points,
    ...result.details,
    prize: result.prize
      ? { title: result.prize.title || "", emoji: result.prize.emoji || "🎁", type: result.prize.type || "points" }
      : null,
  };
});

// ─── POINTS ACTIONS (server-side) ───────────────────────────────────────────
// Οι κανόνες Firestore δεν αφήνουν την εφαρμογή να αλλάζει πόντους, σερί ή
// πρώτα βήματα. Αυτές οι τρεις συναρτήσεις είναι ο μόνος δρόμος, και κάθε
// αλλαγή γράφεται και στο points_ledger. Λογική: functions/points_actions.js.
const pointsActions = require("./points_actions");

exports.claimFirstStep = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Συνδέσου πρώτα.");
  const key = String(request.data?.key || "");
  const amount = pointsActions.FIRST_STEPS[key];
  if (!amount) throw new HttpsError("invalid-argument", "Άγνωστο βήμα.");

  const userRef = db.collection("users").doc(uid);
  const ledgerRef = db.collection("points_ledger").doc();
  const pointsWon = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) throw new HttpsError("not-found", "Ο χρήστης δεν βρέθηκε.");
    const user = snap.data();
    if (user.firstSteps && user.firstSteps[key] === true) return 0;
    tx.update(userRef, {
      points: admin.firestore.FieldValue.increment(amount),
      [`firstSteps.${key}`]: true,
    });
    tx.set(ledgerRef, {
      userId: uid,
      delta: amount,
      reason: `first_step_${key}`,
      clubId: user.clubId || null,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return amount;
  });
  return { pointsWon };
});

exports.dailyCheckIn = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Συνδέσου πρώτα.");

  const userRef = db.collection("users").doc(uid);
  const ledgerRef = db.collection("points_ledger").doc();
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) throw new HttpsError("not-found", "Ο χρήστης δεν βρέθηκε.");
    const user = snap.data();
    const last = user.lastLoginAt && user.lastLoginAt.toDate ? user.lastLoginAt.toDate() : null;
    const next = pointsActions.nextCheckIn(last, user.streak, new Date());
    if (!next) return null;
    const ts = admin.firestore.FieldValue.serverTimestamp();
    tx.update(userRef, {
      streak: next.newStreak,
      points: admin.firestore.FieldValue.increment(next.bonusPoints),
      lastLoginAt: ts,
    });
    tx.set(ledgerRef, {
      userId: uid,
      delta: next.bonusPoints,
      reason: "daily_streak",
      streak: next.newStreak,
      clubId: user.clubId || null,
      createdAt: ts,
    });
    return next;
  });
  return { result };
});

exports.redeemReward = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Συνδέσου πρώτα.");
  const rewardId = String(request.data?.rewardId || "");
  if (!rewardId) throw new HttpsError("invalid-argument", "Λείπει η ανταμοιβή.");

  const rewardRef = db.collection("rewards").doc(rewardId);
  const userRef = db.collection("users").doc(uid);
  const ledgerRef = db.collection("points_ledger").doc();
  const cost = await db.runTransaction(async (tx) => {
    const [rewardSnap, userSnap] = await Promise.all([tx.get(rewardRef), tx.get(userRef)]);
    if (!userSnap.exists) throw new HttpsError("not-found", "Ο χρήστης δεν βρέθηκε.");
    const reward = rewardSnap.exists ? rewardSnap.data() : null;
    const user = userSnap.data();
    const reason = pointsActions.redeemBlockReason(reward, user.points);
    if (reason) throw new HttpsError("failed-precondition", reason);
    const c = Number(reward.pointsCost);
    tx.update(userRef, { points: admin.firestore.FieldValue.increment(-c) });
    tx.set(ledgerRef, {
      userId: uid,
      delta: -c,
      reason: "reward_redeem",
      rewardId,
      rewardTitle: reward.title || "",
      rewardClubId: reward.clubId || null,
      clubId: user.clubId || null,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return c;
  });
  return { pointsSpent: cost };
});
