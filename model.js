/*
 * Antibiotic resistance sandbox — full deterministic / stochastic model
 * ============================================================================
 * Teaching and mechanism-exploration model. NOT a clinical prediction tool.
 *
 * Core state: bacterial genotypes (wild type S and one or two resistance loci),
 * up to two antibiotic concentrations, and an inducible immune effector.
 *
 * Resistance genetics
 *   mask bit d = 1: resistant to drug d.
 *   1 drug  -> masks 0 (S), 1 (R)
 *   2 drugs -> masks 0 (S), 1 (R1), 2 (R2), 3 (R12)
 *
 * Deterministic equations (bacterial densities normalised to K = 1)
 *   dB_g/dt = births_g - drug_kill_g - immune_kill_g
 *             - reallocated mutant births + mutation gains
 *             - conjugation loss + conjugation gain
 *   births_g = r_g B_g (1 - N)
 *   r_g      = r_S (1 - fitnessCost)^popcount(mask)
 *   drug_kill_g = B_g * sum_d k_{g,d} A_d
 *   immune_kill_g = gamma * I * B_g
 *   dA_d/dt = -ln(2)/halfLife_d * A_d      (plus bolus doses)
 *   dI/dt   = alpha * N - delta * I
 *
 *   k_{g,d} = kS_d * (s_R if mask has bit d else 1)
 *
 * Extensions
 *   Mutation: a fraction mu of births at a genotype absent for a locus becomes
 *   that one-bit mutant (at most one new locus per birth; no back mutation).
 *   HGT: any resistant donor j can transfer its whole resistance set to a
 *   recipient i that lacks some loci, converting i to i | j at rate
 *   beta * B_j * B_i. Donor is unchanged. This is a deliberately simplified
 *   "conjugative resistance cassette" model.
 *   Immune clearance: one inducible effector I, identical killing on all
 *   bacterial genotypes, saturating only through bacterial growth.
 *
 * Deterministic integration: classical RK4 with dt = 0.001 day.
 *
 * Stochastic mode
 *   Finite-population tau-leaping with absolute carrying capacity K (CFU-
 *   equivalent). Bacterial birth, drug death, immune death, mutation and
 *   conjugation are discrete events. Antibiotic concentration is exact for
 *   bolus dosing and first-order decay; immune activity is a continuous
 *   mean-field variable (hybrid stochastic-deterministic approximation).
 *   Each simulation uses tau = 0.01 day. The reported "95% outcome interval"
 *   is the 2.5–97.5 percentile range over replicates, not a confidence
 *   interval for the mean. Probability intervals are Wilson 95% intervals.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.ResistanceModel = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CONSTANTS = Object.freeze({
    DAYS: 6,
    DET_DT: 0.001,
    STOCH_DT: 0.001,
    SAMPLE_INTERVAL: 0.02,
    INITIAL_TOTAL: 0.01,
    GROWTH_RATE_S: 1.2,
    IMMUNE_DECAY: 1.0,
    TARGET_FRACTION: 0.1
  });

  const BOUNDS = Object.freeze({
    log10InitialResistantFraction: Object.freeze({ min: -5, max: -2, step: 0.1 }),
    fitnessCost: Object.freeze({ min: 0, max: 0.5, step: 0.05 }),
    halfLifeA: Object.freeze({ min: 6, max: 48, step: 1 }),
    killRateA: Object.freeze({ min: 0, max: 2.5, step: 0.05 }),
    relativeSusceptibility: Object.freeze({ min: 0.01, max: 0.5, step: 0.01 }),
    halfLifeB: Object.freeze({ min: 6, max: 48, step: 1 }),
    killRateB: Object.freeze({ min: 0, max: 2.5, step: 0.05 }),
    mutationRateLog10: Object.freeze({ min: -9, max: -4, step: 0.1 }),
    conjugationRate: Object.freeze({ min: 0, max: 1.0, step: 0.01 }),
    immuneActivation: Object.freeze({ min: 0, max: 0.6, step: 0.01 }),
    immuneKilling: Object.freeze({ min: 0, max: 3.0, step: 0.05 }),
    log10CarryingCapacity: Object.freeze({ min: 4, max: 10, step: 0.25 }),
    replicates: Object.freeze({ min: 20, max: 400, step: 10 }),
    seed: Object.freeze({ min: 1, max: 2147483646, step: 1 })
  });

  const DEFAULTS = Object.freeze({
    multidrugEnabled: false,
    mutationEnabled: false,
    hgtEnabled: false,
    immuneEnabled: false,
    stochastic: false,
    initialResistanceZero: false,
    log10InitialResistantFraction: -4,
    fitnessCost: 0.2,
    halfLifeA: 24,
    killRateA: 1.5,
    relativeSusceptibility: 0.1,
    halfLifeB: 12,
    killRateB: 1.2,
    mutationRateLog10: -6,
    conjugationRate: 0.2,
    immuneActivation: 0.6,
    immuneKilling: 2.0,
    log10CarryingCapacity: 8,
    replicates: 100,
    seed: 20261230
  });

  const BOOLEAN_KEYS = Object.freeze([
    'multidrugEnabled',
    'mutationEnabled',
    'hgtEnabled',
    'immuneEnabled',
    'stochastic',
    'initialResistanceZero'
  ]);

  const SCHEDULES = Object.freeze({
    daily: Object.freeze({
      id: 'daily',
      name: '每日一次',
      summary: '6天 × 1单位',
      totalDose: 6,
      equalTotalGroup: true,
      description: '第1—6天每天同一时间给药一次，共6次。'
    }),
    twice: Object.freeze({
      id: 'twice',
      name: '每日两次 · 等总剂量',
      summary: '12次 × 0.5单位',
      totalDose: 6,
      equalTotalGroup: true,
      description: '把每日总药量拆成两次，每12小时给0.5单位，共用12次。'
    }),
    missed: Object.freeze({
      id: 'missed',
      name: '第3天漏服',
      summary: '5次 × 1单位',
      totalDose: 5,
      equalTotalGroup: false,
      description: '原本每日一次，但第3天漏服一次；累计药量少于每日一次组。'
    }),
    none: Object.freeze({
      id: 'none',
      name: '无药对照',
      summary: '0单位',
      totalDose: 0,
      equalTotalGroup: false,
      description: '不给抗生素，只观察耐药代价与自然竞争下的基线变化。'
    })
  });

  const SCHEDULE_IDS = Object.freeze(['daily', 'twice', 'missed', 'none']);
  const GENOTYPE_LABELS = Object.freeze({
    1: Object.freeze(['S · 敏感菌', 'R · 耐药菌']),
    2: Object.freeze(['S · 敏感菌', 'R₁ · 耐A', 'R₂ · 耐B', 'R₁₂ · 双耐'])
  });

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function normalizeSettings(settings) {
    const input = settings && typeof settings === 'object' ? settings : {};
    const normalized = {};
    for (const key of Object.keys(DEFAULTS)) {
      if (BOOLEAN_KEYS.includes(key)) {
        normalized[key] = input[key] === undefined ? DEFAULTS[key] : Boolean(input[key]);
      } else {
        const raw = Number(input[key]);
        const value = Number.isFinite(raw) ? raw : DEFAULTS[key];
        normalized[key] = clamp(value, BOUNDS[key].min, BOUNDS[key].max);
      }
    }
    normalized.replicates = Math.round(normalized.replicates);
    normalized.seed = Math.round(normalized.seed);
    return normalized;
  }

  function popcount(mask) {
    let count = 0;
    let x = mask;
    while (x) {
      count += x & 1;
      x >>>= 1;
    }
    return count;
  }

  function initialGenotypeProbabilities(settings) {
    const nD = settings.multidrugEnabled ? 2 : 1;
    const G = 1 << nD;
    const probs = new Array(G).fill(0);
    const resistantFraction = settings.initialResistanceZero
      ? 0
      : Math.pow(10, settings.log10InitialResistantFraction);
    probs[0] = 1 - resistantFraction;
    const resistantMasks = G - 1;
    for (let mask = 1; mask < G; mask += 1) {
      probs[mask] = resistantFraction / resistantMasks;
    }
    return probs;
  }

  /**
   * Build all molecular/ecological coefficients once per simulation request.
   */
  function buildContext(settings) {
    const nD = settings.multidrugEnabled ? 2 : 1;
    const G = 1 << nD;
    const initialProbs = initialGenotypeProbabilities(settings);
    const growth = new Array(G);
    const kill = Array.from({ length: G }, () => new Array(nD).fill(0));
    const missingLoci = new Array(G).fill(0);
    const enabledDrugs = nD;
    const halfLives = [settings.halfLifeA, settings.halfLifeB];
    const killRates = [settings.killRateA, settings.killRateB];
    const elimination = [];

    for (let d = 0; d < enabledDrugs; d += 1) {
      elimination.push(Math.log(2) / (halfLives[d] / 24));
    }
    for (let mask = 0; mask < G; mask += 1) {
      growth[mask] = CONSTANTS.GROWTH_RATE_S * Math.pow(1 - settings.fitnessCost, popcount(mask));
      missingLoci[mask] = nD - popcount(mask);
      for (let d = 0; d < nD; d += 1) {
        const resistant = (mask & (1 << d)) !== 0;
        kill[mask][d] = killRates[d] * (resistant ? settings.relativeSusceptibility : 1);
      }
    }

    const mutationPairs = [];
    for (let mask = 0; mask < G; mask += 1) {
      for (let d = 0; d < nD; d += 1) {
        if ((mask & (1 << d)) === 0) {
          mutationPairs.push({ from: mask, to: mask | (1 << d) });
        }
      }
    }

    const conjugationPairs = [];
    if (settings.hgtEnabled) {
      for (let donor = 1; donor < G; donor += 1) {
        for (let recipient = 0; recipient < G; recipient += 1) {
          const target = recipient | donor;
          if (target !== recipient) {
            conjugationPairs.push({ donor, recipient, target });
          }
        }
      }
    }

    return {
      nD,
      G,
      K: Math.pow(10, settings.log10CarryingCapacity),
      initialProbs,
      initialResistantFraction: settings.initialResistanceZero
        ? 0
        : Math.pow(10, settings.log10InitialResistantFraction),
      growth,
      kill,
      missingLoci,
      elimination,
      mu: settings.mutationEnabled ? Math.pow(10, settings.mutationRateLog10) : 0,
      beta: settings.hgtEnabled ? settings.conjugationRate : 0,
      immuneAlpha: settings.immuneEnabled ? settings.immuneActivation : 0,
      immuneGamma: settings.immuneEnabled ? settings.immuneKilling : 0,
      immuneDelta: CONSTANTS.IMMUNE_DECAY,
      mutationPairs,
      conjugationPairs,
      genotypeLabels: GENOTYPE_LABELS[nD]
    };
  }

  function buildDoses(scheduleId) {
    if (!Object.prototype.hasOwnProperty.call(SCHEDULES, scheduleId)) {
      throw new Error('Unknown dosing schedule: ' + scheduleId);
    }
    if (scheduleId === 'none') {
      return [];
    }
    const events = [];
    if (scheduleId === 'twice') {
      for (let day = 0; day < CONSTANTS.DAYS; day += 1) {
        events.push({ time: day, amount: 0.5 });
        events.push({ time: day + 0.5, amount: 0.5 });
      }
    } else {
      for (let day = 0; day < CONSTANTS.DAYS; day += 1) {
        if (scheduleId === 'missed' && day === 2) {
          continue;
        }
        events.push({ time: day, amount: 1 });
      }
    }
    return events;
  }

  /**
   * Doses are stored per drug so that both drugs share the selected schedule
   * but can be integrated independently.
   */
  function buildDrugDoses(scheduleId, nDrugs) {
    const events = buildDoses(scheduleId);
    const perDrug = [];
    for (let d = 0; d < nDrugs; d += 1) {
      perDrug.push(events.map((event) => ({ time: event.time, amount: event.amount })));
    }
    return perDrug;
  }

  /* ------------------------------------------------------------------------
     Deterministic model: RK4
  ------------------------------------------------------------------------ */

  function deterministicDerivatives(B, A, I, ctx, settings) {
    const G = ctx.G;
    const nD = ctx.nD;
    const dB = new Array(G).fill(0);
    const dA = new Array(nD).fill(0);
    let total = 0;
    for (let g = 0; g < G; g += 1) {
      total += B[g];
    }
    const growthSpace = Math.max(0, 1 - total);
    const births = new Array(G).fill(0);
    for (let g = 0; g < G; g += 1) {
      births[g] = ctx.growth[g] * B[g] * growthSpace;
      dB[g] += births[g] - births[g] * ctx.mu * ctx.missingLoci[g];
    }
    for (const pair of ctx.mutationPairs) {
      dB[pair.to] += births[pair.from] * ctx.mu;
    }
    for (const pair of ctx.conjugationPairs) {
      const flux = ctx.beta * B[pair.donor] * B[pair.recipient];
      dB[pair.recipient] -= flux;
      dB[pair.target] += flux;
    }
    for (let g = 0; g < G; g += 1) {
      let hazard = ctx.immuneGamma * I;
      for (let d = 0; d < nD; d += 1) {
        hazard += ctx.kill[g][d] * A[d];
      }
      dB[g] -= hazard * B[g];
    }
    for (let d = 0; d < nD; d += 1) {
      dA[d] = -ctx.elimination[d] * A[d];
    }
    const dI = ctx.immuneAlpha * total - ctx.immuneDelta * I;
    return { dB, dA, dI };
  }

  function addScaled(state, delta, scale) {
    state.B = state.B.map((value, index) => value + delta.dB[index] * scale);
    state.A = state.A.map((value, index) => value + delta.dA[index] * scale);
    state.I += delta.dI * scale;
  }

  function normalizedToSample(B, A, I, time, ctx) {
    let total = 0;
    let resistant = 0;
    let doubleResistant = 0;
    for (let g = 0; g < ctx.G; g += 1) {
      total += B[g];
      if (g > 0) {
        resistant += B[g];
      }
      if (g === ctx.G - 1 && ctx.G === 4) {
        doubleResistant = B[g];
      }
    }
    const genotypeFractions = B.map((value) => (total > 0 ? value / total : 0));
    return {
      time,
      total,
      sensitive: B[0],
      resistant,
      resistantFraction: total > 0 ? resistant / total : 0,
      doubleResistantFraction: total > 0 ? doubleResistant / total : 0,
      genotypeFractions,
      antibiotic: A.slice(),
      immune: I
    };
  }

  function trapezoidAUC(times, values) {
    let area = 0;
    for (let i = 1; i < values.length; i += 1) {
      area += 0.5 * (values[i - 1] + values[i]) * (times[i] - times[i - 1]);
    }
    return area;
  }

  function simulateDeterministic(settings, scheduleId) {
    const s = normalizeSettings(settings);
    const ctx = buildContext(s);
    const schedule = SCHEDULES[scheduleId] || SCHEDULES.daily;
    const dosesByDrug = buildDrugDoses(schedule.id, ctx.nD);
    const dt = CONSTANTS.DET_DT;
    const steps = Math.round(CONSTANTS.DAYS / dt);
    const sampleEvery = Math.round(CONSTANTS.SAMPLE_INTERVAL / dt);
    const doseIndex = new Array(ctx.nD).fill(0);
    const series = [];

    const B = ctx.initialProbs.map((p) => p * CONSTANTS.INITIAL_TOTAL);
    const A = new Array(ctx.nD).fill(0);
    let I = 0;

    for (let i = 0; i <= steps; i += 1) {
      const time = i * dt;
      for (let d = 0; d < ctx.nD; d += 1) {
        while (
          doseIndex[d] < dosesByDrug[d].length &&
          dosesByDrug[d][doseIndex[d]].time <= time + 1e-9
        ) {
          A[d] += dosesByDrug[d][doseIndex[d]].amount;
          doseIndex[d] += 1;
        }
      }

      const sampledTime = i * dt;
      if (i % sampleEvery === 0 || i === steps) {
        series.push(normalizedToSample(B, A, I, sampledTime, ctx));
      }
      if (i === steps) {
        break;
      }

      const startState = { B: B.slice(), A: A.slice(), I };
      const k1 = deterministicDerivatives(startState.B, startState.A, startState.I, ctx, s);
      const s2 = { B: startState.B.slice(), A: startState.A.slice(), I: startState.I };
      addScaled(s2, k1, dt / 2);
      const k2 = deterministicDerivatives(s2.B, s2.A, s2.I, ctx, s);
      const s3 = { B: startState.B.slice(), A: startState.A.slice(), I: startState.I };
      addScaled(s3, k2, dt / 2);
      const k3 = deterministicDerivatives(s3.B, s3.A, s3.I, ctx, s);
      const s4 = { B: startState.B.slice(), A: startState.A.slice(), I: startState.I };
      addScaled(s4, k3, dt);
      const k4 = deterministicDerivatives(s4.B, s4.A, s4.I, ctx, s);
      for (let g = 0; g < ctx.G; g += 1) {
        B[g] = Math.max(
          0,
          startState.B[g] + (dt / 6) * (k1.dB[g] + 2 * k2.dB[g] + 2 * k3.dB[g] + k4.dB[g])
        );
      }
      for (let d = 0; d < ctx.nD; d += 1) {
        A[d] = Math.max(
          0,
          startState.A[d] + (dt / 6) * (k1.dA[d] + 2 * k2.dA[d] + 2 * k3.dA[d] + k4.dA[d])
        );
      }
      I = Math.max(
        0,
        startState.I + (dt / 6) * (k1.dI + 2 * k2.dI + 2 * k3.dI + k4.dI)
      );
    }

    const times = series.map((point) => point.time);
    const totals = series.map((point) => point.total);
    const resistantLoads = series.map((point) => point.resistant);
    const initialTotal = CONSTANTS.INITIAL_TOTAL;
    const targetLoad = initialTotal * CONSTANTS.TARGET_FRACTION;
    const final = series[series.length - 1];
    const endTotal = final.total;
    const endResistantFraction = final.resistantFraction;
    let peakResistantFraction = 0;
    let timeToResistantMajority = null;
    let timeToTarget = null;
    for (const point of series) {
      if (point.resistantFraction > peakResistantFraction) {
        peakResistantFraction = point.resistantFraction;
      }
      if (timeToResistantMajority === null && point.resistantFraction >= 0.5) {
        timeToResistantMajority = point.time;
      }
      if (timeToTarget === null && point.total <= targetLoad) {
        timeToTarget = point.time;
      }
    }
    const aucTotal = trapezoidAUC(times, totals);
    const aucResistant = trapezoidAUC(times, resistantLoads);
    const meanRelativeTotal = aucTotal / (initialTotal * CONSTANTS.DAYS);
    const meanRelativeResistant = aucResistant / (initialTotal * CONSTANTS.DAYS);

    return {
      mode: 'deterministic',
      schedule,
      settings: s,
      context: {
        nD: ctx.nD,
        G: ctx.G,
        K: ctx.K,
        genotypeLabels: ctx.genotypeLabels
      },
      dosesByDrug,
      series,
      summary: {
        initialTotal,
        initialResistantFraction: ctx.initialResistantFraction,
        endTotal,
        endRelativeLoad: endTotal / initialTotal,
        log10Reduction: endTotal > 0 ? Math.log10(initialTotal / endTotal) : Infinity,
        endResistantFraction,
        peakResistantFraction,
        endResistantLoad: final.resistant,
        endDoubleResistantFraction: final.doubleResistantFraction,
        endGenotypeFractions: final.genotypeFractions.slice(),
        targetLoad,
        reachedTarget: endTotal <= targetLoad,
        timeToResistantMajority,
        timeToTarget,
        aucTotal,
        aucResistant,
        meanRelativeTotal,
        meanRelativeResistant,
        peakImmune: series.reduce((max, point) => Math.max(max, point.immune), 0),
        peakAntibioticA: series.reduce((max, point) => Math.max(max, point.antibiotic[0] || 0), 0),
        peakAntibioticB:
          ctx.nD > 1
            ? series.reduce((max, point) => Math.max(max, point.antibiotic[1] || 0), 0)
            : null,
        totalDosePerDrug: schedule.totalDose,
        totalDoseAllDrugs: schedule.totalDose * ctx.nD,
        immuneEverActive: s.immuneEnabled && s.immuneKilling !== 0
      }
    };
  }

  /* ------------------------------------------------------------------------
     Random numbers and samplers
  ------------------------------------------------------------------------ */

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function nextRandom() {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function deriveSeed(baseSeed, index) {
    return (Math.imul(index + 1, 0x9e3779b1) + (baseSeed >>> 0)) >>> 0;
  }

  function logGamma(z) {
    const coefficients = [
      0.99999999999980993, 676.5203681218851, -1259.1392167224028,
      771.32342877765313, -176.61502916214059, 12.507343278686905,
      -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
    ];
    if (z < 0.5) {
      return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
    }
    z -= 1;
    let x = coefficients[0];
    for (let i = 1; i < coefficients.length; i += 1) {
      x += coefficients[i] / (z + i);
    }
    const t = z + 7.5;
    return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
  }

  /**
   * Poisson sampler: Knuth for small means, Hörmann's PTRS for lambda >= 10.
   * The transformation-rejection branch is exact in distribution.
   */
  function poisson(lambda, rng) {
    if (!(lambda > 0)) {
      return 0;
    }
    if (lambda < 10) {
      const threshold = Math.exp(-lambda);
      let product = 1;
      let k = 0;
      do {
        k += 1;
        product *= rng();
      } while (product > threshold);
      return k - 1;
    }
    const smu = Math.sqrt(lambda);
    const b = 0.931 + 2.53 * smu;
    const a = -0.059 + 0.02483 * b;
    const invAlpha = 1.1239 + 1.1328 / (b - 3.4);
    const vr = 0.9277 - 3.6224 / (b - 2);
    for (;;) {
      const u = rng() - 0.5;
      const v = rng();
      const us = 0.5 - Math.abs(u);
      const k = Math.floor((2 * a / us + b) * u + lambda + 0.43);
      if (us < 0.07 && v > vr) {
        continue;
      }
      if (k < 0) {
        continue;
      }
      if (us >= 0.07) {
        return k;
      }
      if (v > us) {
        continue;
      }
      if (
        Math.log(v) + Math.log(invAlpha) - Math.log(a / (us * us) + b) <=
        -lambda + k * Math.log(lambda) - logGamma(k + 1)
      ) {
        return k;
      }
    }
  }

  function normal(rng) {
    let u = 0;
    let v = 0;
    while (u === 0) {
      u = rng();
    }
    while (v === 0) {
      v = rng();
    }
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /**
   * Binomial sampler with bounded output. Exact Bernoulli for n < 50,
   * Poisson approximation for rare events, normal approximation otherwise.
   * Used for bounded death channels in tau-leaping.
   */
  function binomial(n, p, rng) {
    if (n <= 0 || p <= 0) {
      return 0;
    }
    if (p >= 1) {
      return n;
    }
    if (n < 50) {
      let k = 0;
      for (let i = 0; i < n; i += 1) {
        if (rng() < p) {
          k += 1;
        }
      }
      return k;
    }
    const mean = n * p;
    if (mean < 10) {
      return Math.min(n, poisson(mean, rng));
    }
    const sd = Math.sqrt(n * p * (1 - p));
    const draw = Math.round(mean + sd * normal(rng));
    return clamp(draw, 0, n);
  }

  function quantile(sorted, q) {
    if (sorted.length === 0) {
      return null;
    }
    if (sorted.length === 1) {
      return sorted[0];
    }
    const position = (sorted.length - 1) * q;
    const lower = Math.floor(position);
    const upper = Math.ceil(position);
    if (lower === upper) {
      return sorted[lower];
    }
    const weight = position - lower;
    return sorted[lower] * (1 - weight) + sorted[upper] * weight;
  }

  function quantileStats(values) {
    const valid = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
    if (valid.length === 0) {
      return { count: 0, mean: null, q025: null, q50: null, q975: null };
    }
    const mean = valid.reduce((sum, value) => sum + value, 0) / valid.length;
    return {
      count: valid.length,
      mean,
      q025: quantile(valid, 0.025),
      q50: quantile(valid, 0.5),
      q975: quantile(valid, 0.975)
    };
  }

  function wilsonInterval(successes, n, z) {
    if (!(n > 0)) {
      return { lower: null, upper: null, estimate: null };
    }
    const zScore = z === undefined ? 1.959963984540054 : z;
    const p = successes / n;
    const z2 = zScore * zScore;
    const denominator = 1 + z2 / n;
    const centre = (p + z2 / (2 * n)) / denominator;
    const halfWidth =
      (zScore * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
    return {
      estimate: p,
      lower: clamp(centre - halfWidth, 0, 1),
      upper: clamp(centre + halfWidth, 0, 1)
    };
  }

  /* ------------------------------------------------------------------------
     Stochastic model: finite-population tau-leaping (hybrid immune/PK)
  ------------------------------------------------------------------------ */

  function multinomialFromProbs(total, probs, rng) {
    const counts = new Array(probs.length).fill(0);
    let remaining = total;
    let remainingProbability = 1;
    for (let i = 0; i < probs.length - 1; i += 1) {
      const conditional = remainingProbability > 0 ? probs[i] / remainingProbability : 0;
      counts[i] = binomial(remaining, clamp(conditional, 0, 1), rng);
      remaining -= counts[i];
      remainingProbability = Math.max(0, remainingProbability - probs[i]);
    }
    counts[counts.length - 1] = remaining;
    return counts;
  }

  function simulateStochasticReplicate(settings, context, schedule, repIndex) {
    const ctx = context;
    const rng = mulberry32(deriveSeed(settings.seed, repIndex));
    const dt = CONSTANTS.STOCH_DT;
    const steps = Math.round(CONSTANTS.DAYS / dt);
    const sampleEvery = Math.round(CONSTANTS.SAMPLE_INTERVAL / dt);
    const sampleCount = Math.round(CONSTANTS.DAYS / CONSTANTS.SAMPLE_INTERVAL) + 1;
    const dosesByDrug = buildDrugDoses(schedule.id, ctx.nD);
    const doseIndex = new Array(ctx.nD).fill(0);
    const initialCells = Math.max(1, Math.round(ctx.K * CONSTANTS.INITIAL_TOTAL));
    let n = multinomialFromProbs(initialCells, ctx.initialProbs, rng);
    let A = new Array(ctx.nD).fill(0);
    let I = 0;

    const samples = {
      time: new Float64Array(sampleCount),
      total: new Float64Array(sampleCount),
      sensitive: new Float64Array(sampleCount),
      resistant: new Float64Array(sampleCount),
      resistantFraction: new Float64Array(sampleCount).fill(NaN),
      genotypeFractions: Array.from({ length: ctx.G }, () => new Float64Array(sampleCount).fill(NaN)),
      immune: new Float64Array(sampleCount),
      antibiotic: Array.from({ length: ctx.nD }, () => new Float64Array(sampleCount))
    };
    let sampleIndex = 0;
    let peakResistantFraction = 0;

    for (let i = 0; i <= steps; i += 1) {
      const time = i * dt;
      for (let d = 0; d < ctx.nD; d += 1) {
        while (
          doseIndex[d] < dosesByDrug[d].length &&
          dosesByDrug[d][doseIndex[d]].time <= time + 1e-9
        ) {
          A[d] += dosesByDrug[d][doseIndex[d]].amount;
          doseIndex[d] += 1;
        }
      }

      if (i % sampleEvery === 0 || i === steps) {
        const totalNow = n.reduce((sum, value) => sum + value, 0);
        let resistantNow = 0;
        for (let g = 1; g < ctx.G; g += 1) {
          resistantNow += n[g];
        }
        samples.time[sampleIndex] = time;
        samples.total[sampleIndex] = totalNow;
        samples.sensitive[sampleIndex] = n[0];
        samples.resistant[sampleIndex] = resistantNow;
        if (totalNow > 0) {
          samples.resistantFraction[sampleIndex] = resistantNow / totalNow;
          if (resistantNow / totalNow > peakResistantFraction) {
            peakResistantFraction = resistantNow / totalNow;
          }
          for (let g = 0; g < ctx.G; g += 1) {
            samples.genotypeFractions[g][sampleIndex] = n[g] / totalNow;
          }
        }
        samples.immune[sampleIndex] = I;
        for (let d = 0; d < ctx.nD; d += 1) {
          samples.antibiotic[d][sampleIndex] = A[d];
        }
        sampleIndex += 1;
      }
      if (i === steps) {
        break;
      }

      const startN = n.slice();
      const totalStart = startN.reduce((sum, value) => sum + value, 0);
      const growthSpace = Math.max(0, 1 - totalStart / ctx.K);

      // Births, including mutation allocation.
      const births = new Array(ctx.G).fill(0);
      for (let g = 0; g < ctx.G; g += 1) {
        if (startN[g] <= 0) {
          continue;
        }
        const meanBirths = ctx.growth[g] * startN[g] * growthSpace * dt;
        if (meanBirths <= 0) {
          continue;
        }
        if (ctx.mu > 0 && ctx.missingLoci[g] > 0) {
          const absent = ctx.missingLoci[g];
          const stayProbability = 1 - ctx.mu * absent;
          births[g] += poisson(meanBirths * stayProbability, rng);
          for (let d = 0; d < ctx.nD; d += 1) {
            if ((g & (1 << d)) === 0) {
              births[g | (1 << d)] += poisson(meanBirths * ctx.mu, rng);
            }
          }
        } else {
          births[g] += poisson(meanBirths, rng);
        }
      }

      // Deaths use start-of-step hazards and the start-of-step population.
      // Sampling deaths before adding births avoids applying a per-step death
      // probability to cells born within the same step.
      const deaths = new Array(ctx.G).fill(0);
      for (let g = 0; g < ctx.G; g += 1) {
        let hazard = ctx.immuneGamma * I;
        for (let d = 0; d < ctx.nD; d += 1) {
          hazard += ctx.kill[g][d] * A[d];
        }
        if (hazard > 0 && startN[g] > 0) {
          const pDeath = -Math.expm1(-hazard * dt);
          deaths[g] = binomial(startN[g], pDeath, rng);
        }
      }

      // Conjugation: donor set transferred as a whole to a recipient.
      const transfers = [];
      if (ctx.beta > 0 && ctx.conjugationPairs.length > 0) {
        for (const pair of ctx.conjugationPairs) {
          if (startN[pair.donor] <= 0 || startN[pair.recipient] <= 0) {
            continue;
          }
          const mean = (ctx.beta * startN[pair.donor] * startN[pair.recipient] * dt) / ctx.K;
          const events = poisson(mean, rng);
          if (events > 0) {
            transfers.push({
              recipient: pair.recipient,
              target: pair.target,
              events
            });
          }
        }
      }
      const outgoingByRecipient = new Array(ctx.G).fill(0);
      for (const transfer of transfers) {
        outgoingByRecipient[transfer.recipient] += transfer.events;
      }
      for (let g = 0; g < ctx.G; g += 1) {
        const available = Math.max(0, startN[g] - deaths[g]);
        if (outgoingByRecipient[g] > available) {
          const scale = available > 0 ? available / outgoingByRecipient[g] : 0;
          for (const transfer of transfers) {
            if (transfer.recipient === g) {
              transfer.events = Math.floor(transfer.events * scale);
            }
          }
        }
      }

      const next = startN.slice();
      for (let g = 0; g < ctx.G; g += 1) {
        next[g] -= deaths[g];
      }
      for (const transfer of transfers) {
        next[transfer.recipient] -= transfer.events;
        next[transfer.target] += transfer.events;
      }
      for (let g = 0; g < ctx.G; g += 1) {
        next[g] += births[g];
      }
      n = next.map((value) => Math.max(0, Math.round(value)));

      // Continuous variables: exact updates for constant N over the step.
      for (let d = 0; d < ctx.nD; d += 1) {
        A[d] *= Math.exp(-ctx.elimination[d] * dt);
      }
      const immuneSource = (ctx.immuneAlpha * totalStart) / ctx.K;
      const decayFactor = Math.exp(-ctx.immuneDelta * dt);
      I = I * decayFactor + (immuneSource / ctx.immuneDelta) * (1 - decayFactor);
    }

    const endTotal = samples.total[sampleCount - 1];
    const endResistant = samples.resistant[sampleCount - 1];
    return {
      samples,
      endpoint: {
        total: endTotal,
        resistant: endResistant,
        totalRelative: endTotal / initialCells,
        resistantFraction: endTotal > 0 ? endResistant / endTotal : null,
        reachedTarget: endTotal <= initialCells * CONSTANTS.TARGET_FRACTION,
        cleared: endTotal === 0,
        resistantDetected: endResistant > 0,
        highResistance: endTotal > 0 && endResistant / endTotal >= 0.5,
        doubleResistantDetected: ctx.G === 4 ? samples.genotypeFractions[3][sampleCount - 1] > 0 : null,
        peakResistantFraction,
        initialCells
      }
    };
  }

  function simulateStochastic(settings, scheduleId) {
    const s = normalizeSettings(settings);
    const ctx = buildContext(s);
    const schedule = SCHEDULES[scheduleId] || SCHEDULES.daily;
    const reps = s.replicates;
    const sampleCount = Math.round(CONSTANTS.DAYS / CONSTANTS.SAMPLE_INTERVAL) + 1;
    const allTotals = Array.from({ length: sampleCount }, () => new Float64Array(reps));
    const allResistant = Array.from({ length: sampleCount }, () => new Float64Array(reps));
    const allRFraction = Array.from({ length: sampleCount }, () => new Float64Array(reps).fill(NaN));
    const allImmune = Array.from({ length: sampleCount }, () => new Float64Array(reps));
    const allGenotypeFractions = Array.from({ length: ctx.G }, () =>
      Array.from({ length: sampleCount }, () => new Float64Array(reps).fill(NaN))
    );
    const allAntibiotic = Array.from({ length: ctx.nD }, () =>
      new Float64Array(sampleCount)
    );
    const endpoints = [];

    for (let rep = 0; rep < reps; rep += 1) {
      const result = simulateStochasticReplicate(s, ctx, schedule, rep);
      endpoints.push(result.endpoint);
      for (let j = 0; j < sampleCount; j += 1) {
        allTotals[j][rep] = result.samples.total[j];
        allResistant[j][rep] = result.samples.resistant[j];
        allRFraction[j][rep] = result.samples.resistantFraction[j];
        allImmune[j][rep] = result.samples.immune[j];
        for (let g = 0; g < ctx.G; g += 1) {
          allGenotypeFractions[g][j][rep] = result.samples.genotypeFractions[g][j];
        }
        if (rep === 0) {
          for (let d = 0; d < ctx.nD; d += 1) {
            allAntibiotic[d][j] = result.samples.antibiotic[d][j];
          }
        }
      }
    }

    const series = [];
    for (let j = 0; j < sampleCount; j += 1) {
      const totalStats = quantileStats(Array.from(allTotals[j]));
      const rStats = quantileStats(Array.from(allRFraction[j]));
      const immuneStats = quantileStats(Array.from(allImmune[j]));
      const genotypeMedians = [];
      const genotypeMeans = [];
      for (let g = 0; g < ctx.G; g += 1) {
        const stats = quantileStats(Array.from(allGenotypeFractions[g][j]));
        genotypeMedians.push(stats.q50);
        genotypeMeans.push(stats.mean);
      }
      series.push({
        time: j * CONSTANTS.SAMPLE_INTERVAL,
        total: totalStats,
        resistant: quantileStats(Array.from(allResistant[j])),
        resistantFraction: rStats,
        immune: immuneStats,
        genotypeFractions: genotypeMedians,
        genotypeMeans,
        antibiotic: allAntibiotic.map((values) => values[j])
      });
    }

    const endTotalRelative = endpoints.map((e) => e.totalRelative);
    const endRFractionValid = endpoints
      .map((e) => e.resistantFraction)
      .filter((value) => value !== null && Number.isFinite(value));
    const peakRFractionValid = endpoints
      .map((e) => e.peakResistantFraction)
      .filter((value) => Number.isFinite(value));
    const endTotalStats = quantileStats(endTotalRelative);
    const endRStats = quantileStats(endRFractionValid);
    const peakRStats = quantileStats(peakRFractionValid);
    const initialTotal = CONSTANTS.INITIAL_TOTAL;
    const targetLoad = initialTotal * CONSTANTS.TARGET_FRACTION;
    const count = (predicate) => endpoints.filter(predicate).length;
    const targetCount = count((e) => e.reachedTarget);
    const clearanceCount = count((e) => e.cleared);
    const resistantDetectCount = count((e) => e.resistantDetected);
    const highResistanceCount = count((e) => e.highResistance);
    const doubleResistantCount = ctx.G === 4 ? count((e) => e.doubleResistantDetected) : null;
    const targetCI = wilsonInterval(targetCount, reps);
    const clearanceCI = wilsonInterval(clearanceCount, reps);
    const resistantCICount = wilsonInterval(resistantDetectCount, reps);
    const highResistanceCI = wilsonInterval(highResistanceCount, reps);
    const medianEndTotalRelative = endTotalStats.q50;

    return {
      mode: 'stochastic',
      schedule,
      settings: s,
      context: {
        nD: ctx.nD,
        G: ctx.G,
        K: ctx.K,
        genotypeLabels: ctx.genotypeLabels
      },
      dosesByDrug: buildDrugDoses(schedule.id, ctx.nD),
      series,
      endpointSummary: endpoints,
      summary: {
        initialTotal,
        initialResistantFraction: ctx.initialResistantFraction,
        targetLoad,
        replicates: reps,
        K: ctx.K,
        seed: s.seed,
        initialCells: endpoints.length ? endpoints[0].initialCells : Math.round(ctx.K * initialTotal),
        medianEndTotalRelative,
        endTotalCI: [endTotalStats.q025, endTotalStats.q975],
        medianEndResistantFraction: endRStats.q50,
        endResistantCI: [endRStats.q025, endRStats.q975],
        survivorsWithResistantFraction: endRStats.count,
        medianPeakResistantFraction: peakRStats.q50,
        peakResistantCI: [peakRStats.q025, peakRStats.q975],
        targetProbability: targetCount / reps,
        targetCI: [targetCI.lower, targetCI.upper],
        targetCount,
        clearanceProbability: clearanceCount / reps,
        clearanceCI: [clearanceCI.lower, clearanceCI.upper],
        clearanceCount,
        resistantDetectProbability: resistantDetectCount / reps,
        resistantDetectCI: [resistantCICount.lower, resistantCICount.upper],
        highResistanceProbability: highResistanceCount / reps,
        highResistanceCI: [highResistanceCI.lower, highResistanceCI.upper],
        doubleResistantDetectProbability:
          doubleResistantCount === null ? null : doubleResistantCount / reps,
        totalDosePerDrug: schedule.totalDose,
        totalDoseAllDrugs: schedule.totalDose * ctx.nD,
        log10ReductionMedian:
          medianEndTotalRelative > 0 ? -Math.log10(medianEndTotalRelative) : null
      }
    };
  }

  function simulate(settings, scheduleId) {
    const s = normalizeSettings(settings);
    const schedule = scheduleId || 'daily';
    if (!Object.prototype.hasOwnProperty.call(SCHEDULES, schedule)) {
      throw new Error('Unknown dosing schedule: ' + schedule);
    }
    return s.stochastic ? simulateStochastic(s, schedule) : simulateDeterministic(s, schedule);
  }

  function simulateAll(settings) {
    const output = {};
    for (const id of SCHEDULE_IDS) {
      output[id] = simulate(settings, id);
    }
    return output;
  }

  return {
    CONSTANTS,
    BOUNDS,
    DEFAULTS,
    BOOLEAN_KEYS,
    SCHEDULES,
    SCHEDULE_IDS,
    GENOTYPE_LABELS,
    normalizeSettings,
    initialGenotypeProbabilities,
    popcount,
    buildDoses,
    buildDrugDoses,
    simulateDeterministic,
    simulateStochastic,
    simulate,
    simulateAll,
    wilsonInterval,
    quantileStats,
    mulberry32,
    poisson
  };
});
