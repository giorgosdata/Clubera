'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { planSeed, clubDoc } = require('../src/seed_clubs');

const seed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'seeds', 'eps_trikalon.json'), 'utf8'));

test('ΕΠΣ Τρικάλων: 45 σύλλογοι, χωρίς διπλούς', () => {
  const { create, skip } = planSeed(seed, []);
  assert.strictEqual(create.length, 45);
  assert.strictEqual(skip.length, 0);
});

test('υπάρχων σύλλογος δεν δημιουργείται ξανά (με ή χωρίς Α.Ο.)', () => {
  const { create, skip } = planSeed(seed, [{ id: 'x1', name: 'ΜΕΤΕΩΡΑ', assocId: null }]);
  assert.strictEqual(create.length, 44);
  assert.match(skip[0].reason, /υπάρχει ήδη/);
});

test('ο σύλλογος ξεκινά άδειος, με κωδικό πρόσκλησης, χωρίς admin', () => {
  const d = clubDoc(seed, 'Α.Ο. Πύργου', seed.competitions[0], 'now');
  assert.strictEqual(d.adminUid, null);
  assert.strictEqual(d.assocId, 'eps_trikalon');
  assert.strictEqual(d.competitionId, 'eps_trikalon_a');
  assert.match(d.inviteCode, /^[A-Z0-9]{6}$/);
  assert.strictEqual(d.points, undefined);
});

test('ίδιο όνομα σε άλλη ΕΠΣ δεν μετράει ως διπλός (Α.Ο. Πύργου Κυκλάδων)', () => {
  const { create, skip } = planSeed(seed, [{ id: 'k1', name: 'Α.Ο. ΠΥΡΓΟΥ', assocId: 'eps_kykladon' }]);
  assert.strictEqual(create.length, 45);
  assert.strictEqual(skip.length, 0);
});

test('ίδιο όνομα στην ίδια ΕΠΣ μετράει ως διπλός', () => {
  const { create } = planSeed(seed, [{ id: 't1', name: 'Α.Ο. ΠΥΡΓΟΥ', assocId: 'eps_trikalon' }]);
  assert.strictEqual(create.length, 44);
});
