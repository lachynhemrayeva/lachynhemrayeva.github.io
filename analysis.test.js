'use strict';

const assert = require('node:assert/strict');
const RM = require('../model.js');
const AN = require('../analysis.js');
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

test('active parameters follow enabled modules and zero-resistance switch', () => {
  const core = AN.activeParameterKeys(D);
  assert.ok(core.includes('fitnessCost'));
  assert.ok(!core.includes('halfLifeB'));
  assert.ok(!core.includes('mutationRateLog10'));
  const full = AN.activeParameterKeys(
    Object.assign({}, D, {
      initialResistanceZero: true,
      multidrugEnabled: true,
      mutationEnabled: true,
      hgtEnabled: true,
      immuneEnabled: true
    })
  );
  assert.ok(!full.includes('log10InitialResistantFraction'));
  assert.ok(full.includes('halfLifeB'));
  assert.ok(full.includes('mutationRateLog10'));
  assert.ok(full.includes('conjugationRate'));
  assert.ok(full.includes('immuneKilling'));
});

test('OAT scan returns the requested number of points within bounds', () => {
  const result = AN.runOAT(D, 'fitnessCost', 11);
  assert.equal(result.key, 'fitnessCost');
  assert.equal(result.rows.length, 11);
  assert.equal(result.rows[0].x, RM.BOUNDS.fitnessCost.min);
  assert.equal(result.rows[result.rows.length - 1].x, RM.BOUNDS.fitnessCost.max);
  for (const row of result.rows) {
    assert.ok(Number.isFinite(row.dailyLogReduction));
    assert.ok(Number.isFinite(row.twiceLogReduction));
    assert.ok(Number.isFinite(row.dailyResistantFraction));
    assert.ok(Number.isFinite(row.twiceResistantFraction));
    assert.ok(
      Math.abs(row.dLog - (row.dailyLogReduction - row.twiceLogReduction)) < 1e-12
    );
    assert.ok(
      Math.abs(row.dR - (row.dailyResistantFraction - row.twiceResistantFraction)) < 1e-12
    );
  }
});

test('OAT scan responds to a parameter that is active and is flat when its module is off', () => {
  const on = AN.runOAT(
    Object.assign({}, D, { hgtEnabled: true }),
    'conjugationRate',
    7
  );
  const values = on.rows.map((row) => row.dR);
  assert.ok(Math.max(...values) - Math.min(...values) > 0);

  const mutationOff = AN.runOAT(D, 'mutationRateLog10', 7);
  const offValues = mutationOff.rows.map((row) => row.dR);
  assert.ok(Math.max(...offValues) - Math.min(...offValues) < 1e-12);
});

test('grid scan returns a 7×7 matrix with consistent contrast values', () => {
  const result = AN.runGrid(D, 'fitnessCost', 'halfLifeA', 7);
  assert.equal(result.xs.length, 7);
  assert.equal(result.ys.length, 7);
  assert.equal(result.cells.length, 7);
  for (const row of result.cells) {
    assert.equal(row.length, 7);
    for (const cell of row) {
      assert.ok(Number.isFinite(cell.dLog));
      assert.ok(Number.isFinite(cell.dR));
      assert.ok(Math.abs(cell.dLog - (cell.dailyLogReduction - cell.twiceLogReduction)) < 1e-12);
      assert.ok(
        Math.abs(cell.dR - (cell.dailyResistantFraction - cell.twiceResistantFraction)) < 1e-12
      );
    }
  }
  assert.throws(() => AN.runGrid(D, 'fitnessCost', 'fitnessCost', 5), /distinct/);
});

test('parameter uncertainty is reproducible for a fixed seed and reports valid proportions', () => {
  const result = AN.runParameterUncertainty(D, 40, 12345);
  const again = AN.runParameterUncertainty(D, 40, 12345);
  assert.deepEqual(result.probabilities, again.probabilities);
  assert.equal(result.n, 40);
  assert.ok(result.keys.length >= 4);
  for (const key of ['dailyLowerTotal', 'dailyHigherResistance', 'both', 'dailyBetterBoth']) {
    const record = result.probabilities[key];
    assert.ok(record.count >= 0 && record.count <= 40);
    assert.ok(record.probability >= 0 && record.probability <= 1);
    assert.ok(record.lower <= record.probability + 1e-12);
    assert.ok(record.upper >= record.probability - 1e-12);
  }
  assert.ok(result.dLogQuantiles.q025 <= result.dLogQuantiles.q50);
  assert.ok(result.dLogQuantiles.q50 <= result.dLogQuantiles.q975);
});

console.log('\n' + (process.exitCode ? 'Some analysis tests failed.' : 'All ' + passed + ' analysis tests passed.'));
