'use strict';

// Creates an association, its championships and its clubs (names only) from a
// JSON file in seeds/. Clubs start empty, without a Club Admin, each with an
// invite code, so the club can take over its page.
//
//   node src/seed_clubs.js seeds/eps_trikalon.json
//
// Env: FIREBASE_SERVICE_ACCOUNT (missing -> dry run), SEED_DRY_RUN=1 (force dry run),
//      GITHUB_STEP_SUMMARY (summary table).
// Safe to run again: a club whose name (teamKey) already exists is not created twice.

const fs = require('fs');
const crypto = require('crypto');
const { teamKey } = require('./util');

function inviteCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from(crypto.randomBytes(6), (b) => chars[b % chars.length]).join('');
}

// Pure: decide what to create. existing = [{ id, name, assocId }]
// Only clubs of the same association (or with none) count as the same club:
// many Greek villages share a name (e.g. Α.Ο. Πύργου in Τρίκαλα and Κυκλάδες).
function planSeed(seed, existing) {
  const byKey = new Map();
  const assocId = seed.association.id;
  for (const c of existing) {
    if (c.assocId && c.assocId !== assocId) continue;
    const k = teamKey(c.name);
    if (!k) continue;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(c);
  }
  const create = [];
  const skip = [];
  const seen = new Set();
  for (const comp of seed.competitions) {
    for (const name of comp.clubs) {
      const k = teamKey(name);
      if (seen.has(k)) {
        skip.push({ name, competition: comp.name, reason: 'διπλό στη λίστα' });
        continue;
      }
      seen.add(k);
      const found = byKey.get(k);
      if (found) {
        const where = found.map((c) => `${c.name} (${c.id}${c.assocId ? `, ${c.assocId}` : ''})`).join('; ');
        skip.push({ name, competition: comp.name, reason: `υπάρχει ήδη: ${where}` });
        continue;
      }
      create.push({ name, competition: comp });
    }
  }
  return { create, skip };
}

function clubDoc(seed, name, comp, now) {
  return {
    name,
    city: seed.city || '',
    country: seed.association.country || 'Greece',
    league: comp.name,
    category: 'Α΄ Ομάδα',
    description: '',
    venue: '',
    adminUid: null,
    followers: 0,
    votes: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    goalsFor: 0,
    goalsAgainst: 0,
    logoUrl: null,
    coverUrl: null,
    createdAt: now,
    inviteCode: inviteCode(),
    staffUids: [],
    assocId: seed.association.id,
    assocName: seed.association.name,
    competitionId: comp.id,
    competitionName: comp.name,
    source: 'seed',
  };
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Χρήση: node src/seed_clubs.js seeds/<αρχείο>.json');
  const seed = JSON.parse(fs.readFileSync(file, 'utf8'));
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!json) throw new Error('Λείπει το FIREBASE_SERVICE_ACCOUNT (χρειάζεται και για τη δοκιμή, για να βρει υπάρχοντες συλλόγους).');
  const dry = process.env.SEED_DRY_RUN !== '0';

  const admin = require('firebase-admin');
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(json)) });
  const db = admin.firestore();

  const snap = await db.collection('clubs').select('name', 'assocId').get();
  const existing = snap.docs.map((d) => ({ id: d.id, name: d.get('name'), assocId: d.get('assocId') || null }));
  const { create, skip } = planSeed(seed, existing);

  const lines = [];
  lines.push(`### ${seed.association.name}: ${dry ? 'ΔΟΚΙΜΗ (δεν γράφτηκε τίποτα)' : 'γράφτηκαν στη βάση'}`);
  lines.push(`Σύλλογοι στη βάση πριν: ${existing.length}. Νέοι: ${create.length}. Παραλείφθηκαν: ${skip.length}.`);
  lines.push('', '| Πρωτάθλημα | Σύλλογος | Ενέργεια |', '|---|---|---|');
  for (const c of create) lines.push(`| ${c.competition.name} | ${c.name} | νέος |`);
  for (const s of skip) lines.push(`| ${s.competition} | ${s.name} | ${s.reason} |`);

  if (!dry) {
    const now = admin.firestore.FieldValue.serverTimestamp();
    const batch = db.batch();
    batch.set(db.collection('associations').doc(seed.association.id), {
      name: seed.association.name,
      countryCode: seed.association.countryCode,
      country: seed.association.country,
      updatedAt: now,
    }, { merge: true });
    for (const comp of seed.competitions) {
      batch.set(db.collection('competitions').doc(comp.id), {
        name: comp.name,
        assocId: seed.association.id,
        assocName: seed.association.name,
        countryCode: seed.association.countryCode,
        season: seed.season,
        gender: comp.gender || 'men',
        updatedAt: now,
      }, { merge: true });
    }
    for (const c of create) batch.set(db.collection('clubs').doc(), clubDoc(seed, c.name, c.competition, now));
    await batch.commit();
  }

  const out = lines.join('\n');
  console.log(out);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + '\n');
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  });
}

module.exports = { planSeed, clubDoc };
