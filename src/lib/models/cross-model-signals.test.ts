/**
 * Cross-model draw-signal wiring tests.
 *
 * Bug: meta-ensemble.predictMatch() built `initialOutputs` WITHOUT the draw
 * model's result, so cross-model-signals.computeSignals() never saw
 * `modelOutputs.draw` and every `signals.fromDraw` refinement (DC, BTTS,
 * goals) was dead code. These tests prove the draw model output now flows
 * into computeSignals/refinePredictions.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const crossSignals = require("../../../worker/models/cross-model-signals.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const metaEnsemble = require("../../../worker/models/meta-ensemble.js");

// Minimal feature vector — every model falls back to documented priors for
// missing fields, so this exercises the real orchestration path.
const FEATURES = {
  eloDiff: 40,
  homePPG: 1.8,
  awayPPG: 1.1,
  homeGF: 1.6,
  homeGA: 0.9,
  awayGF: 0.9,
  awayGA: 1.4,
  cleanSheet: 0.35,
  homeWinRate: 0.55,
  awayWinRate: 0.3,
  streak: 2,
  fatigue: 0,
  h2h: 0.5,
  homeGFavg: 1.6,
  homeGAavg: 0.9,
  awayGFavg: 0.9,
  awayGAavg: 1.4,
  leagueAvgGoals: 2.6,
  homeScoresRate: 0.8,
  awayScoresRate: 0.6,
  homeConcedesRate: 0.5,
  awayConcedesRate: 0.7,
};

describe("cross-model-signals — draw channel", () => {
  test("computeSignals emits fromDraw when modelOutputs.draw is present", () => {
    const signals = crossSignals.computeSignals({
      draw: {
        drawProb: 0.34,
        features: { lowScoringSignal: 0.8, tightMatchSignal: 0.9 },
      },
    });
    expect(signals.fromDraw).toBeDefined();
    expect(signals.fromDraw.likelyDraw).toBe(true);
    expect(signals.fromDraw.veryLikelyDraw).toBe(true);
    expect(signals.fromDraw.lowGoalExpectation).toBe(true);
    expect(signals.fromDraw.tightMatch).toBe(true);
  });

  test("computeSignals emits NO fromDraw when draw output is absent (old bug shape)", () => {
    const signals = crossSignals.computeSignals({
      oneXtwo: { home: 0.5, draw: 0.3, away: 0.2 },
      goals: {},
      btts: {},
      dc: {},
    });
    expect(signals.fromDraw).toBeUndefined();
  });

  test("refinePredictions applies fromDraw refinements to dc/btts/goals", () => {
    const outputs = {
      dc: { dc1X: 0.6, dcX2: 0.6, dc12: 0.5 },
      btts: { bttsYes: 0.6, bttsNo: 0.4 },
      goals: { over25: 0.55, under25: 0.45 },
    };
    const signals = {
      fromDraw: { likelyDraw: true, tightMatch: true, veryLikelyDraw: true },
    };
    // NOTE: refinePredictions shallow-copies the top level but mutates the
    // nested model objects in place — snapshot originals before refining.
    const orig = {
      dc1X: outputs.dc.dc1X,
      dcX2: outputs.dc.dcX2,
      bttsYes: outputs.btts.bttsYes,
      over25: outputs.goals.over25,
    };
    const refined = crossSignals.refinePredictions(outputs, signals);
    expect(refined.dc.dc1X).toBeGreaterThan(orig.dc1X);
    expect(refined.dc.dcX2).toBeGreaterThan(orig.dcX2);
    expect(refined.btts.bttsYes).toBeLessThan(orig.bttsYes);
    expect(refined.goals.over25).toBeLessThan(orig.over25);
  });

  test("meta-ensemble.predictMatch surfaces signals.fromDraw (end-to-end wiring)", () => {
    const result = metaEnsemble.predictMatch({ ...FEATURES }, {});
    // The draw model always runs; its output must reach the signals layer.
    expect(result.signals).toBeDefined();
    expect(result.signals.fromDraw).toBeDefined();
    expect(typeof result.signals.fromDraw.likelyDraw).toBe("boolean");
    // And the draw model detail must still be reported for auditability.
    expect(result.models.draw).toBeDefined();
    expect(typeof result.models.draw.drawProb).toBe("number");
  });
});
