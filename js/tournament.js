/* Heartfall — four-seat tournament model (pure, deterministic, no DOM).
 *
 * Four seats, each human or AI, play a short championship: a fixed number of
 * full matches, each to the table's target score, on the unchanged rules
 * engine. A human seat's commands arrive from outside (a local player or a
 * remote peer); AI seats are asked through HFRules.aiChoose at that seat's own
 * level. Every command is validated against the seat's controller, so a peer
 * cannot play for an AI seat or out of turn. The tournament state is plain
 * JSON (serialize/deserialize) and replays from its command logs.
 *
 * Championship points per match: 3 to the winner (each tied winner gets 3),
 * 1 to the runner-up(s) whose score is second lowest, 0 otherwise. Ties in
 * the standings break on lower total match score, then on seat order.
 */
(function (root, factory) {
  var Rules = (typeof module === 'object' && module.exports) ? require('./rules.js') : root.HFRules;
  var RNG = (typeof module === 'object' && module.exports) ? require('./rng.js') : root.HFRNG;
  var api = factory(Rules, RNG);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HFTournament = api;
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function (Rules, RNG) {
  'use strict';

  var VERSION = 1;
  var SEATS = 4;
  var TARGETS = [25, 50, 75, 100, 150];
  var LEVELS = ['easy', 'normal', 'hard'];
  var DEFAULT_MATCHES = 3;
  var POINTS_WIN = 3, POINTS_SECOND = 1;

  var INVALID = {
    SEATS: 'need-four-seats',
    KIND: 'bad-seat-kind',
    TARGET: 'bad-target',
    MATCHES: 'bad-match-count',
    DONE: 'tournament-complete',
    NO_MATCH: 'no-match-in-progress',
    MATCH_RUNNING: 'match-in-progress',
    NOT_HUMAN: 'seat-not-human',
    BAD_SEAT: 'wrong-seat'
  };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  // seats: array of 4 { name?, kind: 'human'|'ai', level? }. Returns a state or
  // throws an Error whose message is an INVALID code.
  function create(opts) {
    opts = opts || {};
    var seats = opts.seats || [];
    if (seats.length !== SEATS) throw new Error(INVALID.SEATS);
    var target = opts.target == null ? 100 : opts.target;
    if (TARGETS.indexOf(target) < 0) throw new Error(INVALID.TARGET);
    var matches = opts.matches == null ? DEFAULT_MATCHES : opts.matches;
    if (!Number.isInteger(matches) || matches < 1 || matches > 9) throw new Error(INVALID.MATCHES);
    var norm = seats.map(function (s, i) {
      if (!s || (s.kind !== 'human' && s.kind !== 'ai')) throw new Error(INVALID.KIND);
      return {
        name: typeof s.name === 'string' && s.name ? s.name.slice(0, 24) : 'Seat ' + (i + 1),
        kind: s.kind,
        level: LEVELS.indexOf(s.level) >= 0 ? s.level : 'normal'
      };
    });
    return {
      v: VERSION,
      seed: (opts.seed || 1) >>> 0,
      target: target,
      matchCount: matches,
      seats: norm,
      results: [],        // one finished-match record each
      game: null,         // the match in progress (a Rules state) or null
      complete: false
    };
  }

  function matchSeed(t, index) {
    return RNG.hashString(t.seed + ':heartfall-tournament:' + index);
  }

  // The table's config for match `index`. The passing cycle rotates left,
  // right, across, hold, as in Practice, and the match starts on a fresh cycle.
  function matchConfig(t, index) {
    return {
      id: 'tournament-' + (index + 1), kind: 'tournament', name: 'Championship match ' + (index + 1),
      seed: matchSeed(t, index), players: SEATS, threshold: t.target, maxRounds: 0,
      passCycle: ['left', 'right', 'across', 'none'], passCount: 3,
      eclipseRule: 'others', noPenaltyFirstTrick: true,
      ai: { level: 'normal' }, mechanics: { undo: false, hint: false }
    };
  }

  // Starts the next match. Returns the new tournament state (inputs are never mutated).
  function startMatch(t) {
    if (t.complete) return fail(t, INVALID.DONE);
    if (t.game) return fail(t, INVALID.MATCH_RUNNING);
    var s = clone(t);
    s.game = Rules.createGame(matchConfig(s, s.results.length));
    return { ok: true, state: s };
  }

  function fail(t, reason) { return { ok: false, reason: reason, state: t }; }

  function controller(t, seat) { return t.seats[seat].kind; }

  // Which seat the table is waiting on, and whether it is a human or the AI.
  // During the pass phase any unsubmitted seat may act; game.actor is the first.
  function waitingOn(t) {
    if (!t.game || t.game.terminal) return null;
    return { seat: t.game.actor, kind: controller(t, t.game.actor) };
  }

  // The command an AI seat would play now, at that seat's own level (or null
  // for a human seat / not its turn). Pure: the game state is not touched.
  function aiCommand(t, seat) {
    if (!t.game || t.seats[seat].kind !== 'ai') return null;
    var g = clone(t.game);
    g.cfg.ai = { level: t.seats[seat].level };
    return Rules.aiChoose(g, seat);
  }

  // Applies one command from `seat`. Human seats send their own commands;
  // `source` is 'human' for those and 'ai' when the host asks the AI.
  // A command naming a different seat than the sender, or sent for an AI seat
  // by a human peer, is rejected before the rules see it.
  function apply(t, seat, cmd, source) {
    if (!t.game) return fail(t, INVALID.NO_MATCH);
    if (!Number.isInteger(seat) || seat < 0 || seat >= SEATS) return fail(t, INVALID.BAD_SEAT);
    if (!cmd || (cmd.p != null && cmd.p !== seat)) return fail(t, INVALID.BAD_SEAT);
    if ((source || 'human') === 'human' && t.seats[seat].kind !== 'human') return fail(t, INVALID.NOT_HUMAN);
    var c = Object.assign({}, cmd, { p: seat });
    var r = Rules.applyCommand(t.game, c);
    if (!r.ok) return { ok: false, reason: r.reason, state: t };
    var s = clone(t);
    s.game = r.state;
    s.game.events = [];
    if (r.state.terminal) finishMatch(s);
    return { ok: true, state: s, events: r.events };
  }

  // Runs one AI seat's turn if the table is waiting on an AI seat.
  function stepAI(t) {
    var w = waitingOn(t);
    if (!w) return fail(t, INVALID.NO_MATCH);
    if (w.kind !== 'ai') return fail(t, INVALID.NOT_HUMAN);
    return apply(t, w.seat, aiCommand(t, w.seat), 'ai');
  }

  // Pass phase: seats other than game.actor may still owe passes. Lets the host
  // find every AI seat that can act right now.
  function pendingAiSeats(t) {
    var g = t.game, out = [];
    if (!g || g.terminal) return out;
    for (var p = 0; p < SEATS; p++) {
      if (t.seats[p].kind !== 'ai') continue;
      if (g.phase === 'pass' ? g.actor === p : (g.phase === 'play' && g.actor === p)) out.push(p);
    }
    return out;
  }

  function finishMatch(s, game) {
    if (game) s.game = game;
    var term = s.game.terminal;
    var scores = term.scores.slice();
    var sorted = scores.slice().sort(function (a, b) { return a - b; });
    var best = sorted[0];
    var second = null;
    for (var i = 0; i < sorted.length; i++) if (sorted[i] > best) { second = sorted[i]; break; }
    var pts = scores.map(function (sc) {
      if (sc === best) return POINTS_WIN;
      return second !== null && sc === second ? POINTS_SECOND : 0;
    });
    s.results.push({
      match: s.results.length + 1, reason: term.reason, winners: term.winners.slice(),
      scores: scores, points: pts, rounds: s.game.round
    });
    s.game = null;
    if (s.results.length >= s.matchCount) s.complete = true;
  }

  // Records a finished match played outside apply() (the host drives the table
  // itself): returns a new state with the result added and the table cleared.
  function recordMatch(t, game) {
    if (!game || !game.terminal) return fail(t, INVALID.NO_MATCH);
    if (t.complete) return fail(t, INVALID.DONE);
    var s = clone(t);
    finishMatch(s, game);
    return { ok: true, state: s };
  }

  // Standings: championship points, then lower total score, then seat order.
  function standings(t) {
    var rows = t.seats.map(function (seat, i) {
      var pts = 0, total = 0, wins = 0;
      t.results.forEach(function (r) {
        pts += r.points[i]; total += r.scores[i];
        if (r.winners.indexOf(i) >= 0) wins++;
      });
      return { seat: i, name: seat.name, kind: seat.kind, points: pts, total: total, wins: wins };
    });
    rows.sort(function (a, b) { return b.points - a.points || a.total - b.total || a.seat - b.seat; });
    var rank = 0;
    rows.forEach(function (row, i) {
      var prev = rows[i - 1];
      if (!prev || prev.points !== row.points || prev.total !== row.total) rank = i + 1;
      row.rank = rank;
    });
    return rows;
  }

  // Seats sharing first place once the championship is over (else []).
  function champions(t) {
    if (!t.complete) return [];
    return standings(t).filter(function (r) { return r.rank === 1; }).map(function (r) { return r.seat; });
  }

  function serialize(t) { return JSON.stringify(t); }
  function deserialize(json) {
    var t = JSON.parse(json);
    if (!t || t.v !== VERSION) throw new Error('unsupported tournament version');
    return t;
  }

  return {
    VERSION: VERSION, SEATS: SEATS, TARGETS: TARGETS, LEVELS: LEVELS, INVALID: INVALID,
    POINTS_WIN: POINTS_WIN, POINTS_SECOND: POINTS_SECOND,
    create: create, matchConfig: matchConfig, startMatch: startMatch, waitingOn: waitingOn,
    aiCommand: aiCommand, apply: apply, stepAI: stepAI, pendingAiSeats: pendingAiSeats,
    recordMatch: recordMatch, standings: standings, champions: champions, serialize: serialize, deserialize: deserialize
  };
});
