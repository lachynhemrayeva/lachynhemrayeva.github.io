'use strict';

const assert = require('node:assert/strict');
const RM = require('../model.js');
const D = RM.DEFAULTS;

let passed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('PASS  ' + name);
  } catch (error) {
    console.error('FAIL  ' + name);
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  }
}

function approx(actual, expected, tolerance, message) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    (message || 'approx') + ': expected ' + expected + ' ± ' + tolerance + ', got ' + actual
  );
}

function simulate(overrides, schedule) {
  return RM.simulateDeterministic(Object.assign({}, D, overrides), schedule || 'daily');
}

test('four schedules have the expected events, doses and skipped day', () => {
  const expected = { daily: 6, twice: 12, missed: 5, none: 0 };
  for (const [id, count] of Object.entries(expected)) {
    const doses = RM.buildDoses(id);
    assert.equal(doses.length, count, id + ' event count');
    const total = doses.reduce((sum, event) => sum + event.amount, 0);
    approx(total, RM.SCHEDULES[id].totalDose, 1e-12, id + ' total dose');
  }
  assert.deepEqual(
    RM.buildDoses('missed').map((event) => event.time),
    [0, 1, 3, 4, 5]
  );
  assert.deepEqual(
    RM.buildDrugDoses('daily', 2).map((drug) => drug.reduce((sum, event) => sum + event.amount, 0)),
    [6, 6]
  );
});

test('default core deterministic result is reproduced with expected values', () => {
  const run = simulate({});
  const s = run.summary;
  assert.equal(run.mode, 'deterministic');
  assert.equal(run.series.length, 301);
  assert.equal(run.context.G, 2);
  approx(run.series[0].total, RM.CONSTANTS.INITIAL_TOTAL, 1e-12);
  approx(run.series[0].resistantFraction, 1e-4, 1e-12);
  approx(s.endRelativeLoad, 0.03553, 3e-4);
  approx(s.endResistantFraction, 0.29416, 5e-4);
  approx(s.log10Reduction, 1.449, 5e-3);
  assert.equal(s.reachedTarget, true);
  for (const point of run.series) {
    for (const key of ['sensitive', 'resistant', 'total', 'resistantFraction', 'immune']) {
      assert.ok(Number.isFinite(point[key]), key + ' must be finite');
      assert.ok(point[key] >= 0, key + ' must be non-negative');
    }
    assert.equal(point.antibiotic.length, 1);
    assert.ok(Number.isFinite(point.antibiotic[0]) && point.antibiotic[0] >= 0);
    approx(point.total, point.sensitive + point.resistant, 1e-12);
  }
});

test('default equal-total schedules differ; once-daily has lower burden but higher resistant fraction', () => {
  const daily = simulate({}, 'daily').summary;
  const twice = simulate({}, 'twice').summary;
  approx(daily.totalDosePerDrug, twice.totalDosePerDrug, 1e-12);
  assert.ok(daily.endRelativeLoad < twice.endRelativeLoad);
  assert.ok(daily.endResistantFraction > twice.endResistantFraction);
});

test('default missed-dose scenario has higher burden and lower resistant fraction than daily', () => {
  const daily = simulate({}, 'daily').summary;
  const missed = simulate({}, 'missed').summary;
  assert.ok(missed.endRelativeLoad > daily.endRelativeLoad);
  assert.ok(missed.endResistantFraction < daily.endResistantFraction);
  assert.equal(missed.reachedTarget, false);
});

test('target status: daily and twice reach the line; missed and no-drug do not', () => {
  assert.equal(simulate({}, 'daily').summary.reachedTarget, true);
  assert.equal(simulate({}, 'twice').summary.reachedTarget, true);
  assert.equal(simulate({}, 'missed').summary.reachedTarget, false);
  assert.equal(simulate({}, 'none').summary.reachedTarget, false);
});

test('no-drug control: costly resistance declines; neutral resistance stays unchanged', () => {
  const costly = simulate({}, 'none').summary;
  assert.ok(costly.endResistantFraction < 1e-4);
  const neutral = simulate({ fitnessCost: 0 }, 'none').summary;
  approx(neutral.endResistantFraction, 1e-4, 1e-10);
  approx(simulate({ fitnessCost: 0 }, 'none').series[0].resistantFraction, 1e-4, 1e-12);
});

test('mutation module: zero initial resistance stays zero without mutation and emerges with it', () => {
  const off = simulate({ initialResistanceZero: true, mutationEnabled: false }, 'daily');
  assert.ok(off.series.every((point) => point.resistant === 0));
  const on = simulate({ initialResistanceZero: true, mutationEnabled: true }, 'daily');
  assert.ok(on.summary.endResistantFraction > 0);
  assert.ok(on.summary.endResistantFraction > 0.001);
  assert.ok(on.summary.endResistantFraction < 0.05);
});

test('HGT module transfers resistance when donor and recipient coexist', () => {
  const base = { fitnessCost: 0, initialResistanceZero: false };
  const off = simulate(Object.assign({}, base, { hgtEnabled: false }), 'none').summary;
  const on = simulate(Object.assign({}, base, { hgtEnabled: true, conjugationRate: 1 }), 'none').summary;
  assert.ok(on.endResistantFraction > off.endResistantFraction * 5);
});

test('mutation and HGT conserve total bacteria when all genotypes have equal growth', () => {
  const base = { fitnessCost: 0, initialResistanceZero: false };
  const reference = simulate(Object.assign({}, base, {}), 'none');
  const withModules = simulate(
    Object.assign({}, base, { mutationEnabled: true, hgtEnabled: true, conjugationRate: 1 }),
    'none'
  );
  for (let i = 0; i < reference.series.length; i += 1) {
    approx(withModules.series[i].total, reference.series[i].total, 1e-8, 'total at step ' + i);
  }
});

test('immune module has no activity when off and lowers burden when on in the no-drug control', () => {
  const off = simulate({}, 'none');
  assert.equal(off.summary.peakImmune, 0);
  assert.ok(off.series.every((point) => point.immune === 0));
  const on = simulate({ immuneEnabled: true }, 'none');
  assert.ok(on.summary.peakImmune > 0.1);
  assert.ok(on.summary.endRelativeLoad < off.summary.endRelativeLoad);
});

test('two-drug genotype space has four states; combination suppresses growth and selects R12', () => {
  const single = simulate({}, 'daily');
  const multi = simulate({ multidrugEnabled: true }, 'daily');
  assert.equal(multi.context.G, 4);
  assert.equal(multi.context.nD, 2);
  assert.equal(multi.summary.endGenotypeFractions.length, 4);
  approx(multi.summary.endGenotypeFractions.reduce((sum, value) => sum + value, 0), 1, 1e-12);
  assert.ok(multi.summary.endRelativeLoad < single.summary.endRelativeLoad);
  assert.ok(multi.summary.endGenotypeFractions[3] > 0.5);
  assert.equal(multi.summary.totalDoseAllDrugs, 2 * multi.summary.totalDosePerDrug);
  approx(multi.summary.totalDosePerDrug, 6, 1e-12);
});

test('settings normalisation bounds values and rejects unknown schedules', () => {
  const normalized = RM.normalizeSettings({
    fitnessCost: 99,
    halfLifeA: -20,
    killRateA: Number.NaN,
    replicates: 7.8,
    seed: 12.6,
    immuneEnabled: 1
  });
  assert.equal(normalized.fitnessCost, 0.5);
  assert.equal(normalized.halfLifeA, 6);
  assert.equal(normalized.killRateA, D.killRateA);
  assert.equal(normalized.replicates, 20);
  assert.equal(normalized.seed, 13);
  assert.equal(normalized.immuneEnabled, true);
  assert.throws(() => RM.simulate(D, 'weekly'), /Unknown dosing schedule/);
  assert.throws(() => RM.buildDoses('weekly'), /Unknown dosing schedule/);
});

test('Poisson sampler has approximately the requested mean', () => {
  const rng = RM.mulberry32(12345);
  let sum = 0;
  const n = 4000;
  for (let i = 0; i < n; i += 1) {
    sum += RM.poisson(50, rng);
  }
  approx(sum / n, 50, 0.8);
});

test('Wilson interval behaves at boundaries and contains the point estimate', () => {
  const half = RM.wilsonInterval(50, 100);
  assert.ok(half.lower < 0.5 && half.upper > 0.5);
  const all = RM.wilsonInterval(100, 100);
  approx(all.estimate, 1, 1e-12);
  assert.ok(all.lower < 1 && all.upper === 1);
  const none = RM.wilsonInterval(0, 100);
  assert.ok(none.lower >= 0 && none.lower < 0.02 && none.upper > 0);
  const empty = RM.wilsonInterval(0, 0);
  assert.equal(empty.lower, null);
});

test('stochastic simulation is reproducible with a fixed seed and changes with another seed', () => {
  const base = Object.assign({}, D, {
    stochastic: true,
    replicates: 20,
    log10CarryingCapacity: 4,
    seed: 11
  });
  const a = RM.simulateStochastic(base, 'daily');
  const b = RM.simulateStochastic(base, 'daily');
  const c = RM.simulateStochastic(Object.assign({}, base, { seed: 12 }), 'daily');
  assert.deepEqual(a.summary, b.summary);
  assert.notEqual(a.summary.targetProbability, c.summary.targetProbability);
  assert.notDeepEqual(a.summary.endTotalCI, c.summary.endTotalCI);
});

test('large-K stochastic median approaches the deterministic result', () => {
  const settings = Object.assign({}, D, {
    stochastic: true,
    replicates: 80,
    log10CarryingCapacity: 10,
    seed: 7
  });
  const stochastic = RM.simulateStochastic(settings, 'daily');
  const deterministic = simulate({}, 'daily');
  assert.ok(
    Math.abs(stochastic.summary.medianEndTotalRelative / deterministic.summary.endRelativeLoad - 1) <
      0.05
  );
  assert.ok(
    Math.abs(
      stochastic.summary.medianEndResistantFraction -
        deterministic.summary.endResistantFraction
    ) < 0.03
  );
});

test('small-K stochastic mode handles extinction and leaves undefined fractions excluded', () => {
  const run = RM.simulateStochastic(
    Object.assign({}, D, {
      stochastic: true,
      replicates: 50,
      log10CarryingCapacity: 4,
      seed: 123
    }),
    'daily'
  );
  assert.ok(run.summary.clearanceProbability > 0);
  const endFractionStats = run.series[run.series.length - 1].resistantFraction;
  assert.ok(endFractionStats.count < run.summary.replicates);
  assert.ok(run.summary.targetProbability >= run.summary.clearanceProbability);
  assert.ok(run.summary.targetCI[0] <= run.summary.targetProbability);
  assert.ok(run.summary.targetCI[1] >= run.summary.targetProbability);
});

test('all modules together run deterministically and stochastically with finite summaries', () => {
  const all = Object.assign({}, D, {
    multidrugEnabled: true,
    mutationEnabled: true,
    hgtEnabled: true,
    immuneEnabled: true
  });
  const deterministic = RM.simulateDeterministic(all, 'daily');
  assert.equal(deterministic.context.G, 4);
  assert.ok(deterministic.summary.peakImmune > 0);
  assert.ok(deterministic.summary.endGenotypeFractions.every(Number.isFinite));
  approx(deterministic.summary.endGenotypeFractions.reduce((s, v) => s + v, 0), 1, 1e-12);

  const stochastic = RM.simulateStochastic(
    Object.assign({}, all, {
      stochastic: true,
      replicates: 20,
      log10CarryingCapacity: 6,
      seed: 99
    }),
    'daily'
  );
  assert.equal(stochastic.mode, 'stochastic');
  assert.ok(stochastic.summary.replicates === 20);
  assert.ok(stochastic.summary.targetProbability >= stochastic.summary.clearanceProbability);
  for (const key of ['targetProbability', 'clearanceProbability', 'resistantDetectProbability']) {
    assert.ok(stochastic.summary[key] >= 0 && stochastic.summary[key] <= 1, key);
  }
  assert.ok(stochastic.series.every((point) => Number.isFinite(point.total.q50)));
});

console.log('\n' + (process.exitCode ? 'Some tests failed.' : 'All ' + passed + ' tests passed.'));
