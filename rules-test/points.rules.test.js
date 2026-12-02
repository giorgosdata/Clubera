// Ελέγχει ότι η εφαρμογή ΔΕΝ μπορεί να γράψει μόνη της πόντους.
const fs = require("fs");
const path = require("path");
const {
  initializeTestEnvironment, assertFails, assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { doc, setDoc, updateDoc, addDoc, collection, increment } = require("firebase/firestore");

let env;
beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-clubera",
    firestore: {
      rules: fs.readFileSync(path.join(__dirname, "..", "firestore.rules"), "utf8"),
      host: "127.0.0.1", port: 8080,
    },
  });
});
afterAll(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "users/fan1"), { name: "F", role: "fan", points: 40, streak: 2, balance: 0 });
    await setDoc(doc(db, "users/boss"), { name: "A", role: "admin", points: 0 });
  });
});

const fan = () => env.authenticatedContext("fan1").firestore();

test("ο φίλαθλος δεν αυξάνει τους πόντους του", async () => {
  await assertFails(updateDoc(doc(fan(), "users/fan1"), { points: increment(100) }));
});
test("ο φίλαθλος δεν μειώνει τους πόντους του", async () => {
  await assertFails(updateDoc(doc(fan(), "users/fan1"), { points: 0 }));
});
test("ούτε σερί, πρώτα βήματα, τελευταία είσοδο ή ρόλο", async () => {
  await assertFails(updateDoc(doc(fan(), "users/fan1"), { streak: 99 }));
  await assertFails(updateDoc(doc(fan(), "users/fan1"), { "firstSteps.team": true }));
  await assertFails(updateDoc(doc(fan(), "users/fan1"), { lastLoginAt: new Date(0) }));
  await assertFails(updateDoc(doc(fan(), "users/fan1"), { role: "admin" }));
});
test("αλλάζει όμως το όνομα και τις ομάδες που ακολουθεί", async () => {
  await assertSucceeds(updateDoc(doc(fan(), "users/fan1"), { name: "Νέο", followedClubs: ["c1"] }));
});
test("το token ειδοποιήσεων αποθηκεύεται", async () => {
  await assertSucceeds(setDoc(doc(fan(), "users/fan1"), { fcmToken: "t" }, { merge: true }));
});
test("νέος λογαριασμός μόνο με 0 πόντους και ρόλο fan", async () => {
  const db = env.authenticatedContext("new1").firestore();
  await assertFails(setDoc(doc(db, "users/new1"), { name: "N", role: "fan", points: 500 }));
  await assertFails(setDoc(doc(db, "users/new1"), { name: "N", role: "admin", points: 0 }));
  await assertFails(setDoc(doc(db, "users/new1"), { name: "N", role: "fan", points: 0, streak: 30 }));
  await assertSucceeds(setDoc(doc(db, "users/new1"), { name: "N", role: "fan", points: 0, streak: 0, balance: 0 }));
});
test("η εφαρμογή δεν γράφει παιχνίδια, δώρα ή καταγραφή πόντων", async () => {
  await assertFails(addDoc(collection(fan(), "game_plays"), { userId: "fan1", pointsWon: 100 }));
  await assertFails(addDoc(collection(fan(), "user_prizes"), { userId: "fan1", prizeType: "points" }));
  await assertFails(addDoc(collection(fan(), "points_ledger"), { userId: "fan1", delta: 100 }));
});
test("ο admin αλλάζει πόντους", async () => {
  const db = env.authenticatedContext("boss").firestore();
  await assertSucceeds(updateDoc(doc(db, "users/fan1"), { points: 10 }));
});
