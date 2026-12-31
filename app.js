(function () {
  'use strict';

  const RM = window.ResistanceModel;
  const AN = window.ResistanceAnalysis;
  const Charts = window.ResistanceCharts;
  if (!RM || !AN || !Charts) {
    throw new Error('Model, analysis, and chart scripts must load before app.js.');
  }

  const { CONSTANTS, DEFAULTS, BOUNDS, SCHEDULES } = RM;
  const SCHEDULE_ORDER = RM.SCHEDULE_IDS;
  const GENOTYPE_COLORS = ['#0d6858', '#bf8738', '#3f7f93', '#dd6a48'];

  const state = {
    settings: Object.assign({}, DEFAULTS),
    schedule: 'daily',
    results: null,
    stale: false,
    running: false,
    pendingUpdate: null,
    lastOAT: null,
    lastGrid: null,
    activeKeysSignature: ''
  };

  let dom = {};

  /* ------------------------------------------------------------------------
     Formatting helpers
  ------------------------------------------------------------------------ */

  const SUPERSCRIPT = {
    '-': '⁻',
    '0': '⁰',
    '1': '¹',
    '2': '²',
    '3': '³',
    '4': '⁴',
    '5': '⁵',
    '6': '⁶',
    '7': '⁷',
    '8': '⁸',
    '9': '⁹'
  };

  function superscript(value) {
    return String(value)
      .split('')
      .map((char) => SUPERSCRIPT[char] || char)
      .join('');
  }

  function formatPercent(fraction) {
    if (fraction === null || fraction === undefined || !Number.isFinite(fraction)) {
      return '—';
    }
    const percent = fraction * 100;
    if (percent === 0) {
      return '0%';
    }
    if (percent >= 1000) {
      return Math.round(percent).toLocaleString('en-US') + '%';
    }
    if (Math.abs(percent) >= 1) {
      return percent.toFixed(1).replace(/\.0$/, '') + '%';
    }
    if (Math.abs(percent) >= 0.01) {
      return percent.toFixed(3).replace(/0+$/, '').replace(/\.$/, '') + '%';
    }
    if (Math.abs(percent) >= 0.001) {
      return percent.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') + '%';
    }
    return percent.toPrecision(2) + '%';
  }

  function formatFold(value) {
    if (!Number.isFinite(value)) {
      return '—';
    }
    if (value >= 100) {
      return Math.round(value).toLocaleString('en-US');
    }
    if (value >= 10) {
      return value.toFixed(1);
    }
    return value.toFixed(2);
  }

  function formatScientific(value, digits) {
    if (!Number.isFinite(value)) {
      return '—';
    }
    if (value === 0) {
      return '0';
    }
    if (Math.abs(value) >= 0.001 && Math.abs(value) < 1000) {
      return String(Number(value.toPrecision(3)));
    }
    const exponent = Math.floor(Math.log10(Math.abs(value)));
    const mantissa = value / Math.pow(10, exponent);
    return mantissa.toFixed(digits === undefined ? 2 : digits) + ' × 10' + superscript(exponent);
  }

  function formatLogReduction(value) {
    if (!Number.isFinite(value)) {
      return '—';
    }
    return (value < 0 ? '−' : '') + Math.abs(value).toFixed(2);
  }

  function formatSignedNumber(value, digits) {
    if (!Number.isFinite(value)) {
      return '—';
    }
    const d = digits === undefined ? 2 : digits;
    return (value > 0 ? '+' : value < 0 ? '−' : '') + Math.abs(value).toFixed(d);
  }

  function formatProbability(probability) {
    if (!Number.isFinite(probability)) {
      return '—';
    }
    return (probability * 100).toFixed(1) + '%';
  }

  function formatCI(ci, asPercent) {
    if (!ci || ci.length !== 2 || !Number.isFinite(ci[0]) || !Number.isFinite(ci[1])) {
      return '—';
    }
    if (asPercent) {
      return (ci[0] * 100).toFixed(1) + '%–' + (ci[1] * 100).toFixed(1) + '%';
    }
    return formatPercent(ci[0]) + '–' + formatPercent(ci[1]);
  }

  function formatDay(value) {
    if (value === null || value === undefined) {
      return '未达到';
    }
    return value.toFixed(2) + ' 天';
  }

  function formatRateFromLog(logValue) {
    const value = Math.pow(10, logValue);
    const exponent = Math.floor(Math.log10(value));
    const mantissa = value / Math.pow(10, exponent);
    return mantissa.toFixed(2) + ' × 10' + superscript(exponent);
  }

  function formatAxisValue(key, value) {
    if (key === 'log10InitialResistantFraction') {
      return formatPercent(Math.pow(10, value));
    }
    if (key === 'fitnessCost' || key === 'relativeSusceptibility') {
      return Math.round(value * 100) + '%';
    }
    if (key === 'halfLifeA' || key === 'halfLifeB') {
      return Math.round(value) + 'h';
    }
    if (key === 'mutationRateLog10') {
      return formatRateFromLog(value);
    }
    if (key === 'killRateA' || key === 'killRateB' || key === 'conjugationRate' || key === 'immuneActivation' || key === 'immuneKilling') {
      return value.toFixed(2);
    }
    if (key === 'log10CarryingCapacity') {
      return formatScientific(Math.pow(10, value), 1);
    }
    return String(Number(value.toPrecision(3)));
  }

  function relativeDifference(a, b) {
    return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-15);
  }

  /* ------------------------------------------------------------------------
     Control definitions
  ------------------------------------------------------------------------ */

  const SLIDER_META = {
    log10InitialResistantFraction: {
      label: '初始耐药菌占比',
      hint: '疗程开始时，耐药菌占总菌量的比例；多药模式下由 R₁、R₂、R₁₂ 均分。',
      format: (value) => formatPercent(Math.pow(10, value))
    },
    fitnessCost: {
      label: '耐药生长代价 c',
      hint: '每获得一个耐药位点，最大生长速率乘 (1−c)；双耐 R₁₂ 的乘性代价为 (1−c)²。',
      format: (value) => Math.round(value * 100) + '%'
    },
    halfLifeA: {
      label: '药物A半衰期',
      hint: '单室模型的一级消除半衰期；决定峰谷差和给药间隔内的残留。',
      format: (value) => Math.round(value) + ' 小时'
    },
    killRateA: {
      label: '药物A杀伤强度 kS,A',
      hint: '线性杀伤系数，单位为每浓度单位每天；不设 MIC 阈值或饱和。设为0即无药效对照。',
      format: (value) => value.toFixed(2)
    },
    relativeSusceptibility: {
      label: '耐药菌相对敏感度 sR',
      hint: '对相应药物耐药时，杀伤系数乘以 sR；越低表示耐药性越强。',
      format: (value) => Math.round(value * 100) + '%'
    },
    halfLifeB: {
      label: '药物B半衰期',
      hint: '多药模式下第二药的消除半衰期；两药同步给药。',
      format: (value) => Math.round(value) + ' 小时'
    },
    killRateB: {
      label: '药物B杀伤强度 kS,B',
      hint: '第二药的线性杀伤系数；多药模式中与药物A的杀伤项相加。',
      format: (value) => value.toFixed(2)
    },
    mutationRateLog10: {
      label: '新发突变率 μ',
      hint: '每次敏感菌分裂时新获得一个缺失位点的概率；不建模回复突变。',
      format: (value) => formatRateFromLog(value) + ' /分裂'
    },
    conjugationRate: {
      label: '水平转移系数 β',
      hint: '模型中的接合转移速率系数；供体与受体均充足时，受体的日转移风险上界为 β。',
      format: (value) => value.toFixed(2) + ' /天'
    },
    immuneActivation: {
      label: '免疫激活 α',
      hint: 'dI/dt = αN − δI 中的免疫输入强度；N 为相对承载量的总菌量；δ 固定为1/天。',
      format: (value) => value.toFixed(2)
    },
    immuneKilling: {
      label: '免疫杀伤 γ',
      hint: '每个免疫效应单位对细菌的杀伤率；对全部基因型相同。',
      format: (value) => value.toFixed(2)
    },
    log10CarryingCapacity: {
      label: '承载量 K',
      hint: '随机模式使用的绝对菌群规模（CFU 等效）。它不改变确定性归一化轨迹，但决定初始菌数与随机性大小。',
      format: (value) => formatScientific(Math.pow(10, value), 1) + ' CFU'
    },
    replicates: {
      label: '随机重复次数',
      hint: '每个情景独立模拟的重复次数。越多，概率的 Wilson 区间通常越窄。',
      format: (value) => Math.round(value) + ' 次'
    },
    seed: {
      label: '随机种子',
      hint: '相同种子应复现相同随机结果；更改种子会得到另一组随机实现。',
      format: (value) => String(Math.round(value))
    }
  };

  const CORE_KEYS = [
    'log10InitialResistantFraction',
    'fitnessCost',
    'halfLifeA',
    'killRateA',
    'relativeSusceptibility'
  ];

  const MODULE_DEFS = [
    {
      flag: 'multidrugEnabled',
      title: '多药联合（双位点）',
      desc: '加入药物B与 R₁、R₂、R₁₂；两药同步给药、独立耐药、无交叉耐药。',
      sliders: ['halfLifeB', 'killRateB']
    },
    {
      flag: 'mutationEnabled',
      title: '新发突变',
      desc: '分裂时以概率 μ 新获得一个缺失位点；不设回复突变。',
      sliders: ['mutationRateLog10']
    },
    {
      flag: 'hgtEnabled',
      title: '水平基因转移',
      desc: '耐药供体把整套耐药位点转移给受体；无游离质粒、质粒丢失或接合抑制。',
      sliders: ['conjugationRate']
    },
    {
      flag: 'immuneEnabled',
      title: '免疫清除',
      desc: '可诱导效应 I 对全部基因型等强度杀伤；I 为连续状态。',
      sliders: ['immuneActivation', 'immuneKilling']
    }
  ];

  const STOCHASTIC_KEYS = ['log10CarryingCapacity', 'replicates', 'seed'];

  const PARAMETER_DOCS = [
    { key: 'log10InitialResistantFraction', label: '初始耐药菌占比', symbol: 'f_R,0 / 无量纲', range: '0.001%–1%（log₁₀）', source: '示意值', note: '多药模式下非敏感亚群在 R₁、R₂、R₁₂ 间均分；可用开关设为0。' },
    { key: 'fitnessCost', label: '耐药生长代价', symbol: 'c / 无量纲', range: '0–0.50', source: '示意值（文献背景）', note: '每获得一个位点，r乘(1−c)；双耐为(1−c)²。耐药代价可随环境与补偿突变变化，本模型固定。' },
    { key: 'halfLifeA', label: '药物A半衰期', symbol: 't½,A / 小时', range: '6–48', source: '示意值（单室PK）', note: '一室模型，瞬时给药，一级消除；无吸收和分布过程。' },
    { key: 'killRateA', label: '药物A杀伤强度', symbol: 'kS,A / 天⁻¹·浓度单位⁻¹', range: '0–2.50', source: '示意值（药效学背景）', note: '线性杀伤；0表示有浓度但无药效。没有MIC阈值、饱和或滞后。' },
    { key: 'relativeSusceptibility', label: '耐药菌相对敏感度', symbol: 'sR / 无量纲', range: '1%–50%', source: '示意值', note: '对某药耐药时，其杀伤系数为对应 kS×sR。不是MIC倍数。' },
    { key: 'halfLifeB', label: '药物B半衰期', symbol: 't½,B / 小时', range: '6–48', source: '示意值（仅多药）', note: '两药同步给药；用于观察不同PK特征对联合选择的影响。' },
    { key: 'killRateB', label: '药物B杀伤强度', symbol: 'kS,B / 天⁻¹·浓度单位⁻¹', range: '0–2.50', source: '示意值（仅多药）', note: '与药物A的杀伤项相加；未模拟协同或拮抗。' },
    { key: 'mutationRateLog10', label: '新发突变率', symbol: 'μ / 每次分裂每位点', range: '10⁻⁹–10⁻⁴', source: '示意值（机制卡通）', note: '每次分裂最多新增一个位点；忽略 O(μ²) 双突变；不是某耐药基因的实测频率。' },
    { key: 'conjugationRate', label: '水平转移系数', symbol: 'β / 天⁻¹', range: '0–1.00', source: '示意值（仅HGT）', note: '供体充足时的最大日转移风险系数；未模拟质粒丢失、接合抑制与空间结构。' },
    { key: 'immuneActivation', label: '免疫激活强度', symbol: 'α / 天⁻¹', range: '0–0.60', source: '示意值', note: 'dI/dt=αN−δI；δ固定1/天；N为相对K的总菌量。' },
    { key: 'immuneKilling', label: '免疫杀伤强度', symbol: 'γ / 天⁻¹·I⁻¹', range: '0–3.00', source: '示意值', note: '对所有基因型等强度杀伤；没有免疫记忆、特异性或适应性。' },
    { key: 'log10CarryingCapacity', label: '承载量 K', symbol: 'K / CFU 等效', range: '10⁴–10¹⁰', source: '计算设置（仅随机）', note: '决定初始整数菌数和随机性大小；不改变确定性归一化轨迹。' },
    { key: 'replicates', label: '随机重复次数', symbol: 'n / 次', range: '20–400', source: '计算设置', note: '每个情景独立模拟次数；概率的 Wilson 区间随n变化。' },
    { key: 'seed', label: '随机种子', symbol: 's / 整数', range: '1–2,147,483,646', source: '计算设置', note: '相同种子与设置应复现相同随机结果。' }
  ];

  const FIXED_DOCS = [
    { label: '敏感菌最大生长率', symbol: 'rS / 天⁻¹', value: '1.20', source: '固定示意', note: '逻辑斯蒂资源受限生长，承载量K。' },
    { label: '初始总菌量', symbol: 'N₀ / 相对K', value: '1% K', source: '固定示意', note: '对应确定性0.01；随机模式中为round(0.01K)个细菌。' },
    { label: '疗程', symbol: 'T / 天', value: '6', source: '设计固定', note: '不模拟停药后随访或复发；终点固定在疗程末。' },
    { label: '免疫衰减', symbol: 'δ / 天⁻¹', value: '1.00', source: '固定示意', note: 'dI/dt=αN−δI中的衰减；未作为滑块。' },
    { label: '1-log减菌线', symbol: 'N(T) ≤ 10% N₀', value: '10%', source: '教学终点', note: '为比较而设的模型终点，不是临床定义。' },
    { label: '数值步长', symbol: 'Δt / 天', value: '0.001（两种模式）', source: '数值设置', note: '确定性RK4；随机τ-leaping；每0.02天采样一次，共301点。' }
  ];

  /* ------------------------------------------------------------------------
     DOM cache
  ------------------------------------------------------------------------ */

  function cacheDom() {
    const id = (name) => document.getElementById(name);
    dom = {
      scheduleList: id('schedule-list'),
      coreSliders: id('core-sliders'),
      zeroResistanceToggle: id('zero-resistance-toggle'),
      moduleToggles: id('module-toggles'),
      moduleParams: id('module-params'),
      stochasticToggle: id('stochastic-toggle'),
      stochasticSliders: id('stochastic-sliders'),
      runStochasticControls: id('run-stochastic-controls'),
      resetButton: id('reset-button'),
      staleBanner: id('stale-banner'),
      runStochasticBanner: id('run-stochastic-banner'),
      resultsBody: id('results-body'),
      scenarioName: id('scenario-name'),
      scenarioTag: id('scenario-tag'),
      scenarioDescription: id('scenario-description'),
      activeModules: id('active-modules'),
      downloadCurrent: id('download-current'),
      metricTotalValue: id('metric-total-value'),
      metricTotalSub: id('metric-total-sub'),
      metricResistantLabel: id('metric-resistant-label'),
      metricResistantValue: id('metric-resistant-value'),
      metricResistantSub: id('metric-resistant-sub'),
      metricPeakLabel: id('metric-peak-label'),
      metricPeakValue: id('metric-peak-value'),
      metricPeakSub: id('metric-peak-sub'),
      metricTargetCard: id('metric-target-card'),
      metricTargetLabel: id('metric-target-label'),
      metricTargetValue: id('metric-target-value'),
      metricTargetSub: id('metric-target-sub'),
      probabilityStrip: id('probability-strip'),
      totalLegend: id('total-legend'),
      totalChart: id('total-chart'),
      totalFoot: id('total-foot'),
      rfracCard: id('rfrac-card'),
      rfracLegend: id('rfrac-legend'),
      rfracChart: id('rfrac-chart'),
      rfracFoot: id('rfrac-foot'),
      exposureLegend: id('exposure-legend'),
      exposureChart: id('exposure-chart'),
      exposureFoot: id('exposure-foot'),
      extraCharts: id('extra-charts'),
      genotypeCard: id('genotype-card'),
      genotypeLegend: id('genotype-legend'),
      genotypeChart: id('genotype-chart'),
      genotypeFoot: id('genotype-foot'),
      immuneCard: id('immune-card'),
      immuneLegend: id('immune-legend'),
      immuneChart: id('immune-chart'),
      immuneFoot: id('immune-foot'),
      comparisonHead: id('comparison-head'),
      comparisonBody: id('comparison-body'),
      comparisonNote: id('comparison-note'),
      secondaryGrid: id('secondary-grid'),
      secondaryNote: id('secondary-note'),
      parameterTableBody: id('parameter-table-body'),
      oatParam: id('oat-param'),
      oatMetric: id('oat-metric'),
      oatRun: id('oat-run'),
      oatStatus: id('oat-status'),
      oatLegend: id('oat-legend'),
      oatChart: id('oat-chart'),
      gridX: id('grid-x'),
      gridY: id('grid-y'),
      gridMetric: id('grid-metric'),
      gridRun: id('grid-run'),
      gridStatus: id('grid-status'),
      heatmapWrap: id('heatmap-wrap'),
      gridNote: id('grid-note'),
      uncertaintyRun: id('uncertainty-run'),
      uncertaintyStatus: id('uncertainty-status'),
      uncertaintyRanges: id('uncertainty-ranges'),
      uncertaintyResult: id('uncertainty-result'),
      downloadEndpoints: id('download-endpoints'),
      downloadConfig: id('download-config')
    };
  }

  /* ------------------------------------------------------------------------
     Control rendering
  ------------------------------------------------------------------------ */

  function renderSliderField(key) {
    const meta = SLIDER_META[key];
    const bounds = BOUNDS[key];
    const id = 'param-' + key;
    if (!meta || !bounds) {
      return '';
    }
    const output = '<div class="field-head"><label for="' + id + '">' + meta.label + '</label><output for="' + id + '" data-output="' + key + '"></output></div>';
    const input =
      key === 'seed'
        ? '<input class="seed-input" type="number" id="' + id + '" data-param="' + key + '" min="' + bounds.min + '" max="' + bounds.max + '" step="' + bounds.step + '" value="' + state.settings[key] + '">'
        : '<input class="range-input" type="range" id="' + id + '" data-param="' + key + '" min="' + bounds.min + '" max="' + bounds.max + '" step="' + bounds.step + '" value="' + state.settings[key] + '">';
    return '<div class="field" data-field="' + key + '">' + output + input + '</div>';
  }

  function renderStaticControls() {
    dom.scheduleList.innerHTML = SCHEDULE_ORDER.map((id) => {
      const s = SCHEDULES[id];
      return (
        '<button type="button" class="preset-button" data-schedule="' + id + '" aria-pressed="false">' +
        '<span class="preset-radio" aria-hidden="true"></span>' +
        '<span class="preset-copy"><span class="preset-name">' + s.name + '</span><span class="preset-summary">' + s.summary + '</span></span>' +
        '</button>'
      );
    }).join('');

    dom.coreSliders.innerHTML = CORE_KEYS.map(renderSliderField).join('');

    dom.moduleToggles.innerHTML = MODULE_DEFS.map((mod) => {
      return (
        '<label class="module-toggle">' +
        '<input type="checkbox" data-flag="' + mod.flag + '" id="flag-' + mod.flag + '">' +
        '<span class="module-toggle-copy"><span class="module-toggle-title">' + mod.title + '</span></span>' +
        '</label>'
      );
    }).join('');

    dom.moduleParams.innerHTML = MODULE_DEFS.map((mod) => {
      return (
        '<div class="conditional-group" data-requires="' + mod.flag + '">' +
        '<div class="slider-list">' + mod.sliders.map(renderSliderField).join('') + '</div>' +
        '</div>'
      );
    }).join('');

    dom.stochasticSliders.innerHTML = STOCHASTIC_KEYS.map(renderSliderField).join('');
  }

  function updateControlValues() {
    dom.scheduleList.querySelectorAll('button[data-schedule]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-schedule') === state.schedule));
    });

    Object.keys(SLIDER_META).forEach((key) => {
      const input = document.querySelector('[data-param="' + key + '"]');
      const output = document.querySelector('[data-output="' + key + '"]');
      if (!input || !output) {
        return;
      }
      const bounds = BOUNDS[key];
      const value = state.settings[key];
      input.value = String(value);
      const disabled = key === 'log10InitialResistantFraction' && state.settings.initialResistanceZero;
      input.disabled = disabled;
      const field = input.closest('.field');
      if (field) {
        field.classList.toggle('is-disabled', disabled);
      }
      if (input.classList.contains('range-input')) {
        const fill = ((value - bounds.min) / (bounds.max - bounds.min)) * 100;
        input.style.setProperty('--fill', fill.toFixed(2) + '%');
      }
      const text = disabled ? '由开关设为0' : SLIDER_META[key].format(value);
      output.textContent = text;
      if (input.classList.contains('range-input')) {
        input.setAttribute('aria-valuetext', text);
      }
    });

    document.querySelectorAll('input[data-flag]').forEach((input) => {
      input.checked = Boolean(state.settings[input.getAttribute('data-flag')]);
      input.disabled = state.running;
    });
    dom.runStochasticControls.disabled = state.running;
    dom.runStochasticBanner.disabled = state.running;
    dom.resetButton.disabled = state.running;

    document.querySelectorAll('.conditional-group[data-requires]').forEach((group) => {
      group.hidden = !state.settings[group.getAttribute('data-requires')];
    });
  }

  /* ------------------------------------------------------------------------
     State transitions and simulation
  ------------------------------------------------------------------------ */

  function refreshOptionsIfNeeded() {
    const keys = AN.activeParameterKeys(state.settings);
    const signature = keys.join('|');
    if (signature === state.activeKeysSignature) {
      return;
    }
    state.activeKeysSignature = signature;
    preserveSelectOptions(dom.oatParam, keys, 'fitnessCost');
    preserveSelectOptions(dom.gridX, keys, 'fitnessCost');
    preserveSelectOptions(dom.gridY, keys, 'halfLifeA');
    if (dom.gridX.value === dom.gridY.value) {
      const alternative = keys.find((key) => key !== dom.gridX.value) || keys[0];
      dom.gridY.value = alternative;
    }
    renderUncertaintyRanges();
  }

  function preserveSelectOptions(select, keys, fallback) {
    const previous = select.value;
    select.innerHTML = keys.map((key) => '<option value="' + key + '">' + AN.KEY_META[key].label + '</option>').join('');
    if (keys.includes(previous)) {
      select.value = previous;
    } else if (keys.includes(fallback)) {
      select.value = fallback;
    } else if (keys.length) {
      select.value = keys[0];
    }
  }

  function invalidateAnalyses() {
    state.lastOAT = null;
    state.lastGrid = null;
    dom.oatChart.innerHTML = '';
    dom.oatLegend.innerHTML = '';
    dom.heatmapWrap.innerHTML = '';
    dom.oatStatus.textContent = '参数已改变，请重新运行。';
    dom.gridStatus.textContent = '参数已改变，请重新生成。';
    dom.uncertaintyResult.innerHTML = '<div class="uncertainty-placeholder">尚未运行。</div>';
    dom.uncertaintyStatus.textContent = '尚未运行。';
  }

  function onParamInput(key, value) {
    if (!Number.isFinite(value)) {
      return;
    }
    state.settings[key] = value;
    afterSettingChange(false);
  }

  function afterSettingChange(flagChanged) {
    updateControlValues();
    refreshOptionsIfNeeded();
    invalidateAnalyses();
    updateParameterTable();
    if (flagChanged) {
      if (state.settings.stochastic) {
        runStochasticNow();
      } else {
        state.stale = false;
        runDeterministicNow();
      }
    } else if (state.settings.stochastic) {
      state.stale = true;
      showStaleBanner();
      updateControlValues();
    } else {
      state.stale = false;
      requestDeterministicRun();
    }
  }

  function requestDeterministicRun() {
    if (state.pendingUpdate !== null) {
      return;
    }
    state.pendingUpdate = window.requestAnimationFrame(() => {
      state.pendingUpdate = null;
      runDeterministicNow();
    });
  }

  function runDeterministicNow() {
    try {
      state.results = RM.simulateAll(state.settings);
      state.stale = false;
      updateAllUI();
    } catch (error) {
      console.error(error);
      dom.oatStatus.textContent = '模拟出错：' + error.message;
    }
  }

  function runStochasticNow() {
    if (state.running) {
      return;
    }
    state.running = true;
    state.stale = false;
    updateControlValues();
    showRunningBanner();
    window.setTimeout(() => {
      try {
        state.results = RM.simulateAll(state.settings);
        state.stale = false;
        state.running = false;
        updateAllUI();
      } catch (error) {
        console.error(error);
        state.running = false;
        state.stale = true;
        showStaleBanner('随机模拟出错', error.message);
        updateControlValues();
      }
    }, 35);
  }

  function showStaleBanner(title, copy) {
    const strong = dom.staleBanner.querySelector('strong');
    const p = dom.staleBanner.querySelector('p');
    strong.textContent = title || '参数已改变，当前为上一次随机结果。';
    p.textContent = copy || '请重新运行。';
    dom.runStochasticBanner.hidden = false;
    dom.staleBanner.classList.remove('is-running');
    dom.staleBanner.hidden = false;
    dom.resultsBody.classList.add('is-stale');
  }

  function showRunningBanner() {
    const strong = dom.staleBanner.querySelector('strong');
    const p = dom.staleBanner.querySelector('p');
    strong.textContent = '正在运行随机模拟…';
    p.textContent = '计算完成后自动更新结果。';
    dom.runStochasticBanner.hidden = true;
    dom.staleBanner.classList.add('is-running');
    dom.staleBanner.hidden = false;
    dom.resultsBody.classList.add('is-stale');
  }

  function hideBanner() {
    dom.staleBanner.hidden = true;
    dom.staleBanner.classList.remove('is-running');
    dom.resultsBody.classList.remove('is-stale');
  }

  function setSchedule(scheduleId) {
    if (!Object.prototype.hasOwnProperty.call(SCHEDULES, scheduleId) || state.schedule === scheduleId) {
      return;
    }
    state.schedule = scheduleId;
    updateControlValues();
    if (state.results) {
      updateAllUI();
    }
  }

  function resetAll() {
    if (state.running) {
      return;
    }
    state.settings = Object.assign({}, DEFAULTS);
    state.schedule = 'daily';
    state.stale = false;
    state.results = null;
    updateControlValues();
    refreshOptionsIfNeeded();
    invalidateAnalyses();
    runDeterministicNow();
  }

  function updateAllUI() {
    if (!state.results) {
      return;
    }
    updateControlValues();
    const run = state.results[state.schedule];
    updateScenario(run);
    updateMetrics(run);
    updateProbabilityStrip(run);
    updateComparison();
    updateSecondary(run);
    renderCharts(run);
    updateParameterTable();
    if (state.stale) {
      showStaleBanner();
    } else if (!state.running) {
      hideBanner();
    }
  }

  /* ------------------------------------------------------------------------
     Result cards and tables
  ------------------------------------------------------------------------ */

  function dominantGenotype(run) {
    const labels = run.context.genotypeLabels;
    let fractions;
    if (run.mode === 'deterministic') {
      fractions = run.summary.endGenotypeFractions;
    } else {
      fractions = run.series[run.series.length - 1].genotypeMeans;
    }
    if (!fractions || fractions.some((value) => value === null)) {
      return null;
    }
    let best = 0;
    for (let i = 1; i < fractions.length; i += 1) {
      if (fractions[i] > fractions[best]) {
        best = i;
      }
    }
    return { label: labels[best], fraction: fractions[best], index: best };
  }

  function updateScenario(run) {
    const s = run.schedule;
    dom.scenarioName.textContent = s.name;
    const multi = run.settings.multidrugEnabled;
    dom.scenarioTag.textContent = s.equalTotalGroup ? '等总剂量对照' : s.id === 'none' ? '无药基线' : '非等总量 · 依从性情景';
    dom.scenarioTag.classList.toggle('is-warning', !s.equalTotalGroup && s.id !== 'none');
    dom.scenarioDescription.textContent = s.description + (multi ? ' 两药同步给药。' : '');

    const chips = ['<span class="active-module is-core">核心：S/R 竞争选择</span>'];
    if (run.settings.multidrugEnabled) {
      chips.push('<span class="active-module is-extension">多药 · 4基因型</span>');
    }
    if (run.settings.mutationEnabled) {
      chips.push('<span class="active-module is-extension">新发突变</span>');
    }
    if (run.settings.hgtEnabled) {
      chips.push('<span class="active-module is-extension">水平基因转移</span>');
    }
    if (run.settings.immuneEnabled) {
      chips.push('<span class="active-module is-extension">免疫清除</span>');
    }
    chips.push(
      run.mode === 'stochastic'
        ? '<span class="active-module is-extension">随机 · τ-leaping</span>'
        : '<span class="active-module">确定性 · RK4</span>'
    );
    dom.activeModules.innerHTML = chips.join('');
  }

  function updateMetrics(run) {
    const s = run.summary;
    if (run.mode === 'deterministic') {
      dom.metricTotalValue.textContent = formatPercent(s.endRelativeLoad);
      dom.metricTotalSub.textContent =
        '相对初始值 · ' +
        (s.log10Reduction >= 0 ? '下降 ' : '增加 ') +
        Math.abs(s.log10Reduction).toFixed(2) +
        ' log₁₀';
      dom.metricResistantLabel.textContent = '疗程末耐药菌占比';
      dom.metricResistantValue.textContent = formatPercent(s.endResistantFraction);
      if (s.initialResistantFraction > 0) {
        dom.metricResistantSub.textContent =
          '初始 ' +
          formatPercent(s.initialResistantFraction) +
          ' · 终点/初始 ≈ ' +
          formatFold(s.endResistantFraction / s.initialResistantFraction) +
          '×';
      } else {
        dom.metricResistantSub.textContent =
          s.endResistantFraction > 0
            ? '初始 0% · 由开启的突变/转移机制产生'
            : '初始 0% · 当前条件下未出现耐药菌';
      }
      dom.metricPeakLabel.textContent = '耐药占比峰值';
      dom.metricPeakValue.textContent = formatPercent(s.peakResistantFraction);
      dom.metricPeakSub.textContent = '观察期内的最高占比';
      dom.metricTargetLabel.textContent = '1-log 减菌线';
      dom.metricTargetValue.textContent = s.reachedTarget ? '已达标' : '未达标';
      dom.metricTargetSub.textContent = '疗程末总菌量 ≤ 初始的10%';
      dom.metricTargetCard.setAttribute('data-state', s.reachedTarget ? 'good' : 'bad');
    } else {
      dom.metricTotalValue.textContent = formatPercent(s.medianEndTotalRelative);
      dom.metricTotalSub.textContent = '中位 · 95%结果区间 ' + formatCI(s.endTotalCI, false);
      dom.metricResistantLabel.textContent = '疗程末耐药菌占比';
      dom.metricResistantValue.textContent =
        s.medianEndResistantFraction === null ? '—' : formatPercent(s.medianEndResistantFraction);
      dom.metricResistantSub.textContent =
        s.survivorsWithResistantFraction > 0
          ? '存活复现中位 · 95%区间 ' + formatCI(s.endResistantCI, false) + ' · ' + s.survivorsWithResistantFraction + '/' + s.replicates + ' 存活'
          : '全部复现已清除 · 比例不定义';
      dom.metricPeakLabel.textContent = '耐药占比峰值';
      dom.metricPeakValue.textContent =
        s.medianPeakResistantFraction === null ? '—' : formatPercent(s.medianPeakResistantFraction);
      dom.metricPeakSub.textContent = '复现中位 · 95%区间 ' + formatCI(s.peakResistantCI, false);
      dom.metricTargetLabel.textContent = '达标概率';
      dom.metricTargetValue.textContent = formatProbability(s.targetProbability);
      dom.metricTargetSub.textContent = '疗程末 ≤ 初始10% · Wilson 95% CI ' + formatCI(s.targetCI, true);
      dom.metricTargetCard.setAttribute('data-state', 'info');
    }
  }

  function probabilityChip(label, probability, ci, note) {
    return (
      '<div class="probability-chip"><span class="probability-label">' + label +
      '</span><strong>' + formatProbability(probability) +
      '</strong><small>Wilson 95% CI ' + ci + (note ? ' · ' + note : '') + '</small></div>'
    );
  }

  function updateProbabilityStrip(run) {
    if (run.mode !== 'stochastic') {
      dom.probabilityStrip.hidden = true;
      dom.probabilityStrip.innerHTML = '';
      return;
    }
    const s = run.summary;
    const chips = [
      probabilityChip('达标概率', s.targetProbability, formatCI(s.targetCI, true)),
      probabilityChip('清除概率（终点0个）', s.clearanceProbability, formatCI(s.clearanceCI, true)),
      probabilityChip('耐药检出概率', s.resistantDetectProbability, formatCI(s.resistantDetectCI, true)),
      probabilityChip('终点耐药占比 ≥50%', s.highResistanceProbability, formatCI(s.highResistanceCI, true))
    ];
    if (run.context.G === 4 && s.doubleResistantDetectProbability !== null) {
      const ci = RM.wilsonInterval(
        Math.round(s.doubleResistantDetectProbability * s.replicates),
        s.replicates
      );
      chips.push(probabilityChip('双耐R₁₂检出概率', s.doubleResistantDetectProbability, formatCI([ci.lower, ci.upper], true)));
    }
    dom.probabilityStrip.innerHTML = chips.join('');
    dom.probabilityStrip.hidden = false;
  }

  function formatDose(run) {
    const perDrug = run.schedule.totalDose;
    return run.context.nD === 1 ? perDrug + ' 单位' : '每药' + perDrug + ' 单位 ×2';
  }

  function updateComparison() {
    const runs = SCHEDULE_ORDER.map((id) => state.results[id]);
    const mode = runs[0].mode;
    if (mode === 'deterministic') {
      dom.comparisonHead.innerHTML =
        '<tr><th scope="col">给药方案</th><th scope="col">累计药量</th><th scope="col">疗程末总菌量</th><th scope="col">log₁₀ 降幅</th><th scope="col">疗程末耐药占比</th><th scope="col">1-log 减菌线</th></tr>';
    } else {
      dom.comparisonHead.innerHTML =
        '<tr><th scope="col">给药方案</th><th scope="col">累计药量</th><th scope="col">疗程末总菌量（中位）</th><th scope="col">疗程末耐药占比†</th><th scope="col">达标概率</th><th scope="col">清除概率</th><th scope="col">耐药检出概率</th></tr>';
    }

    dom.comparisonBody.innerHTML = runs.map((run) => {
      const s = run.summary;
      const active = run.schedule.id === state.schedule;
      const name = run.schedule.name;
      let cells;
      if (mode === 'deterministic') {
        cells =
          '<td><span class="cell-strong">' + formatPercent(s.endRelativeLoad) + '</span></td>' +
          '<td>' + formatLogReduction(s.log10Reduction) + '</td>' +
          '<td><span class="cell-resistant">' + formatPercent(s.endResistantFraction) + '</span></td>' +
          '<td><span class="table-status ' + (s.reachedTarget ? 'is-good' : 'is-bad') + '">' + (s.reachedTarget ? '已达标' : '未达标') + '</span></td>';
      } else {
        cells =
          '<td><span class="cell-strong">' + formatPercent(s.medianEndTotalRelative) + '</span></td>' +
          '<td><span class="cell-resistant">' + (s.medianEndResistantFraction === null ? '—' : formatPercent(s.medianEndResistantFraction)) + '</span></td>' +
          '<td>' + formatProbability(s.targetProbability) + '</td>' +
          '<td>' + formatProbability(s.clearanceProbability) + '</td>' +
          '<td>' + formatProbability(s.resistantDetectProbability) + '</td>';
      }
      return (
        '<tr class="' + (active ? 'is-active' : '') + '">' +
        '<td><button type="button" class="scenario-cell-button" data-schedule="' + run.schedule.id + '" aria-pressed="' + active + '">' +
        '<span class="scenario-row-dot" aria-hidden="true"></span><span><span class="scenario-cell-name">' + name +
        '</span><span class="scenario-cell-sub">' + run.schedule.summary + (run.context.nD === 2 ? ' · 每药' : '') + '</span></span></button></td>' +
        '<td>' + formatDose(run) + '</td>' + cells + '</tr>'
      );
    }).join('');

    dom.comparisonNote.textContent =
      mode === 'deterministic'
        ? '总菌量为相对初始值的百分比；正值表示下降。累计药量为每药值。'
        : '† 仅为存活复现中的耐药占比；达标概率包括已清除复现。';
  }

  function endpointItem(label, value, sub, small) {
    return (
      '<div class="endpoint-item"><span class="endpoint-item-label">' + label + '</span><span class="endpoint-item-value' +
      (small ? ' is-small' : '') + '">' + value + '</span>' +
      (sub ? '<span class="endpoint-item-sub">' + sub + '</span>' : '') + '</div>'
    );
  }

  function updateSecondary(run) {
    const s = run.summary;
    const multi = run.context.G === 4;
    if (run.mode === 'deterministic') {
      const domGeno = dominantGenotype(run);
      const items = [
        endpointItem('时间加权平均总菌量', formatPercent(s.meanRelativeTotal), '相对初始值'),
        endpointItem('时间加权平均耐药菌量', formatPercent(s.meanRelativeResistant), '相对初始值'),
        endpointItem('达到 1-log 线时间', formatDay(s.timeToTarget), '以0.02天采样分辨率'),
        endpointItem('达到 50% 耐药占比时间', formatDay(s.timeToResistantMajority), '以0.02天采样分辨率'),
        endpointItem('终点优势基因型', domGeno ? domGeno.label : '—', domGeno ? '占终点总菌量 ' + formatPercent(domGeno.fraction) : '无定义')
      ];
      if (multi) {
        items.push(endpointItem('双耐R₁₂终点占比', formatPercent(s.endGenotypeFractions[3]), 'R₁₂ = 两位点耐药'));
      }
      items.push(
        endpointItem(
          '免疫活性峰值',
          run.settings.immuneEnabled ? Number(s.peakImmune).toFixed(4) : '未启用',
          run.settings.immuneEnabled ? '模型相对单位' : '免疫模块关闭'
        )
      );
      dom.secondaryGrid.innerHTML = items.join('');
      dom.secondaryNote.textContent = '时间加权均值按疗程内 AUC 计算。';
    } else {
      const items = [
        endpointItem('达标概率', formatProbability(s.targetProbability), 'Wilson 95% CI ' + formatCI(s.targetCI, true)),
        endpointItem('清除概率', formatProbability(s.clearanceProbability), '终点总菌量 = 0 · CI ' + formatCI(s.clearanceCI, true)),
        endpointItem('耐药检出概率', formatProbability(s.resistantDetectProbability), '终点至少1个耐药菌 · CI ' + formatCI(s.resistantDetectCI, true)),
        endpointItem('终点耐药占比≥50%概率', formatProbability(s.highResistanceProbability), '存活复现中 · CI ' + formatCI(s.highResistanceCI, true)),
        endpointItem('随机重复', s.replicates + ' 次', 'K = ' + formatScientific(s.K, 1) + ' CFU'),
        endpointItem('初始总菌数', s.initialCells.toLocaleString('en-US'), '随机种子 ' + s.seed)
      ];
      if (multi && s.doubleResistantDetectProbability !== null) {
        items.push(endpointItem('双耐R₁₂检出概率', formatProbability(s.doubleResistantDetectProbability), '终点至少1个R₁₂'));
      }
      items.push(endpointItem('随机步长', CONSTANTS.STOCH_DT + ' 天', 'τ-leaping；I为连续均值'));
      dom.secondaryGrid.innerHTML = items.join('');
      dom.secondaryNote.textContent = '概率区间为 Wilson 95%；总菌量与占比区间为复现的 2.5%–97.5% 分位数。';
    }
  }

  /* ------------------------------------------------------------------------
     Interpretation text
  ------------------------------------------------------------------------ */

  function compareEqualDose(d, t) {
    const comparable = relativeDifference(d.endRelativeLoad, t.endRelativeLoad) <= 0.02;
    const comparableR = relativeDifference(d.endResistantFraction, t.endResistantFraction) <= 0.02;
    let text =
      '等总剂量对照（每药6单位）：每日一次与每日两次的终点总菌量分别为 <strong>' +
      formatPercent(d.endRelativeLoad) + '</strong> 与 <strong>' + formatPercent(t.endRelativeLoad) +
      '</strong>，耐药占比分别为 <strong>' + formatPercent(d.endResistantFraction) + '</strong> 与 <strong>' +
      formatPercent(t.endResistantFraction) + '</strong>。';
    const lowerTotal = d.endRelativeLoad < t.endRelativeLoad ? '每日一次' : '每日两次';
    const higherR = d.endResistantFraction > t.endResistantFraction ? '每日一次' : '每日两次';
    if (comparable && comparableR) {
      text += '在这组参数下，两种节奏的终点差异较小。';
    } else if (comparable) {
      text += '两者总菌量接近，但<strong>“' + higherR + '”</strong>的耐药占比更高。';
    } else if (comparableR) {
      text += '两者耐药占比接近，但<strong>“' + lowerTotal + '”</strong>的总菌量更低。';
    } else if (lowerTotal === higherR) {
      text += '把总菌量压得更低的<strong>“' + lowerTotal + '”</strong>，反而留下了更高比例的耐药菌。';
    } else {
      text += '在这组参数下，<strong>“' + lowerTotal + '”</strong>的总菌量更低，同时耐药占比也更低。';
    }
    return text;
  }

  function compareMissed(daily, missed) {
    const higherTotal = relativeDifference(missed.endRelativeLoad, daily.endRelativeLoad) > 0.02 && missed.endRelativeLoad > daily.endRelativeLoad;
    const higherR = relativeDifference(missed.endResistantFraction, daily.endResistantFraction) > 0.02 && missed.endResistantFraction > daily.endResistantFraction;
    const lowerR = relativeDifference(missed.endResistantFraction, daily.endResistantFraction) > 0.02 && missed.endResistantFraction < daily.endResistantFraction;
    let text =
      '漏服组每药累计仅5单位：终点总菌量为 <strong>' + formatPercent(missed.endRelativeLoad) +
      '</strong>（每日一次为 ' + formatPercent(daily.endRelativeLoad) + '），耐药占比为 <strong>' +
      formatPercent(missed.endResistantFraction) + '</strong>（每日一次为 ' + formatPercent(daily.endResistantFraction) + '）。';
    if (higherTotal && lowerR) {
      text += '耐药占比更低不等于更好——它同时伴随着更高的总菌量，可能只是敏感菌也没有被充分清除。';
    } else if (higherTotal) {
      text += '漏服后总菌量更高，耐药占比也没有更低；两项终点都不占优。';
    } else if (higherR) {
      text += '这组参数下，漏服的总菌量未明显更高，但耐药占比上升；累计药量不同，不能简单判断优劣。';
    } else if (lowerR) {
      text += '这组参数下，漏服的总菌量未明显更高，耐药占比反而更低；但累计药量不同，不能据此判断漏服更优。';
    } else {
      text += '这组参数下漏服的影响较小；但累计药量不同，仍不能当作等总剂量对照。';
    }
    return text;
  }

  function moduleNote(run) {
    const s = run.summary;
    const settings = run.settings;
    const multi = run.context.G === 4;
    const dominant = dominantGenotype(run);
    const pieces = [];
    if (multi) {
      if (dominant) {
        pieces.push('终点优势基因型为 <strong>' + dominant.label + '</strong>（' + formatPercent(dominant.fraction) + '）');
      }
      if (run.mode === 'deterministic') {
        pieces.push('双耐R₁₂终点占比 ' + formatPercent(s.endGenotypeFractions[3]));
      } else if (s.doubleResistantDetectProbability !== null) {
        pieces.push('终点检出R₁₂的概率为 ' + formatProbability(s.doubleResistantDetectProbability));
      }
      pieces.push('两药同步、独立耐药、无交叉耐药');
    }
    if (settings.mutationEnabled) {
      pieces.push('新发突变开启（μ=' + formatRateFromLog(settings.mutationRateLog10) + '/分裂）');
    }
    if (settings.hgtEnabled) {
      pieces.push('水平基因转移开启（β=' + settings.conjugationRate.toFixed(2) + '/天）');
    }
    if (settings.immuneEnabled) {
      pieces.push(
        run.mode === 'deterministic'
          ? '免疫峰值 I=' + Number(s.peakImmune).toFixed(4)
          : '免疫效应为连续均值近似'
      );
    }
    if (pieces.length === 0) {
      return null;
    }
    return '当前扩展机制：' + pieces.join('；') + '。这些时刻和终点均取决于当前启用的模块与示意参数。';
  }

  function updateInsights(run) {
    const results = state.results;
    const daily = results.daily;
    const twice = results.twice;
    const missed = results.missed;
    const bullets = [];
    const multi = run.context.G === 4;

    if (run.mode === 'deterministic') {
      const s = run.summary;
      bullets.push(
        '当前<strong>“' + run.schedule.name + '”</strong>下，疗程末总菌量为初始的 <strong>' +
        formatPercent(s.endRelativeLoad) + '</strong>（' +
        (s.log10Reduction >= 0 ? '下降 ' : '增加 ') + Math.abs(s.log10Reduction).toFixed(2) + ' log₁₀），' +
        (s.reachedTarget ? '达到' : '未达到') + '1-log减菌线；耐药菌占比为 <strong>' +
        formatPercent(s.endResistantFraction) + '</strong>。' +
        (multi ? '终点优势基因型为 <strong>' + (dominantGenotype(run) ? dominantGenotype(run).label : '—') + '</strong>。' : '')
      );
      bullets.push(compareEqualDose(daily.summary, twice.summary));
      bullets.push(compareMissed(daily.summary, missed.summary));
      const note = moduleNote(run);
      if (note) {
        bullets.push(note);
      }
    } else {
      const s = run.summary;
      bullets.push(
        '当前<strong>“' + run.schedule.name + '”</strong>下，疗程末总菌量中位数为初始的 <strong>' +
        formatPercent(s.medianEndTotalRelative) + '</strong>（95%结果区间 ' + formatCI(s.endTotalCI, false) +
        '）；达标概率 <strong>' + formatProbability(s.targetProbability) + '</strong>（Wilson 95% CI ' +
        formatCI(s.targetCI, true) + '），清除概率 <strong>' + formatProbability(s.clearanceProbability) + '</strong>。'
      );
      bullets.push(
        s.medianEndResistantFraction === null
          ? '到疗程结束时所有复现均清除，因此终点耐药占比不定义；仍应报告清除概率与达标概率，而不能用0%代替。'
          : '存活复现中，终点耐药占比中位数为 <strong>' + formatPercent(s.medianEndResistantFraction) +
            '</strong>（95%结果区间 ' + formatCI(s.endResistantCI, false) + '）；终点至少检出1个耐药菌的概率为 <strong>' +
            formatProbability(s.resistantDetectProbability) + '</strong>。比例与总菌量必须一起解释。'
      );
      const d = daily.summary;
      const t = twice.summary;
      bullets.push(
        '等总剂量对照（每药6单位）：每日一次与每日两次的中位总菌量分别为 <strong>' +
        formatPercent(d.medianEndTotalRelative) + '</strong> 与 <strong>' + formatPercent(t.medianEndTotalRelative) +
        '</strong>；终点耐药占比中位数分别为 <strong>' +
        (d.medianEndResistantFraction === null ? '—' : formatPercent(d.medianEndResistantFraction)) +
        '</strong> 与 <strong>' +
        (t.medianEndResistantFraction === null ? '—' : formatPercent(t.medianEndResistantFraction)) +
        '</strong>。这些是有限复现的描述性汇总，不是假设检验。'
      );
      const m = missed.summary;
      bullets.push(
        '漏服组每药累计5单位：中位总菌量为 <strong>' + formatPercent(m.medianEndTotalRelative) +
        '</strong>（每日一次为 ' + formatPercent(d.medianEndTotalRelative) + '），耐药占比中位数为 <strong>' +
        (m.medianEndResistantFraction === null ? '—' : formatPercent(m.medianEndResistantFraction)) +
        '</strong>（每日一次为 ' +
        (d.medianEndResistantFraction === null ? '—' : formatPercent(d.medianEndResistantFraction)) +
        '）。随机模式下不同终点的分布可能分离，不能用一个指标代替整体判断。'
      );
      const note = moduleNote(run);
      if (note) {
        bullets.push(note);
      }
    }

    dom.insightList.innerHTML = bullets.map((text) => '<li>' + text + '</li>').join('');
  }

  /* ------------------------------------------------------------------------
     Main charts
  ------------------------------------------------------------------------ */

  function niceLogCeil(value) {
    const exponent = Math.floor(Math.log10(value));
    const fraction = value / Math.pow(10, exponent);
    const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
    return nice * Math.pow(10, exponent);
  }

  function timeConfig(extra) {
    return Object.assign(
      {
        xDomain: [0, CONSTANTS.DAYS],
        xTicks: [0, 1, 2, 3, 4, 5, 6],
        formatXTick: (value) => String(value),
        xAxisTitle: '时间（天）',
        xTooltip: (point) => '时间 ' + point.x.toFixed(2) + ' 天'
      },
      extra
    );
  }

  function totalBounds(points, extraValues, fallbackSmall) {
    let min = Infinity;
    let max = 0;
    points.forEach((point) => {
      ['total', 'sensitive', 'resistant', 'totalLo', 'totalHi'].forEach((key) => {
        const value = point[key];
        if (Number.isFinite(value) && value > 0) {
          min = Math.min(min, value);
          max = Math.max(max, value);
        }
      });
    });
    (extraValues || []).forEach((value) => {
      if (Number.isFinite(value) && value > 0) {
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    });
    if (!Number.isFinite(min)) {
      min = fallbackSmall || 1;
    }
    return {
      yMin: Math.pow(10, Math.floor(Math.log10(min * 0.8))),
      yMax: niceLogCeil(max * 1.05)
    };
  }

  function renderCharts(run) {
    const multi = run.context.G === 4;
    const immuneOn = run.settings.immuneEnabled;
    const deterministic = run.mode === 'deterministic';

    // Genotype and immune cards are decided before measuring widths.
    dom.genotypeCard.hidden = !multi;
    dom.immuneCard.hidden = !immuneOn;
    dom.extraCharts.hidden = !multi && !immuneOn;

    if (deterministic) {
      const series = run.series;
      const initialR = run.summary.initialResistantFraction;
      const totalPoints = series.map((p) => ({
        x: p.time,
        total: p.total,
        sensitive: p.sensitive,
        resistant: p.resistant
      }));
      const bounds = totalBounds(totalPoints, [run.summary.targetLoad, run.summary.initialTotal]);
      const hasS = totalPoints.some((p) => p.sensitive > 0);
      const hasR = totalPoints.some((p) => p.resistant > 0);
      const totalSeries = [{ key: 'total', label: '总菌量 N', color: '#0d6858', width: 2.6, area: true, areaOpacityTop: 0.14, areaOpacityBottom: 0.005 }];
      if (hasS) {
        totalSeries.push({ key: 'sensitive', label: '敏感菌 S', color: '#6c9c8f', width: 1.8, dash: '5 4' });
      }
      if (hasR) {
        totalSeries.push({ key: 'resistant', label: '耐药菌合计 R', color: '#dd6a48', width: 2.0 });
      }
      Charts.drawXYChart(dom.totalChart, timeConfig({
        points: totalPoints,
        series: totalSeries,
        yType: 'log',
        yMin: bounds.yMin,
        yMax: bounds.yMax,
        yTicks: Charts.logTicks(bounds.yMin, bounds.yMax),
        formatYTick: (value) => '10' + superscript(Math.round(Math.log10(value))),
        threshold: { value: run.summary.targetLoad, label: '1-log 减菌线' },
        legendHost: dom.totalLegend,
        gradientPrefix: 'total',
        height: 310,
        heightCompact: 245,
        tooltipRows: (point) => [
          { label: '总菌量 N', value: formatScientific(point.total, 2) + ' K', color: '#0d6858', y: point.total },
          { label: '敏感菌 S', value: formatScientific(point.sensitive, 2) + ' K', color: '#6c9c8f', y: point.sensitive },
          { label: '耐药菌 R', value: formatScientific(point.resistant, 2) + ' K', color: '#dd6a48', y: point.resistant }
        ]
      }));

      const rPoints = series.map((p) => ({ x: p.time, r: p.resistantFraction * 100 }));
      Charts.drawXYChart(dom.rfracChart, timeConfig({
        points: rPoints,
        series: [{ key: 'r', label: '耐药总占比 fR', color: '#dd6a48', width: 2.4, area: true, areaOpacityTop: 0.26, areaOpacityBottom: 0.015 }],
        yType: 'linear',
        yMin: 0,
        yMax: 100,
        yTicks: [0, 25, 50, 75, 100],
        formatYTick: (value) => Math.round(value) + '%',
        legendHost: dom.rfracLegend,
        gradientPrefix: 'rfrac',
        height: 258,
        heightCompact: 212,
        left: 50,
        compactLeft: 42,
        tooltipRows: (point) => [
          { label: '耐药总占比', value: point.r.toFixed(2) + '%', color: '#dd6a48', y: point.r }
        ]
      }));

      const exposurePoints = series.map((p) => ({
        x: p.time,
        a1: p.antibiotic[0],
        a2: multi ? p.antibiotic[1] : null
      }));
      const exposureValues = exposurePoints.flatMap((p) => [p.a1, p.a2].filter(Number.isFinite));
      const exposureTop = Charts.niceLinearCeil(Math.max.apply(null, exposureValues) * 1.08);
      const exposureSeries = [{ key: 'a1', label: '药物A浓度 A₁', color: '#bf8738', width: 2.2 }];
      if (multi) {
        exposureSeries.push({ key: 'a2', label: '药物B浓度 A₂', color: '#3f7f93', width: 2.2 });
      }
      Charts.drawXYChart(dom.exposureChart, timeConfig({
        points: exposurePoints,
        series: exposureSeries,
        yType: 'linear',
        yMin: 0,
        yMax: exposureTop,
        yTicks: Charts.linearTicks(0, exposureTop, 5),
        formatYTick: (value) => Number(value.toFixed(2)).toString(),
        legendHost: dom.exposureLegend,
        gradientPrefix: 'exposure',
        height: 258,
        heightCompact: 212,
        left: 48,
        compactLeft: 38,
        tooltipRows: (point) => [
          { label: '药物A浓度 A₁', value: point.a1.toFixed(3), color: '#bf8738', y: point.a1 },
          ...(multi ? [{ label: '药物B浓度 A₂', value: point.a2.toFixed(3), color: '#3f7f93', y: point.a2 }] : [])
        ]
      }));

      if (multi) {
        const gPoints = series.map((p) => ({
          x: p.time,
          g0: p.genotypeFractions[0] * 100,
          g1: p.genotypeFractions[1] * 100,
          g2: p.genotypeFractions[2] * 100,
          g3: p.genotypeFractions[3] * 100
        }));
        const labels = run.context.genotypeLabels;
        Charts.drawXYChart(dom.genotypeChart, timeConfig({
          points: gPoints,
          series: labels.map((label, index) => ({
            key: 'g' + index,
            label: label,
            color: GENOTYPE_COLORS[index],
            width: index === 0 ? 2.2 : 2.0,
            dash: index === 0 ? '5 4' : undefined
          })),
          yType: 'linear',
          yMin: 0,
          yMax: 100,
          yTicks: [0, 25, 50, 75, 100],
          formatYTick: (value) => Math.round(value) + '%',
          legendHost: dom.genotypeLegend,
          gradientPrefix: 'genotype',
          height: 258,
          heightCompact: 212,
          left: 50,
          compactLeft: 42,
          tooltipRows: (point) => labels.map((label, index) => ({
            label: label,
            value: point['g' + index].toFixed(2) + '%',
            color: GENOTYPE_COLORS[index],
            y: point['g' + index]
          }))
        }));
      }

      if (immuneOn) {
        const iPoints = series.map((p) => ({ x: p.time, i: p.immune }));
        const iMax = Charts.niceLinearCeil(Math.max(1e-5, ...iPoints.map((p) => p.i)) * 1.08);
        Charts.drawXYChart(dom.immuneChart, timeConfig({
          points: iPoints,
          series: [{ key: 'i', label: '免疫活性 I', color: '#7b5c98', width: 2.2, area: true, areaOpacityTop: 0.24, areaOpacityBottom: 0.02 }],
          yType: 'linear',
          yMin: 0,
          yMax: iMax,
          yTicks: Charts.linearTicks(0, iMax, 5),
          formatYTick: (value) => value.toFixed(iMax < 0.01 ? 4 : iMax < 0.1 ? 3 : 2),
          legendHost: dom.immuneLegend,
          gradientPrefix: 'immune',
          height: 258,
          heightCompact: 212,
          left: 48,
          compactLeft: 40,
          tooltipRows: (point) => [
            { label: '免疫活性 I', value: point.i.toFixed(4), color: '#7b5c98', y: point.i }
          ]
        }));
      }
    } else {
      const series = run.series;
      const totalPoints = series.map((p) => ({
        x: p.time,
        total: p.total.q50,
        totalLo: p.total.q025,
        totalHi: p.total.q975
      }));
      const targetCells = run.summary.initialCells * CONSTANTS.TARGET_FRACTION;
      const bounds = totalBounds(totalPoints, [targetCells, run.summary.initialCells]);
      Charts.drawXYChart(dom.totalChart, timeConfig({
        points: totalPoints,
        series: [
          { key: 'total', label: '中位总菌量（带95%结果区间）', color: '#0d6858', width: 2.6, bandLowKey: 'totalLo', bandHighKey: 'totalHi' }
        ],
        yType: 'log',
        yMin: bounds.yMin,
        yMax: bounds.yMax,
        yTicks: Charts.logTicks(bounds.yMin, bounds.yMax),
        formatYTick: (value) => '10' + superscript(Math.round(Math.log10(value))),
        threshold: { value: targetCells, label: '1-log 减菌线' },
        legendHost: dom.totalLegend,
        gradientPrefix: 'stoch-total',
        height: 310,
        heightCompact: 245,
        tooltipRows: (point) => [
          { label: '中位总菌量', value: point.total === null ? '—' : Math.round(point.total).toLocaleString('en-US') + ' CFU', color: '#0d6858', y: point.total },
          { label: '95%结果区间', value: Math.round(point.totalLo).toLocaleString('en-US') + '–' + Math.round(point.totalHi).toLocaleString('en-US') + ' CFU', color: '#77a899' }
        ]
      }));

      const rPoints = series.map((p) => ({
        x: p.time,
        r: p.resistantFraction.q50 === null ? null : p.resistantFraction.q50 * 100,
        rLo: p.resistantFraction.q025 === null ? null : p.resistantFraction.q025 * 100,
        rHi: p.resistantFraction.q975 === null ? null : p.resistantFraction.q975 * 100
      }));
      Charts.drawXYChart(dom.rfracChart, timeConfig({
        points: rPoints,
        series: [
          { key: 'r', label: '存活复现中位耐药占比（带95%结果区间）', color: '#dd6a48', width: 2.4, bandLowKey: 'rLo', bandHighKey: 'rHi' }
        ],
        yType: 'linear',
        yMin: 0,
        yMax: 100,
        yTicks: [0, 25, 50, 75, 100],
        formatYTick: (value) => Math.round(value) + '%',
        legendHost: dom.rfracLegend,
        gradientPrefix: 'stoch-rfrac',
        height: 258,
        heightCompact: 212,
        left: 50,
        compactLeft: 42,
        tooltipRows: (point) => [
          { label: '耐药占比中位数', value: point.r === null ? '—（无存活复现）' : point.r.toFixed(2) + '%', color: '#dd6a48', y: point.r }
        ]
      }));

      const exposurePoints = series.map((p) => ({
        x: p.time,
        a1: p.antibiotic[0],
        a2: multi ? p.antibiotic[1] : null
      }));
      const exposureValues = exposurePoints.flatMap((p) => [p.a1, p.a2].filter(Number.isFinite));
      const exposureTop = Charts.niceLinearCeil(Math.max.apply(null, exposureValues) * 1.08);
      const exposureSeries = [{ key: 'a1', label: '药物A浓度 A₁', color: '#bf8738', width: 2.2 }];
      if (multi) {
        exposureSeries.push({ key: 'a2', label: '药物B浓度 A₂', color: '#3f7f93', width: 2.2 });
      }
      Charts.drawXYChart(dom.exposureChart, timeConfig({
        points: exposurePoints,
        series: exposureSeries,
        yType: 'linear',
        yMin: 0,
        yMax: exposureTop,
        yTicks: Charts.linearTicks(0, exposureTop, 5),
        formatYTick: (value) => Number(value.toFixed(2)).toString(),
        legendHost: dom.exposureLegend,
        gradientPrefix: 'stoch-exposure',
        height: 258,
        heightCompact: 212,
        left: 48,
        compactLeft: 38,
        tooltipRows: (point) => [
          { label: '药物A浓度 A₁', value: point.a1.toFixed(3), color: '#bf8738', y: point.a1 },
          ...(multi ? [{ label: '药物B浓度 A₂', value: point.a2.toFixed(3), color: '#3f7f93', y: point.a2 }] : [])
        ]
      }));

      if (multi) {
        const gPoints = series.map((p) => ({
          x: p.time,
          g0: p.genotypeMeans[0] === null ? null : p.genotypeMeans[0] * 100,
          g1: p.genotypeMeans[1] === null ? null : p.genotypeMeans[1] * 100,
          g2: p.genotypeMeans[2] === null ? null : p.genotypeMeans[2] * 100,
          g3: p.genotypeMeans[3] === null ? null : p.genotypeMeans[3] * 100
        }));
        const labels = run.context.genotypeLabels;
        Charts.drawXYChart(dom.genotypeChart, timeConfig({
          points: gPoints,
          series: labels.map((label, index) => ({
            key: 'g' + index,
            label: label,
            color: GENOTYPE_COLORS[index],
            width: index === 0 ? 2.2 : 2.0,
            dash: index === 0 ? '5 4' : undefined
          })),
          yType: 'linear',
          yMin: 0,
          yMax: 100,
          yTicks: [0, 25, 50, 75, 100],
          formatYTick: (value) => Math.round(value) + '%',
          legendHost: dom.genotypeLegend,
          gradientPrefix: 'stoch-genotype',
          height: 258,
          heightCompact: 212,
          left: 50,
          compactLeft: 42,
          tooltipRows: (point) => labels.map((label, index) => ({
            label: label,
            value: point['g' + index] === null ? '—（无存活复现）' : point['g' + index].toFixed(2) + '%',
            color: GENOTYPE_COLORS[index],
            y: point['g' + index]
          }))
        }));
      }

      if (immuneOn) {
        const iPoints = series.map((p) => ({
          x: p.time,
          i: p.immune.q50 === null ? null : p.immune.q50,
          iLo: p.immune.q025 === null ? null : p.immune.q025,
          iHi: p.immune.q975 === null ? null : p.immune.q975
        }));
        const finite = iPoints.flatMap((p) => [p.i, p.iLo, p.iHi].filter(Number.isFinite));
        const iMax = Charts.niceLinearCeil(Math.max(1e-5, ...finite) * 1.08);
        Charts.drawXYChart(dom.immuneChart, timeConfig({
          points: iPoints,
          series: [{ key: 'i', label: '中位免疫活性（带95%结果区间）', color: '#7b5c98', width: 2.2, bandLowKey: 'iLo', bandHighKey: 'iHi' }],
          yType: 'linear',
          yMin: 0,
          yMax: iMax,
          yTicks: Charts.linearTicks(0, iMax, 5),
          formatYTick: (value) => value.toFixed(iMax < 0.01 ? 4 : iMax < 0.1 ? 3 : 2),
          legendHost: dom.immuneLegend,
          gradientPrefix: 'stoch-immune',
          height: 258,
          heightCompact: 212,
          left: 48,
          compactLeft: 40,
          tooltipRows: (point) => [
            { label: '免疫活性中位数', value: point.i === null ? '—' : point.i.toFixed(4), color: '#7b5c98', y: point.i }
          ]
        }));
      }
    }

    dom.totalFoot.textContent = deterministic
      ? '对数刻度；K=1。'
      : '对数刻度；单位 CFU；实线为中位数，带区为 95% 结果区间。';
    dom.rfracFoot.textContent = deterministic ? 'f_R = R / (S + R)。' : '仅统计存活复现。';
    dom.exposureFoot.textContent = '模型浓度；单室、瞬时给药、一级消除。' + (multi ? '' : '');
    dom.genotypeFoot.textContent = deterministic ? 'S、R₁、R₂、R₁₂ 占比。' : '存活复现中的均值构成。';
    dom.immuneFoot.textContent = 'I：dI/dt = αN − δI。';
  }

  /* ------------------------------------------------------------------------
     Parameter table
  ------------------------------------------------------------------------ */

  function currentParameterText(key) {
    const settings = state.settings;
    if (key === 'log10InitialResistantFraction' && settings.initialResistanceZero) {
      return '0（从零开始）';
    }
    const text = SLIDER_META[key].format(settings[key]);
    if (key === 'halfLifeB' || key === 'killRateB') {
      return settings.multidrugEnabled ? text : text + '（未启用）';
    }
    if (key === 'mutationRateLog10') {
      return settings.mutationEnabled ? text : text + '（未启用）';
    }
    if (key === 'conjugationRate') {
      return settings.hgtEnabled ? text : text + '（未启用）';
    }
    if (key === 'immuneActivation' || key === 'immuneKilling') {
      return settings.immuneEnabled ? text : text + '（未启用）';
    }
    if (key === 'log10CarryingCapacity' || key === 'replicates' || key === 'seed') {
      return settings.stochastic ? text : text + '（仅随机）';
    }
    return text;
  }

  function rangeText(key) {
    const bounds = BOUNDS[key];
    return '默认 ' + formatAxisValue(key, DEFAULTS[key]) + ' · 范围 ' + formatAxisValue(key, bounds.min) + '–' + formatAxisValue(key, bounds.max);
  }

  function updateParameterTable() {
    const adjustable = PARAMETER_DOCS.map((doc) => {
      return (
        '<tr><td>' + doc.label + '</td><td>' + doc.symbol + '</td>' +
        '<td><span class="param-current">' + currentParameterText(doc.key) + '</span></td>' +
        '<td class="param-range">' + rangeText(doc.key) + '</td></tr>'
      );
    });
    const fixed = FIXED_DOCS.map((doc) => {
      return (
        '<tr><td>' + doc.label + '</td><td>' + doc.symbol + '</td><td><span class="param-current">' + doc.value + '</span></td>' +
        '<td class="param-range">固定</td></tr>'
      );
    });
    dom.parameterTableBody.innerHTML = adjustable.join('') + fixed.join('');
  }

  /* ------------------------------------------------------------------------
     Robustness UI
  ------------------------------------------------------------------------ */

  function renderUncertaintyRanges() {
    const keys = AN.activeParameterKeys(state.settings).filter((key) => AN.UNCERTAINTY_RANGES[key]);
    dom.uncertaintyRanges.innerHTML = keys
      .map((key) => {
        const r = AN.UNCERTAINTY_RANGES[key];
        return (
          '<div class="uncertainty-range-row"><span>' + r.label + '</span><span>' +
          formatAxisValue(key, r.min) + ' – ' + formatAxisValue(key, r.max) + '</span></div>'
        );
      })
      .join('');
  }

  function renderOATChart(meta) {
    const { result, metric } = meta;
    const points = result.rows.map((row) => ({
      x: row.x,
      daily: metric === 'log' ? row.dailyLogReduction : row.dailyResistantFraction * 100,
      twice: metric === 'log' ? row.twiceLogReduction : row.twiceResistantFraction * 100,
      dLog: row.dLog,
      dR: row.dR
    }));
    let yMin;
    let yMax;
    let yTicks;
    let formatYTick;
    if (metric === 'log') {
      const values = points.flatMap((p) => [p.daily, p.twice]);
      yMin = Math.min(0, Math.min.apply(null, values) * 1.05);
      yMax = Math.max(0.2, Math.max.apply(null, values) * 1.08);
      yTicks = Charts.linearTicks(yMin, yMax, 5);
      formatYTick = (value) => value.toFixed(2);
    } else {
      yMin = 0;
      yMax = 100;
      yTicks = [0, 25, 50, 75, 100];
      formatYTick = (value) => Math.round(value) + '%';
    }
    const xTicks = Charts.linearTicks(result.bounds.min, result.bounds.max, 6);
    Charts.drawXYChart(dom.oatChart, {
      points,
      series: [
        { key: 'daily', label: '每日一次', color: '#0d6858', width: 2.4 },
        { key: 'twice', label: '每日两次', color: '#dd6a48', width: 2.4 }
      ],
      xDomain: [result.bounds.min, result.bounds.max],
      xTicks,
      formatXTick: (value) => formatAxisValue(result.key, value),
      xAxisTitle: result.label,
      xTooltip: (point) => result.label + ' = ' + formatAxisValue(result.key, point.x),
      yType: 'linear',
      yMin,
      yMax,
      yTicks,
      formatYTick,
      legendHost: dom.oatLegend,
      gradientPrefix: 'oat',
      height: 236,
      heightCompact: 212,
      left: 54,
      compactLeft: 44,
      tooltipRows: (point) => [
        { label: '每日一次', value: point.daily.toFixed(2) + (metric === 'rfrac' ? '%' : ' log₁₀'), color: '#0d6858', y: point.daily },
        { label: '每日两次', value: point.twice.toFixed(2) + (metric === 'rfrac' ? '%' : ' log₁₀'), color: '#dd6a48', y: point.twice }
      ]
    });
    const diffs = points.map((p) => (metric === 'log' ? p.dLog : p.dR));
    let changes = 0;
    let lastSign = 0;
    for (const diff of diffs) {
      const sign = Math.sign(diff);
      if (sign !== 0) {
        if (lastSign !== 0 && sign !== lastSign) {
          changes += 1;
        }
        lastSign = sign;
      }
    }
    dom.oatStatus.textContent = '已完成；差值符号变化 ' + changes + ' 次。';
  }

  function runOAT() {
    const key = dom.oatParam.value;
    const metric = dom.oatMetric.value;
    dom.oatRun.disabled = true;
    dom.oatStatus.textContent = '计算中…';
    window.setTimeout(() => {
      try {
        const result = AN.runOAT(state.settings, key, 17);
        state.lastOAT = { result, metric };
        renderOATChart(state.lastOAT);
      } catch (error) {
        console.error(error);
        dom.oatStatus.textContent = '扫描失败：' + error.message;
      } finally {
        dom.oatRun.disabled = false;
      }
    }, 25);
  }

  function renderGridChart(meta) {
    const { result, metric } = meta;
    const scale = metric === 'dR' ? 100 : 1;
    const values = result.cells.map((row) => row.map((cell) => cell[metric] * scale));
    const positiveIsGood = metric === 'dLog';
    const xKey = result.xKey;
    const yKey = result.yKey;
    const xLabel = AN.KEY_META[xKey].label;
    const yLabel = AN.KEY_META[yKey].label;
    const unit = metric === 'dR' ? ' 个百分点' : ' log₁₀';
    Charts.drawHeatmap(dom.heatmapWrap, {
      xs: result.xs,
      ys: result.ys,
      values,
      xLabel,
      yLabel,
      formatXTick: (value) => formatAxisValue(xKey, value),
      formatYTick: (value) => formatAxisValue(yKey, value),
      positiveIsGood,
      legendLow: metric === 'dLog' ? '每日两次更优' : '每日一次更低',
      legendHigh: metric === 'dLog' ? '每日一次更优' : '每日一次更高',
      negativeLabel: metric === 'dLog' ? '负差：每日两次更优' : '负差：每日一次更低',
      zeroLabel: '0',
      positiveLabel: metric === 'dLog' ? '正差：每日一次更优' : '正差：每日一次更高',
      cellTitle: (xi, yi, value) =>
        xLabel + '=' + formatAxisValue(xKey, result.xs[xi]) + '；' +
        yLabel + '=' + formatAxisValue(yKey, result.ys[yi]) + '；Δ=' +
        formatSignedNumber(value, metric === 'dR' ? 1 : 2) + unit,
      cellLabel: (value) => {
        if (metric === 'dR') {
          return Math.abs(value) < 0.05 ? '0' : formatSignedNumber(value, 1);
        }
        return Math.abs(value) < 0.005 ? '0' : formatSignedNumber(value, 2);
      }
    });
    dom.gridNote.textContent =
      '差值 = 每日一次 − 每日两次。' +
      (metric === 'dLog'
        ? '青绿：每日一次总菌量更低；赭红：每日两次更低。'
        : '赭红：每日一次耐药占比更高；青绿：每日一次更低。');
  }

  function runGrid() {
    const xKey = dom.gridX.value;
    const yKey = dom.gridY.value;
    const metric = dom.gridMetric.value;
    if (xKey === yKey) {
      dom.gridStatus.textContent = '横轴与纵轴参数不能相同，请选择两个不同参数。';
      return;
    }
    dom.gridRun.disabled = true;
    dom.gridStatus.textContent = '计算中…';
    window.setTimeout(() => {
      try {
        const result = AN.runGrid(state.settings, xKey, yKey, 9);
        state.lastGrid = { result, metric };
        renderGridChart(state.lastGrid);
        const cells = result.cells.flat();
        const tradeoff = cells.filter((c) => c.dLog > 0 && c.dR > 0).length;
        const dailyWinsBoth = cells.filter((c) => c.dLog > 0 && c.dR < 0).length;
        const twiceWinsBoth = cells.filter((c) => c.dLog < 0 && c.dR < 0).length;
        dom.gridStatus.textContent =
          '81个网格点；此消彼长 ' + tradeoff + ' 个。';
      } catch (error) {
        console.error(error);
        dom.gridStatus.textContent = '方向图失败：' + error.message;
      } finally {
        dom.gridRun.disabled = false;
      }
    }, 25);
  }

  function probabilityResultRow(label, record, note) {
    return (
      '<div class="probability-row"><span>' + label + '</span><strong>' + formatProbability(record.probability) + '</strong>' +
      '<small>' + record.count + '/' + '160；Wilson 95% CI ' + formatCI([record.lower, record.upper], true) + (note ? '；' + note : '') + '</small></div>'
    );
  }

  function renderUncertaintyResult(result) {
    const p = result.probabilities;
    dom.uncertaintyResult.innerHTML =
      '<div class="uncertainty-probs">' +
      probabilityResultRow('每日一次总菌量更低（Δlog₁₀ > 0）', p.dailyLowerTotal) +
      probabilityResultRow('每日一次耐药占比更高（ΔfR > 0）', p.dailyHigherResistance) +
      probabilityResultRow('每日一次总菌量更低、但耐药占比更高', p.both) +
      probabilityResultRow('每日一次两个终点都更优', p.dailyBetterBoth) +
      '</div>' +
      '<div class="uncertainty-extra">Δlog₁₀ 中位数 ' + formatSignedNumber(result.dLogQuantiles.q50, 3) +
      '，95%结果区间 ' + formatSignedNumber(result.dLogQuantiles.q025, 3) + ' 至 ' + formatSignedNumber(result.dLogQuantiles.q975, 3) +
      '。<br>ΔfR 中位数 ' + formatSignedNumber(result.dRQuantiles.q50 * 100, 2) +
      ' 个百分点，95%结果区间 ' + formatSignedNumber(result.dRQuantiles.q025 * 100, 2) + ' 至 ' +
      formatSignedNumber(result.dRQuantiles.q975 * 100, 2) + ' 个百分点。<br>抽样 ' + result.n +
      ' 组；种子 = ' + state.settings.seed + ' + 104729。</div>';
  }

  function runUncertainty() {
    dom.uncertaintyRun.disabled = true;
    dom.uncertaintyStatus.textContent = '计算中…';
    dom.uncertaintyResult.innerHTML = '<div class="uncertainty-placeholder">计算中…</div>';
    window.setTimeout(() => {
      try {
        const result = AN.runParameterUncertainty(state.settings, 160, state.settings.seed + 104729);
        renderUncertaintyResult(result);
        dom.uncertaintyStatus.textContent = '已完成：' + result.n + ' 组抽样。';
      } catch (error) {
        console.error(error);
        dom.uncertaintyStatus.textContent = '参数不确定性分析失败：' + error.message;
        dom.uncertaintyResult.innerHTML = '<div class="uncertainty-placeholder">本次计算失败。请检查是否至少有一个可用参数。</div>';
      } finally {
        dom.uncertaintyRun.disabled = false;
      }
    }, 30);
  }

  /* ------------------------------------------------------------------------
     CSV / JSON exports
  ------------------------------------------------------------------------ */

  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function timestamp() {
    return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  }

  function exportCurrentCsv() {
    if (!state.results) {
      return;
    }
    const run = state.results[state.schedule];
    const s = run.settings;
    const G = run.context.G;
    const nD = run.context.nD;
    const lines = [
      '# Antibiotic resistance sandbox v2 — teaching model, not for clinical use',
      '# mode=' + run.mode + '; schedule=' + state.schedule + '; activeModules=' +
        JSON.stringify({
          multidrugEnabled: s.multidrugEnabled,
          mutationEnabled: s.mutationEnabled,
          hgtEnabled: s.hgtEnabled,
          immuneEnabled: s.immuneEnabled,
          stochastic: s.stochastic
        }),
      '# settings=' + JSON.stringify(s),
      '# constants=' + JSON.stringify(CONSTANTS)
    ];
    if (run.mode === 'deterministic') {
      const headers = ['time_days'];
      for (let d = 0; d < nD; d += 1) headers.push('antibiotic_A' + (d + 1));
      headers.push('immune_I');
      for (let g = 0; g < G; g += 1) headers.push('B_genotype_' + g);
      headers.push('total_N', 'sensitive_S', 'resistant_R', 'resistant_fraction');
      lines.push(headers.join(','));
      run.series.forEach((p) => {
        const row = [p.time.toFixed(3)];
        p.antibiotic.forEach((value) => row.push(value.toExponential(8)));
        row.push(p.immune.toExponential(8));
        p.genotypeFractions.forEach((_, index) => {
          // The sampled normalized genotype density is fraction * total.
          row.push((p.genotypeFractions[index] * p.total).toExponential(8));
        });
        row.push(p.total.toExponential(8), p.sensitive.toExponential(8), p.resistant.toExponential(8), p.resistantFraction.toExponential(8));
        lines.push(row.join(','));
      });
    } else {
      const headers = ['time_days'];
      for (let d = 0; d < nD; d += 1) headers.push('antibiotic_A' + (d + 1));
      headers.push('immune_median', 'total_median', 'total_q025', 'total_q975', 'resistant_fraction_median', 'resistant_fraction_q025', 'resistant_fraction_q975');
      for (let g = 0; g < G; g += 1) headers.push('genotype_mean_share_' + g);
      lines.push(headers.join(','));
      run.series.forEach((p) => {
        const row = [p.time.toFixed(3)];
        p.antibiotic.forEach((value) => row.push(value.toExponential(8)));
        row.push(
          p.immune.q50.toExponential(8),
          p.total.q50.toExponential(8),
          p.total.q025.toExponential(8),
          p.total.q975.toExponential(8),
          p.resistantFraction.q50 === null ? '' : p.resistantFraction.q50.toExponential(8),
          p.resistantFraction.q025 === null ? '' : p.resistantFraction.q025.toExponential(8),
          p.resistantFraction.q975 === null ? '' : p.resistantFraction.q975.toExponential(8)
        );
        p.genotypeMeans.forEach((value) => row.push(value === null ? '' : value.toExponential(8)));
        lines.push(row.join(','));
      });
    }
    downloadBlob('abx-sandbox-v2_' + state.schedule + '_' + timestamp() + '.csv', '\uFEFF' + lines.join('\n') + '\n', 'text/csv;charset=utf-8');
  }

  function exportEndpointsCsv() {
    if (!state.results) {
      return;
    }
    const header = [
      'schedule', 'mode', 'cumulative_per_drug', 'cumulative_all_drugs',
      'end_total_relative', 'end_total_ci_low', 'end_total_ci_high',
      'end_resistant_fraction_median_or_det', 'end_r_ci_low', 'end_r_ci_high',
      'log10_reduction_det_or_median', 'reached_target_det', 'target_probability', 'target_ci_low', 'target_ci_high',
      'clearance_probability', 'clearance_ci_low', 'clearance_ci_high',
      'resistant_detect_probability', 'resistant_detect_ci_low', 'resistant_detect_ci_high',
      'high_resistance_probability', 'double_resistant_detect_probability',
      'replicates', 'K', 'seed', 'active_modules'
    ];
    const lines = [
      '# Antibiotic resistance sandbox v2 — endpoint summary (teaching model; not clinical)',
      '# settings=' + JSON.stringify(state.settings),
      header.join(',')
    ];
    SCHEDULE_ORDER.forEach((id) => {
      const run = state.results[id];
      const s = run.settings;
      const moduleFlags = JSON.stringify({
        multi: s.multidrugEnabled, mutation: s.mutationEnabled, hgt: s.hgtEnabled, immune: s.immuneEnabled, stochastic: s.stochastic
      });
      if (run.mode === 'deterministic') {
        const q = run.summary;
        lines.push([
          id, 'deterministic', q.totalDosePerDrug, q.totalDoseAllDrugs,
          q.endRelativeLoad, '', '', q.endResistantFraction, '', '',
          q.log10Reduction, q.reachedTarget, '', '', '', '', '', '', '', '', '', '', '',
          '', run.context.K, '', moduleFlags
        ].join(','));
      } else {
        const q = run.summary;
        lines.push([
          id, 'stochastic', q.totalDosePerDrug, q.totalDoseAllDrugs,
          q.medianEndTotalRelative, q.endTotalCI[0], q.endTotalCI[1],
          q.medianEndResistantFraction === null ? '' : q.medianEndResistantFraction,
          q.endResistantCI[0] === null ? '' : q.endResistantCI[0],
          q.endResistantCI[1] === null ? '' : q.endResistantCI[1],
          q.log10ReductionMedian, '', q.targetProbability, q.targetCI[0], q.targetCI[1],
          q.clearanceProbability, q.clearanceCI[0], q.clearanceCI[1],
          q.resistantDetectProbability, q.resistantDetectCI[0], q.resistantDetectCI[1],
          q.highResistanceProbability,
          q.doubleResistantDetectProbability === null ? '' : q.doubleResistantDetectProbability,
          q.replicates, q.K, q.seed, moduleFlags
        ].join(','));
      }
    });
    downloadBlob('abx-sandbox-v2_endpoints_' + timestamp() + '.csv', '\uFEFF' + lines.join('\n') + '\n', 'text/csv;charset=utf-8');
  }

  function exportConfigJson() {
    const payload = {
      model: 'Antibiotic resistance enrichment sandbox',
      version: '2.0.0',
      exportedAt: new Date().toISOString(),
      currentSchedule: state.schedule,
      settings: state.settings,
      constants: CONSTANTS,
      caveat: 'Teaching prototype with illustrative parameters; not a clinical prediction tool.'
    };
    downloadBlob('abx-sandbox-v2_config_' + timestamp() + '.json', JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  }

  /* ------------------------------------------------------------------------
     Event wiring
  ------------------------------------------------------------------------ */

  function onFlagChange(flag, checked) {
    state.settings[flag] = checked;
    const flagChanged = true;
    afterSettingChange(flagChanged);
  }

  function attachEvents() {
    dom.scheduleList.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-schedule]');
      if (button) {
        setSchedule(button.getAttribute('data-schedule'));
      }
    });

    dom.comparisonBody.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-schedule]');
      if (button) {
        setSchedule(button.getAttribute('data-schedule'));
      }
    });

    document.addEventListener('input', (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || !input.dataset.param) {
        return;
      }
      if (input.type === 'range') {
        onParamInput(input.dataset.param, Number(input.value));
      }
    });

    document.addEventListener('change', (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) {
        return;
      }
      if (input.dataset.flag) {
        onFlagChange(input.dataset.flag, input.checked);
        return;
      }
      if (input.dataset.param && input.type === 'number') {
        const key = input.dataset.param;
        const bounds = BOUNDS[key];
        let value = Number(input.value);
        if (!Number.isFinite(value)) {
          value = state.settings[key];
        }
        value = Math.min(bounds.max, Math.max(bounds.min, value));
        input.value = String(value);
        onParamInput(key, value);
      }
    });

    dom.resetButton.addEventListener('click', resetAll);
    dom.runStochasticControls.addEventListener('click', runStochasticNow);
    dom.runStochasticBanner.addEventListener('click', runStochasticNow);
    dom.downloadCurrent.addEventListener('click', exportCurrentCsv);
    dom.downloadEndpoints.addEventListener('click', exportEndpointsCsv);
    dom.downloadConfig.addEventListener('click', exportConfigJson);

    dom.oatRun.addEventListener('click', runOAT);
    dom.gridRun.addEventListener('click', runGrid);
    dom.uncertaintyRun.addEventListener('click', runUncertainty);

    dom.oatParam.addEventListener('change', () => {
      if (state.lastOAT) {
        state.lastOAT = null;
        dom.oatChart.innerHTML = '';
        dom.oatLegend.innerHTML = '';
      dom.oatStatus.textContent = '参数已改变，请重新运行。';
      }
    });
    dom.oatMetric.addEventListener('change', () => {
      if (state.lastOAT) {
        state.lastOAT = null;
        dom.oatChart.innerHTML = '';
        dom.oatLegend.innerHTML = '';
        dom.oatStatus.textContent = '终点已改变，请重新运行。';
      }
    });
    dom.gridX.addEventListener('change', invalidateGridDisplay);
    dom.gridY.addEventListener('change', invalidateGridDisplay);
    dom.gridMetric.addEventListener('change', invalidateGridDisplay);

    window.addEventListener('resize', () => {
      if (state.results && !state.running) {
        renderCharts(state.results[state.schedule]);
      }
      if (state.lastOAT) {
        renderOATChart(state.lastOAT);
      }
      if (state.lastGrid) {
        renderGridChart(state.lastGrid);
      }
    });
  }

  function invalidateGridDisplay() {
    if (state.lastGrid) {
      state.lastGrid = null;
      dom.heatmapWrap.innerHTML = '';
      dom.gridStatus.textContent = '选择已改变，请重新生成。';
    }
  }

  /* ------------------------------------------------------------------------
     Initialisation
  ------------------------------------------------------------------------ */

  function init() {
    cacheDom();
    renderStaticControls();
    updateControlValues();
    updateParameterTable();
    attachEvents();
    refreshOptionsIfNeeded();
    dom.uncertaintyResult.innerHTML = '<div class="uncertainty-placeholder">尚未运行。</div>';
    runDeterministicNow();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
