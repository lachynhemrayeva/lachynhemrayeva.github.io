/*
 * Robustness analyses built on the deterministic mean-field model.
 *
 * - runOAT: one-at-a-time parameter scan comparing once-daily vs twice-daily.
 * - runGrid: two-parameter grid and direction of the daily-minus-twice
 *   difference.
 * - runParameterUncertainty: Latin-hypercube draws over declared parameter
 *   ranges. This is parameter uncertainty, not finite-population stochasticity
 *   and not a confidence interval for a real patient population.
 */
(function (root, factory) {
  'use strict';
  const api = factory(root.ResistanceModel || (typeof require === 'function' ? require('./model.js') : null));
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.ResistanceAnalysis = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (RM) {
  'use strict';

  if (!RM) {
    throw new Error('ResistanceModel is required before analysis.js.');
  }

  const KEY_META = Object.freeze({
    log10InitialResistantFraction: Object.freeze({ label: '初始耐药菌占比（log₁₀）', kind: 'log-fraction' }),
    fitnessCost: Object.freeze({ label: '耐药生长代价', kind: 'fraction' }),
    halfLifeA: Object.freeze({ label: '药物A半衰期', kind: 'hours' }),
    killRateA: Object.freeze({ label: '药物A杀伤强度', kind: 'number' }),
    relativeSusceptibility: Object.freeze({ label: '耐药菌相对敏感度', kind: 'fraction' }),
    halfLifeB: Object.freeze({ label: '药物B半衰期', kind: 'hours' }),
    killRateB: Object.freeze({ label: '药物B杀伤强度', kind: 'number' }),
    mutationRateLog10: Object.freeze({ label: '突变率（log₁₀）', kind: 'log-rate' }),
    conjugationRate: Object.freeze({ label: '水平转移系数 β', kind: 'number' }),
    immuneActivation: Object.freeze({ label: '免疫激活强度 α', kind: 'number' }),
    immuneKilling: Object.freeze({ label: '免疫杀伤强度 γ', kind: 'number' })
  });

  /**
   * Declared uncertainty ranges for the parameter-uncertainty experiment.
   * These are deliberately narrower than the sliders' exploration bounds and
   * are teaching assumptions, not estimates from a particular clinical study.
   */
  const UNCERTAINTY_RANGES = Object.freeze({
    log10InitialResistantFraction: Object.freeze({ min: -5, max: -2, label: '初始耐药占比' }),
    fitnessCost: Object.freeze({ min: 0.05, max: 0.35, label: '耐药生长代价' }),
    halfLifeA: Object.freeze({ min: 12, max: 36, label: '药物A半衰期' }),
    killRateA: Object.freeze({ min: 0.75, max: 2.25, label: '药物A杀伤强度' }),
    relativeSusceptibility: Object.freeze({ min: 0.05, max: 0.25, label: '耐药菌相对敏感度' }),
    halfLifeB: Object.freeze({ min: 6, max: 24, label: '药物B半衰期' }),
    killRateB: Object.freeze({ min: 0.6, max: 1.8, label: '药物B杀伤强度' }),
    mutationRateLog10: Object.freeze({ min: -8, max: -5, label: '突变率' }),
    conjugationRate: Object.freeze({ min: 0.05, max: 0.5, label: '水平转移系数' }),
    immuneActivation: Object.freeze({ min: 0.2, max: 0.6, label: '免疫激活强度' }),
    immuneKilling: Object.freeze({ min: 0.5, max: 2.5, label: '免疫杀伤强度' })
  });

  function linspace(min, max, count) {
    if (count === 1) {
      return [min];
    }
    const values = [];
    for (let i = 0; i < count; i += 1) {
      values.push(min + ((max - min) * i) / (count - 1));
    }
    return values;
  }

  function activeParameterKeys(settings) {
    const keys = [];
    if (!settings.initialResistanceZero) {
      keys.push('log10InitialResistantFraction');
    }
    keys.push('fitnessCost', 'halfLifeA', 'killRateA', 'relativeSusceptibility');
    if (settings.multidrugEnabled) {
      keys.push('halfLifeB', 'killRateB');
    }
    if (settings.mutationEnabled) {
      keys.push('mutationRateLog10');
    }
    if (settings.hgtEnabled) {
      keys.push('conjugationRate');
    }
    if (settings.immuneEnabled) {
      keys.push('immuneActivation', 'immuneKilling');
    }
    return keys;
  }

  function comparisonMetrics(daily, twice) {
    const dLog = daily.summary.log10Reduction - twice.summary.log10Reduction;
    const dR = daily.summary.endResistantFraction - twice.summary.endResistantFraction;
    return {
      dLog,
      dR,
      dailyTotalRelative: daily.summary.endRelativeLoad,
      twiceTotalRelative: twice.summary.endRelativeLoad,
      dailyResistantFraction: daily.summary.endResistantFraction,
      twiceResistantFraction: twice.summary.endResistantFraction
    };
  }

  function runOAT(settings, key, points) {
    if (!KEY_META[key] || !RM.BOUNDS[key]) {
      throw new Error('Unsupported sensitivity parameter: ' + key);
    }
    const n = points || 17;
    const bounds = RM.BOUNDS[key];
    const xs = linspace(bounds.min, bounds.max, n);
    const rows = [];
    for (const x of xs) {
      const current = Object.assign({}, settings, { [key]: x });
      const daily = RM.simulateDeterministic(current, 'daily');
      const twice = RM.simulateDeterministic(current, 'twice');
      const compared = comparisonMetrics(daily, twice);
      rows.push({
        x,
        dailyTotalRelative: compared.dailyTotalRelative,
        twiceTotalRelative: compared.twiceTotalRelative,
        dailyResistantFraction: compared.dailyResistantFraction,
        twiceResistantFraction: compared.twiceResistantFraction,
        dailyLogReduction: daily.summary.log10Reduction,
        twiceLogReduction: twice.summary.log10Reduction,
        dLog: compared.dLog,
        dR: compared.dR
      });
    }
    return {
      key,
      label: KEY_META[key].label,
      kind: KEY_META[key].kind,
      bounds,
      xs,
      rows
    };
  }

  function metricAt(settings, schedule) {
    const run = RM.simulateDeterministic(settings, schedule);
    return {
      logReduction: run.summary.log10Reduction,
      resistantFraction: run.summary.endResistantFraction,
      totalRelative: run.summary.endRelativeLoad
    };
  }

  function runGrid(settings, xKey, yKey, gridSize) {
    if (!KEY_META[xKey] || !KEY_META[yKey] || xKey === yKey) {
      throw new Error('Grid requires two distinct supported parameters.');
    }
    const n = gridSize || 9;
    const xBounds = RM.BOUNDS[xKey];
    const yBounds = RM.BOUNDS[yKey];
    const xs = linspace(xBounds.min, xBounds.max, n);
    const ys = linspace(yBounds.min, yBounds.max, n);
    const cells = [];
    for (let yi = 0; yi < ys.length; yi += 1) {
      const row = [];
      for (let xi = 0; xi < xs.length; xi += 1) {
        const current = Object.assign({}, settings, { [xKey]: xs[xi], [yKey]: ys[yi] });
        const daily = metricAt(current, 'daily');
        const twice = metricAt(current, 'twice');
        row.push({
          x: xs[xi],
          y: ys[yi],
          dailyLogReduction: daily.logReduction,
          twiceLogReduction: twice.logReduction,
          dLog: daily.logReduction - twice.logReduction,
          dailyResistantFraction: daily.resistantFraction,
          twiceResistantFraction: twice.resistantFraction,
          dR: daily.resistantFraction - twice.resistantFraction
        });
      }
      cells.push(row);
    }
    return {
      xKey,
      yKey,
      xLabel: KEY_META[xKey].label,
      yLabel: KEY_META[yKey].label,
      xs,
      ys,
      cells
    };
  }

  function latinHypercube(n, dims, rng) {
    const rows = Array.from({ length: n }, () => new Array(dims.length));
    for (let d = 0; d < dims.length; d += 1) {
      const permutation = Array.from({ length: n }, (_, i) => i);
      for (let i = n - 1; i > 0; i -= 1) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = permutation[i];
        permutation[i] = permutation[j];
        permutation[j] = tmp;
      }
      for (let i = 0; i < n; i += 1) {
        const u = (permutation[i] + rng()) / n;
        rows[i][d] = dims[d].min + (dims[d].max - dims[d].min) * u;
      }
    }
    return rows;
  }

  function runParameterUncertainty(settings, draws, seed) {
    const n = draws || 160;
    const keys = Object.keys(UNCERTAINTY_RANGES).filter((key) => {
      return activeParameterKeys(settings).includes(key);
    });
    if (keys.length === 0) {
      throw new Error('No parameters enabled for uncertainty analysis.');
    }
    const dims = keys.map((key) => UNCERTAINTY_RANGES[key]);
    const rng = RM.mulberry32((seed || settings.seed || 20261230) >>> 0);
    const lhs = latinHypercube(n, dims, rng);
    const dLogs = [];
    const dRs = [];
    const probabilities = {
      dailyLowerTotal: 0,
      dailyHigherResistance: 0,
      both: 0,
      dailyBetterBoth: 0
    };
    const numericSettings = RM.normalizeSettings(settings);
    for (let i = 0; i < n; i += 1) {
      const draw = Object.assign({}, numericSettings);
      keys.forEach((key, index) => {
        draw[key] = lhs[i][index];
      });
      const daily = RM.simulateDeterministic(draw, 'daily');
      const twice = RM.simulateDeterministic(draw, 'twice');
      const dLog = daily.summary.log10Reduction - twice.summary.log10Reduction;
      const dR = daily.summary.endResistantFraction - twice.summary.endResistantFraction;
      dLogs.push(dLog);
      dRs.push(dR);
      if (dLog > 0) probabilities.dailyLowerTotal += 1;
      if (dR > 0) probabilities.dailyHigherResistance += 1;
      if (dLog > 0 && dR > 0) probabilities.both += 1;
      if (dLog > 0 && dR < 0) probabilities.dailyBetterBoth += 1;
    }
    const probabilitySummary = {};
    for (const key of Object.keys(probabilities)) {
      const ci = RM.wilsonInterval(probabilities[key], n);
      probabilitySummary[key] = {
        count: probabilities[key],
        probability: probabilities[key] / n,
        lower: ci.lower,
        upper: ci.upper
      };
    }
    return {
      n,
      keys,
      ranges: keys.map((key) => Object.assign({ key, label: UNCERTAINTY_RANGES[key].label }, UNCERTAINTY_RANGES[key])),
      probabilities: probabilitySummary,
      dLogQuantiles: RM.quantileStats(dLogs),
      dRQuantiles: RM.quantileStats(dRs),
      dLogs,
      dRs
    };
  }

  return {
    KEY_META,
    UNCERTAINTY_RANGES,
    linspace,
    activeParameterKeys,
    runOAT,
    runGrid,
    runParameterUncertainty
  };
});
