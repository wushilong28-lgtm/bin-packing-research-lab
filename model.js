(function (root, factory) {
  const model = factory();
  if (typeof module === "object" && module.exports) module.exports = model;
  else root.BudgetLab = model;
})(globalThis, function () {
  "use strict";

  const GRID = 1000;
  const UTILITY = GRID * GRID;
  const policies = [
    { id: "satisfaction", label: "满意度阈值策略", short: "满意度阈值", color: "#843d87",
      rule: "首项选 S。此后，只用已完成的 S 任务计算平均满意度。" },
    { id: "feedback", label: "即时反馈策略", short: "即时反馈策略", color: "#087d83",
      rule: "首项选 S。此后，只看上一项已完成任务的满意度。完成 H 后满意度为 1，下一项会选 S。" },
    { id: "simple", label: "始终 S", short: "始终 S", color: "#697b83", mode: "S",
      rule: "每项任务都选简单模式 S。任务大小超过上限 s 时，该项满意度会下降。" },
    { id: "hard", label: "始终 H", short: "始终 H", color: "#a45b18", mode: "H",
      rule: "每项任务都选困难模式 H。每个已完成任务的满意度为 1，单项额度消耗至少为 h。" },
  ];
  const strategies = [{ id: "offline", label: "离线最优", short: "离线最优", color: "#172e47" }, ...policies];
  const packingAlgorithms = [
    { id: "first-fit", label: "First Fit", rule: "按开箱顺序，选择第一个能容纳任务的箱子。都放不下时新开一箱。" },
    { id: "best-fit", label: "Best Fit", rule: "选择放入后剩余空间最小的可用箱。并列时选最早开的箱，都放不下时新开一箱。" },
    { id: "next-fit", label: "Next Fit", rule: "只尝试当前箱。放不下时关闭当前箱，新开一箱放入任务。" },
    { id: "random-fit", label: "Random Fit", rule: "在能容纳任务的箱子中等概率选择一个。都放不下时新开一箱。相同参数和种子可复现实验。" },
    { id: "two-layer-ff", label: "双层 First Fit", rule: "适用于 0 < s < 0.5 且 s + h = 1。消耗恰为 s 的 S 任务先填能容纳它的普通 H 箱，找不到才预留。消耗恰为 h 的 H 任务优先与最早预留的 S 配对。其余任务和超出预留上限的 S 按普通 First Fit 装箱。" },
  ];

  function units(value) {
    const valueText = String(value).trim();
    if (!/^(?:\d+(?:\.\d{0,3})?|\.\d{1,3})$/.test(valueText)) {
      throw new Error("数值须为非负数，最多保留 3 位小数。");
    }
    const [integer, fraction = ""] = valueText.split(".");
    return Number(integer || 0) * GRID + Number(fraction.padEnd(3, "0"));
  }

  function outcomes(size, config) {
    const simpleCost = Math.min(config.s, size);
    const hardCost = Math.max(config.h, size);
    const loss = Math.min(UTILITY, config.beta * Math.max(0, size - config.s));
    return {
      S: { cost: simpleCost, utility: UTILITY - loss },
      H: { cost: hardCost, utility: UTILITY },
      weight: hardCost - simpleCost,
      gain: loss,
    };
  }

  // Each prefix shares the same 0/1 upgrade table. Backward updates use each
  // upgrade once. The available capacity for upgrades shrinks as S costs accrue.
  function solveOffline(jobs, config) {
    const data = jobs.map((job) => outcomes(job.size, config));
    const capacity = Math.min(config.budget, data.reduce((sum, item) => sum + item.weight, 0));
    const gains = new Int32Array(capacity + 1);
    const decisions = [];
    const prefixes = [{ k: 0, baseCost: 0, baseUtility: 0, remainder: config.budget, gain: 0, utility: 0 }];
    let best = { k: 0, utility: 0, allowance: 0 };
    let baseCost = 0;
    let baseUtility = 0;
    let coveredWeight = 0;

    for (const [index, item] of data.entries()) {
      baseCost += item.S.cost;
      baseUtility += item.S.utility;
      const remainder = config.budget - baseCost;
      if (remainder < 0) break;
      const previousWeight = coveredWeight;
      coveredWeight += item.weight;
      const maxCapacity = Math.min(capacity, remainder, coveredWeight);
      const flags = new Uint8Array(maxCapacity + 1);

      for (let b = maxCapacity; b >= 0; b--) {
        const without = gains[Math.min(b, previousWeight)];
        const withUpgrade = b >= item.weight
          ? gains[Math.min(b - item.weight, previousWeight)] + item.gain : -1;
        gains[b] = Math.max(without, withUpgrade);
        if (withUpgrade > without) flags[b] = 1;
      }
      decisions.push({ flags, previousWeight, weight: item.weight });
      const utility = baseUtility + gains[maxCapacity];
      prefixes.push({ k: index + 1, baseCost, baseUtility, remainder, gain: gains[maxCapacity], utility });
      if (utility > best.utility) {
        // Find the least upgrade budget attaining the winning value.
        let left = 0;
        let right = maxCapacity;
        while (left < right) {
          const middle = (left + right) >>> 1;
          if (gains[middle] < gains[maxCapacity]) left = middle + 1;
          else right = middle;
        }
        best = { k: index + 1, utility, allowance: left };
      }
    }

    const modes = Array(best.k).fill("S");
    let b = best.allowance;
    for (let index = best.k - 1; index >= 0; index--) {
      const decision = decisions[index];
      if (decision.flags[b]) {
        modes[index] = "H";
        b -= decision.weight;
      }
      b = Math.min(b, decision.previousWeight);
    }
    return { modes, prefixes, utility: best.utility };
  }

  function createMetrics(config) {
    return { spend: 0, utility: 0, k: 0, high: 0, budget: config.budget, bins: [], rows: [], stopped: null };
  }

  function firstFit(bins, size) {
    return bins.findIndex((space) => space >= size);
  }

  function makeTwoLayerSelector({ s, h, reservationLimit = 10 }) {
    if (!(s > 0 && s < GRID / 2 && s + h === GRID)) {
      throw new Error("双层 First Fit 需要 0 < s < 0.5 且 h = 1 − s，请调整模型参数。");
    }
    if (!Number.isInteger(reservationLimit) || reservationLimit < 0 || reservationLimit > 5000) {
      throw new Error("预留上限 K 须为 0 至 5000 的整数。");
    }
    if (reservationLimit === 0) return firstFit;

    const pending = []; // FIFO bin indices; paired bins stay outside the ordinary layer.
    const ordinary = new Set();
    const ordinaryHard = new Set();
    return (bins, size, index, mode) => {
      if (mode === "S" && size === s) {
        const hardBin = bins.findIndex((space, bin) => ordinaryHard.has(bin) && space >= size);
        if (hardBin !== -1) return hardBin;
        if (pending.length < reservationLimit) {
          pending.push(bins.length);
          return -1;
        }
      }
      if (mode === "H" && size === h && pending.length) return pending.shift();

      const first = bins.findIndex((space, bin) => ordinary.has(bin) && space >= size);
      const bin = first === -1 ? bins.length : first;
      ordinary.add(bin);
      if (mode === "H") ordinaryHard.add(bin);
      return first;
    };
  }

  function makeBinSelector(config, seed, jobCount) {
    switch (config.packingAlgorithm ?? "first-fit") {
      case "first-fit":
        return firstFit;
      case "two-layer-ff":
        return makeTwoLayerSelector(config);
      case "best-fit":
        return (bins, size) => {
          let best = -1;
          for (let i = 0; i < bins.length; i++) {
            if (bins[i] >= size && (best === -1 || bins[i] < bins[best])) best = i;
          }
          return best;
        };
      case "next-fit":
        return (bins, size) => bins.at(-1) >= size ? bins.length - 1 : -1;
      case "random-fit": {
        // Each strategy uses the same draw for the same job in this trial.
        const random = rng(seed ^ 0x9e3779b9);
        const draws = Array.from({ length: jobCount }, random);
        return (bins, size, index) => {
          const candidates = [];
          for (let i = 0; i < bins.length; i++) {
            if (bins[i] >= size) candidates.push(i);
          }
          return candidates.length ? candidates[Math.floor(draws[index] * candidates.length)] : -1;
        };
      }
      default:
        throw new Error("未知的装箱算法。");
    }
  }

  function accept(metrics, job, index, mode, result, decision, selectBin) {
    const before = metrics.budget - metrics.spend;
    if (result.cost > before) throw new Error("预算校验失败。");
    let bin = selectBin(metrics.bins, result.cost, index, mode);
    if (bin === -1) {
      bin = metrics.bins.length;
      metrics.bins.push(GRID);
    }
    metrics.bins[bin] -= result.cost;
    metrics.k++;
    metrics.high += Number(mode === "H");
    metrics.spend += result.cost;
    metrics.utility += result.utility;
    metrics.rows.push({ ...job, index, mode, cost: result.cost, utility: result.utility,
      total: metrics.utility, remaining: before - result.cost, bin: bin + 1, decision });
  }

  function chooseBySatisfaction(remaining, budget, history) {
    const { count, sum } = history;
    // Compare the two fractions by their integer products so ties always select S.
    const belowThreshold = sum * budget < remaining * count * UTILITY;
    const reason = count === 0 ? "首次选择" : remaining < GRID ? "余额低于 1"
      : belowThreshold ? "低于阈值" : "达到或超过阈值";
    return {
      mode: count > 0 && remaining >= GRID && belowThreshold ? "H" : "S",
      count, mean: count ? sum / (count * UTILITY) : null,
      threshold: budget ? remaining / budget : null, remaining, reason,
    };
  }

  function runTrial(jobs, config, trialSeed = config.seed ?? 0) {
    const offlineSelector = makeBinSelector(config, trialSeed, jobs.length);
    const plan = solveOffline(jobs, config);
    const offline = createMetrics(config);
    plan.modes.forEach((mode, index) => {
      const job = jobs[index];
      accept(offline, job, index, mode, outcomes(job.size, config)[mode], null, offlineSelector);
    });
    const results = { offline };
    for (const policy of policies) {
      const selectBin = makeBinSelector(config, trialSeed, jobs.length);
      const metrics = createMetrics(config);
      const history = { count: 0, sum: 0 };
      for (const [index, job] of jobs.entries()) {
        const remaining = config.budget - metrics.spend;
        const decision = policy.mode ? { mode: policy.mode } : chooseBySatisfaction(remaining, config.budget, history);
        const result = outcomes(job.size, config)[decision.mode];
        if (result.cost > remaining) {
          metrics.stopped = { index, ...job, mode: decision.mode, remaining, decision };
          break;
        }
        accept(metrics, job, index, decision.mode, result, decision, selectBin);
        if (policy.id === "feedback") {
          // The feedback window contains just the most recent completed job, S or H.
          history.count = 1;
          history.sum = result.utility;
        } else if (policy.id === "satisfaction" && decision.mode === "S") {
          history.count++;
          history.sum += result.utility;
        }
      }
      results[policy.id] = metrics;
    }
    return { jobs, results, prefixes: plan.prefixes };
  }

  function rng(seed) {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = Math.imul(state ^ (state >>> 15), 1 | state);
      value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function gaussian(mean, sigma, random) {
    const z = Math.sqrt(-2 * Math.log(Math.max(Number.MIN_VALUE, random()))) * Math.cos(2 * Math.PI * random());
    return mean + sigma * z;
  }

  function boundedGaussian(mean, sigma, random) {
    let value;
    do {
      value = gaussian(mean, sigma, random);
    } while (value < 0 || value > 1);
    return value;
  }

  function sampleJobs(config, seed) {
    const sizes = rng(seed);
    if (config.distribution === "normal") {
      const { normalMean = 0.5, normalSigma = 0.25 } = config;
      if (!Number.isFinite(normalMean) || !Number.isFinite(normalSigma) || normalSigma <= 0) {
        throw new Error("普通高斯分布需要有限的均值和大于 0 的标准差。");
      }
      return Array.from({ length: config.jobs }, () => {
        const rawSize = gaussian(normalMean, normalSigma, sizes);
        if (!Number.isFinite(rawSize)) throw new Error("抽样值超出数值范围，请调小均值或标准差。");
        return { rawSize, size: Math.round(GRID * Math.min(1, Math.max(0, rawSize))) };
      });
    }
    return Array.from({ length: config.jobs }, () => {
      let value;
      if (config.distribution === "uniform") value = sizes();
      else if (config.distribution === "gaussian") value = boundedGaussian(0.5, config.sigma, sizes);
      else {
        const mean = sizes() < config.smallShare ? config.lowMean : config.highMean;
        value = boundedGaussian(mean, config.sigma, sizes);
      }
      return { size: Math.round(GRID * value) };
    });
  }

  return { GRID, UTILITY, units, outcomes, solveOffline, runTrial, rng, sampleJobs, policies, strategies, packingAlgorithms };
});
