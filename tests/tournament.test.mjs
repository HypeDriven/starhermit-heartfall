import assert from 'node:assert/strict';
import test from 'node:test';
import '../js/rng.js';
import '../js/rules.js';
import '../js/tournament.js';
const Rules = globalThis.HFRules, T = globalThis.HFTournament;

const seats = [
  { name: 'Ana', kind: 'human' }, { name: 'Bo', kind: 'ai', level: 'easy' },
  { name: 'Cy', kind: 'human' }, { name: 'Di', kind: 'ai', level: 'hard' },
];

// A human seat plays what the hint suggests; AI seats play via the host.
function humanCommand(t, seat) {
  const h = Rules.hint(t.game, seat);
  return h.kind === 'pass' ? { type: 'pass', cards: h.cards } : { type: 'play', card: h.card };
}
function playChampionship(t) {
  let guard = 0;
  while (!t.complete && guard++ < 40000) {
    if (!t.game) { t = T.startMatch(t).state; continue; }
    const w = T.waitingOn(t);
    const r = w.kind === 'ai' ? T.stepAI(t) : T.apply(t, w.seat, humanCommand(t, w.seat), 'human');
    assert.ok(r.ok, r.reason);
    t = r.state;
  }
  return t;
}

test('create validates seats, target and match count', () => {
  assert.throws(() => T.create({ seats: seats.slice(0, 3) }), /need-four-seats/);
  assert.throws(() => T.create({ seats, target: 60 }), /bad-target/);
  assert.throws(() => T.create({ seats, matches: 0 }), /bad-match-count/);
  assert.throws(() => T.create({ seats: seats.map((s) => ({ ...s, kind: 'bot' })) }), /bad-seat-kind/);
  const t = T.create({ seats, target: 50, seed: 7 });
  assert.equal(t.matchCount, 3);
  assert.equal(t.seats[1].level, 'easy');
  assert.equal(T.create({ seats: [{ kind: 'ai' }, { kind: 'ai' }, { kind: 'ai' }, { kind: 'ai' }] }).seats[0].level, 'normal');
});

test('a match runs to the table target with four seats', () => {
  let t = T.startMatch(T.create({ seats, target: 25, seed: 3 })).state;
  assert.equal(t.game.players, 4);
  assert.equal(t.game.cfg.threshold, 25);
  assert.equal(T.startMatch(t).reason, T.INVALID.MATCH_RUNNING);
});

test('commands are checked against the seat controller', () => {
  const t = T.startMatch(T.create({ seats, target: 25, seed: 3 })).state;
  const w = T.waitingOn(t);
  // Whoever is up, a human peer may not act for an AI seat, nor name another seat.
  const aiSeat = t.seats.findIndex((s) => s.kind === 'ai');
  assert.equal(T.apply(t, aiSeat, { type: 'pass', cards: [0, 1, 2] }, 'human').reason, T.INVALID.NOT_HUMAN);
  assert.equal(T.apply(t, w.seat, { type: 'pass', p: (w.seat + 1) % 4, cards: [0, 1, 2] }, 'human').reason, T.INVALID.BAD_SEAT);
  assert.equal(T.apply(t, 9, { type: 'pass', cards: [] }, 'human').reason, T.INVALID.BAD_SEAT);
  // The AI seat uses its own level, and stepping refuses a human turn.
  const ai = T.create({ seats: seats.map((s, i) => ({ ...s, kind: i === 1 ? 'ai' : 'human' })), seed: 3 });
  assert.equal(T.stepAI(T.startMatch(ai).state).reason, T.INVALID.NOT_HUMAN);
  // Rules still reject illegal commands from the right sender, leaving state untouched.
  const bad = T.apply(t, w.seat, { type: 'play', card: 0 }, w.kind === 'ai' ? 'ai' : 'human');
  assert.equal(bad.ok, false);
  assert.equal(bad.state, t);
});

test('a full championship finishes with results, standings and a champion', () => {
  const t = playChampionship(T.create({ seats, target: 25, seed: 11 }));
  assert.equal(t.complete, true);
  assert.equal(t.game, null);
  assert.equal(t.results.length, 3);
  for (const r of t.results) {
    assert.equal(r.scores.length, 4);
    assert.ok(Math.max(...r.scores) >= 25);
    assert.ok(r.winners.every((w) => r.scores[w] === Math.min(...r.scores)));
    r.winners.forEach((w) => assert.equal(r.points[w], T.POINTS_WIN));
  }
  const rows = T.standings(t);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].rank, 1);
  assert.deepEqual(T.champions(t).sort(), rows.filter((r) => r.rank === 1).map((r) => r.seat).sort());
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].points >= rows[i].points);
  assert.equal(T.startMatch(t).reason, T.INVALID.DONE);
});

test('championship points: winner 3, runner-up 1, ties share, tiebreak on total score', () => {
  const t = T.startMatch(T.create({ seats, matches: 2, seed: 1 })).state;
  // Fixture: the last trick of a round that pushes seat 1 to the 100 target.
  const g = t.game;
  Object.assign(g, { phase: 'play', actor: 3, firstTrick: false, heartsBroken: true, terminal: null,
    hands: [[], [], [], [34]], trick: [{ p: 0, card: 38 }, { p: 1, card: 35 }, { p: 2, card: 27 }],
    taken: [[], [], [], []], matchScores: [90, 100, 95, 80], players: 4 });
  g.cfg.threshold = 100;
  const done = T.apply(t, 3, { type: 'play', card: 34 }, 'ai');
  assert.ok(done.ok);
  assert.equal(done.state.game, null);
  const r = done.state.results[0];
  assert.deepEqual(r.winners, [3]);
  assert.deepEqual(r.points, [T.POINTS_SECOND, 0, 0, T.POINTS_WIN]);
  // Equal points (seats 1 and 2) break on the lower total score.
  const s = T.deserialize(T.serialize(done.state));
  assert.deepEqual(T.standings(s).map((x) => x.seat), [3, 0, 2, 1]);
});

test('same seed replays the same championship; state round-trips as JSON', () => {
  const a = playChampionship(T.create({ seats, target: 25, seed: 5 }));
  const b = playChampionship(T.create({ seats, target: 25, seed: 5 }));
  assert.deepEqual(a.results, b.results);
  assert.deepEqual(T.deserialize(T.serialize(a)), a);
});

test('recordMatch adds a host-driven finished match', () => {
  const t0 = T.create({ seats, target: 25, seed: 11 });
  assert.equal(T.recordMatch(t0, T.startMatch(t0).state.game).reason, T.INVALID.NO_MATCH);
  let g = T.startMatch(t0).state.game;
  for (let i = 0; i < 40000 && !g.terminal; i++) g = Rules.applyCommand(g, Rules.aiChoose(g, g.actor)).state;
  const r = T.recordMatch(t0, g);
  assert.ok(r.ok);
  assert.equal(r.state.results.length, 1);
  assert.equal(r.state.game, null);
  assert.equal(r.state.results[0].scores.length, 4);
  assert.equal(t0.results.length, 0);
});
