import assert from 'node:assert/strict';
import '../js/rng.js';
import '../js/rules.js';
import '../js/content.js';
const Rules = globalThis.HFRules, Content = globalThis.HFContent;
if (!Rules) throw new Error('HFRules not exposed');
for (const players of [2,3,4]) {
  for (let seed = 1; seed <= 5; seed++) {
    const cfg = { id:'t', seed, players, threshold:50, maxRounds:0, passCycle:['left','right','across','none'], passCount:3, eclipseRule:'others', noPenaltyFirstTrick:true, ai:{level:'normal'}, goal:{type:'win',value:0} };
    let g = Rules.createGame(cfg);
    let steps = 0;
    while (!g.terminal && steps < 5000) {
      const cmd = Rules.aiChoose(g, g.actor);
      if (!cmd) throw new Error('no AI cmd, phase='+g.phase+' actor='+g.actor);
      const r = Rules.applyCommand(g, cmd);
      if (!r.ok) throw new Error('AI illegal: '+r.reason+' '+JSON.stringify(cmd));
      g = r.state; steps++;
    }
    if (!g.terminal) throw new Error('match never ended p='+players+' seed='+seed);
    let g2 = Rules.createGame(cfg);
    if (Rules.hashState(g2) !== Rules.hashState(Rules.deserialize(Rules.serialize(g2)))) throw new Error('ser/deser mismatch');
  }
  console.log('players='+players+' ok');
}
// journey + challenge configs all terminate under AI self-play
for (const lv of Content.JOURNEY.concat(Content.CHALLENGES)) {
  let g = Rules.createGame(JSON.parse(JSON.stringify(lv)));
  let steps = 0;
  while (!g.terminal && steps < 8000) {
    const cmd = Rules.aiChoose(g, g.actor);
    if (!cmd) throw new Error(lv.id+': no AI cmd');
    const r = Rules.applyCommand(g, cmd);
    if (!r.ok) throw new Error(lv.id+': AI illegal '+r.reason);
    g = r.state; steps++;
  }
  if (!g.terminal) throw new Error(lv.id+': never terminates');
}
console.log('journey+challenge termination ok');
const practice = { ...Content.PRACTICE[0], seed: 10, maxRounds: 1 };
for (const direction of ['left', 'right', 'none']) {
  const state = Rules.createGame({ ...practice, passCycle: [direction] });
  assert.equal(state.passDir, direction);
  assert.equal(state.phase, direction === 'none' ? 'play' : 'pass');
  assert.equal(Rules.passDirection(state.cfg, 4), direction);
}

// The optional queen still cannot be discarded as a first-trick penalty.
for (const enabled of [false, true]) {
  const state = Rules.createGame({ ...practice, queenBreaksHearts: enabled, passCycle: ['none'] });
  Object.assign(state, { actor: 0, trick: [{ p: 3, card: 39 }], hands: [[10, 26], [], [], []] });
  assert.equal(Rules.checkPlay(state, 0, 10), Rules.INVALID.FIRST_TRICK);
  state.firstTrick = false;
  const played = Rules.applyCommand(state, { type: 'play', p: 0, card: 10 });
  assert.equal(played.state.heartsBroken, enabled);
}
for (const jackDiamonds of [true, false]) {
  for (const eclipseRule of ['self', 'others']) {
    const state = Rules.createGame({ ...practice, jackDiamonds, eclipseRule, passCycle: ['none'] });
    const hearts = Array.from({ length: 13 }, (_, i) => 13 + i);
    // End with a diamond trick taken by seat 0, which already has every penalty card.
    Object.assign(state, {
      actor: 3, firstTrick: false, hands: [[], [], [], [34]],
      trick: [{ p: 0, card: 38 }, { p: 1, card: 35 }, { p: 2, card: 27 }],
      taken: [[10, ...hearts], [], [], []],
    });
    const result = Rules.applyCommand(state, { type: 'play', p: 3, card: 34 });
    assert.equal(result.state.stats.eclipses[0], 1);
    assert.deepEqual(result.state.matchScores, eclipseRule === 'self'
      ? [jackDiamonds ? -36 : -26, 0, 0, 0]
      : [jackDiamonds ? -10 : 0, 26, 26, 26]);
  }
}
console.log('rules sanity PASS');
