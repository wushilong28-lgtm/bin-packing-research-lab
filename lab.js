(() => {
  "use strict";

  const { GRID, UTILITY, units, rng, sampleJobs, runTrial, policies, strategies, packingAlgorithms } = window.BudgetLab;
  const get = (id) => document.getElementById(id);
  const form = get("lab-form");
  const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
  const precise = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
  const cost = (value) => number.format(value / GRID);
  const utility = (value) => precise.format(value / UTILITY);
  const empty = "—";
  const maxWork = 120_000_000;
  const metricKeys = ["spend", "utility", "k", "high", "binCount"];
  let displayed = null;

  function setShown(id, shown) {
    const group = get(id);
    group.hidden = !shown;
    for (const field of group.querySelectorAll("input")) field.disabled = !shown;
  }

  function updateFields() {
    const distribution = get("distribution").value;
    setShown("normal-fields", distribution === "normal");
    setShown("spread-fields", distribution === "gaussian" || distribution === "bimodal");
    setShown("mixture-fields", distribution === "bimodal");
  }

  function readConfig() {
    const distribution = get("distribution").value;
    const config = {
      distribution,
      jobs: get("jobs").valueAsNumber,
      budget: units(get("budget").value),
      s: units(get("simple").value), h: units(get("hard").value), beta: units(get("beta").value),
      sigma: get("sigma").valueAsNumber,
      normalMean: get("normal-mean").valueAsNumber, normalSigma: get("normal-sigma").valueAsNumber,
      lowMean: get("low-mean").valueAsNumber, highMean: get("high-mean").valueAsNumber,
      smallShare: get("small-share").valueAsNumber,
      trials: get("trials").valueAsNumber, seed: get("seed").valueAsNumber,
      focus: get("policy").value,
      packingAlgorithm: get("packing-algorithm").value,
      reservationLimit: get("reservation-limit").valueAsNumber,
    };
    if (config.s >= config.h) throw new Error("阈值必须满足 0 < s < h ≤ 1。");
    if (distribution === "bimodal" && config.lowMean >= config.highMean) {
      throw new Error("小作业中心须小于大作业中心。");
    }
    if (config.trials * config.jobs * Math.min(config.budget + 1, GRID * config.jobs + 1) > maxWork) {
      throw new Error("这组参数的背包计算量过大。请减少轮数、任务数或总额度。");
    }
    return config;
  }

  function runMultipleTrials() {
    get("trials").value = "24";
    form.requestSubmit();
  }

  function showError(message) {
    get("form-error").hidden = !message;
    get("form-error").textContent = message;
  }

  function rowCells(cells) {
    return cells.map((cell) => `<td>${cell}</td>`).join("");
  }

  function modeTag(mode) {
    return `<b class="mode mode-${mode.toLowerCase()}">${mode}</b>`;
  }

  function renderTrace() {
    if (!displayed) return;
    const { first } = displayed;
    const id = get("trace-policy").value;
    const usesSatisfaction = id === "satisfaction" || id === "feedback";
    const record = first.results[id];
    const stop = record.stopped;
    const last = first.jobs.length;
    get("stop-note").dataset.stopped = String(Boolean(stop));
    get("stop-note").textContent = stop
      ? `第 ${stop.index + 1} 项拟选 ${stop.mode}，剩余额度 ${cost(stop.remaining)} 不足，未执行。`
      : record.k === last ? `已完成全部 ${last} 项。`
      : `离线最优在第 ${record.k} 项后结束。`;

    const showRaw = displayed.config.distribution === "normal";
    get("raw-heading").hidden = !showRaw;
    const rows = first.jobs.slice(0, 100).map((job, index) => {
      const accepted = record.rows[index];
      const rejected = stop?.index === index;
      const cells = accepted
        ? [cost(job.size), modeTag(accepted.mode), cost(accepted.cost), utility(accepted.utility), cost(accepted.remaining), accepted.bin]
        : [cost(job.size), rejected ? `${modeTag(stop.mode)} 未执行` : "未处理", empty, empty, rejected ? cost(stop.remaining) : empty, empty];
      if (showRaw) cells.unshift(precise.format(job.rawSize));
      return `<tr${accepted ? "" : ' class="pending-row"'}><th scope="row">#${index + 1}</th>${rowCells(cells)}</tr>`;
    });
    get("job-table").innerHTML = rows.join("");

    get("decision-details").hidden = !usesSatisfaction;
    if (usesSatisfaction) {
      const scoreColumns = id === "feedback" ? ["上一项满意度"] : ["此前完成 S 数", "历史 S 平均满意度"];
      const columns = ["任务", ...scoreColumns, "选择前余额", "阈值（余额占比）", "选择依据", "拟选模式"];
      get("decision-columns").innerHTML = columns.map((label) => `<th scope="col">${label}</th>`).join("");
      const decisions = [...record.rows.slice(0, 100)];
      if (stop && stop.index < 100) decisions.push(stop);
      get("decision-table").innerHTML = decisions.map(({ index, decision }) => {
        const values = [decision.mean === null ? empty : precise.format(decision.mean), cost(decision.remaining),
          decision.threshold === null ? empty : precise.format(decision.threshold), decision.reason];
        if (id === "satisfaction") values.unshift(decision.count);
        return `<tr><th scope="row">#${index + 1}</th>${rowCells([...values, modeTag(decision.mode)])}</tr>`;
      }).join("");
    }
  }

  function render() {
    const { first, means, config } = displayed;
    const selected = means[config.focus];
    const packing = packingAlgorithms.find(({ id }) => id === config.packingAlgorithm);
    const packingLabel = packing.id === "two-layer-ff" ? `${packing.label}（K = ${config.reservationLimit}）` : packing.label;
    get("run-context").textContent = `${config.jobs} 项任务 × ${config.trials} 轮 · 额度 ${cost(config.budget)} · ${packingLabel} 装箱`;
    get("metric-opt").textContent = utility(means.offline.utility);
    get("metric-online").textContent = utility(selected.utility);
    get("metric-policy").textContent = policies.find(({ id }) => id === config.focus).label;
    get("metric-ratio").textContent = means.offline.utility > 0
      ? `${number.format(100 * selected.utility / means.offline.utility)}%` : empty;
    get("metric-bins").textContent = number.format(selected.binCount);
    get("comparison").innerHTML = strategies.map(({ id, label }) => {
      const result = means[id];
      return `<tr data-selected="${id === config.focus}"><th scope="row">${label}</th>${rowCells([
        utility(result.utility), number.format(result.k), number.format(result.high), cost(result.spend), number.format(result.binCount),
      ])}</tr>`;
    }).join("");
    const winning = first.results.offline;
    const actions = winning.k > 0 && winning.k <= 12 ? `，依次选 ${winning.rows.map(({ mode }) => mode).join("、")}` : "";
    get("opt-plan").textContent = `首轮最优处理前 ${winning.k} 项${actions}。累计满意度 ${utility(winning.utility)}，消耗 ${cost(winning.spend)}。`;
    get("prefix-table").innerHTML = first.prefixes.map((item) =>
      `<tr data-selected="${item.k === winning.k}"><th scope="row">${item.k}</th>${rowCells([
        cost(item.baseCost), utility(item.baseUtility), cost(item.remainder), utility(item.gain), utility(item.utility),
      ])}</tr>`,
    ).join("");
    renderTrace();
    drawCurve();
  }

  function drawCurve() {
    if (!displayed) return;
    const { first } = displayed;
    const canvas = get("curve");
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const pixelRatio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    const ctx = canvas.getContext("2d");
    ctx.scale(pixelRatio, pixelRatio);
    const max = Math.max(1, Math.ceil(first.results.offline.utility / UTILITY));
    const n = first.jobs.length;
    const left = 39;
    const right = width - 16;
    const top = 13;
    const bottom = height - 29;
    const x = (i) => left + (right - left) * i / n;
    const y = (value) => bottom - (bottom - top) * value / max;
    ctx.font = '12px "Microsoft YaHei", system-ui, sans-serif';
    ctx.fillStyle = "#4b6269";
    ctx.strokeStyle = "#dce7e9";
    ctx.textAlign = "right";
    for (let i = 0; i <= 4; i++) {
      const tick = max * i / 4;
      const position = y(tick);
      ctx.beginPath();
      ctx.moveTo(left, position);
      ctx.lineTo(right, position);
      ctx.stroke();
      ctx.fillText(number.format(tick), left - 6, position + 4);
    }
    ctx.textAlign = "center";
    const xSteps = Math.min(n, width < 440 ? 4 : 8);
    for (let i = 0; i <= xSteps; i++) {
      const tick = Math.round(n * i / xSteps);
      ctx.fillText(String(tick), x(tick), bottom + 16);
    }
    for (const { id, color } of [...strategies].reverse()) {
      const result = first.results[id];
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = id === "offline" || id === displayed.config.focus ? 2.7 : 1.8;
      ctx.setLineDash(id === "simple" ? [2, 4] : []);
      ctx.moveTo(x(0), bottom);
      for (const item of result.rows) ctx.lineTo(x(item.index + 1), y(item.total / UTILITY));
      if (result.k < n) ctx.lineTo(x(n), y(result.utility / UTILITY));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    canvas.setAttribute("aria-label", `首轮累计满意度曲线，按任务序号绘制。${strategies.map(({ id, label }) =>
      `${label}${utility(first.results[id].utility)}`).join("，")}。`);
  }

  function addTrial(totals, results) {
    for (const { id } of strategies) {
      const result = results[id];
      for (const key of metricKeys) totals[id][key] += key === "binCount" ? result.bins.length : result[key];
    }
  }

  async function run(event) {
    event.preventDefault();
    showError("");
    let config;
    try {
      config = readConfig();
    } catch (error) {
      showError(error.message);
      return;
    }
    const fields = [...form.querySelectorAll("fieldset")];
    const buttons = [get("run"), get("random")];
    for (const element of [...fields, ...buttons]) element.disabled = true;
    get("results").setAttribute("aria-busy", "true");
    get("run").textContent = "计算中…";
    const status = get("status");
    status.textContent = "正在计算…";
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const nextSeed = rng(config.seed);
      const totals = Object.fromEntries(strategies.map(({ id }) =>
        [id, Object.fromEntries(metricKeys.map((key) => [key, 0]))]));
      let first;
      let lastYield = performance.now();
      for (let trial = 0; trial < config.trials; trial++) {
        const trialSeed = Math.floor(nextSeed() * 4294967296);
        const jobs = sampleJobs(config, trialSeed);
        const result = runTrial(jobs, config, trialSeed);
        addTrial(totals, result.results);
        if (trial === 0) first = result;
        if (performance.now() - lastYield >= 35 && trial + 1 < config.trials) {
          status.textContent = `已完成 ${trial + 1} / ${config.trials} 轮`;
          await new Promise((resolve) => setTimeout(resolve, 0));
          lastYield = performance.now();
        }
      }
      const means = Object.fromEntries(strategies.map(({ id }) =>
        [id, Object.fromEntries(metricKeys.map((key) => [key, totals[id][key] / config.trials]))]));
      displayed = { config, first, means };
      render();
      status.textContent = `已完成 ${config.trials} 轮。随机种子 ${config.seed}。`;
    } catch (error) {
      showError(error.message);
      status.textContent = "实验未完成。";
    } finally {
      for (const element of [...fields, ...buttons]) element.disabled = false;
      get("run").textContent = "运行实验";
      get("results").removeAttribute("aria-busy");
    }
  }

  const options = (items) => items.map(({ id, label }) => `<option value="${id}">${label}</option>`).join("");
  const policySelect = get("policy");
  policySelect.innerHTML = options(policies);
  function showPolicyRule() {
    const policy = policies.find(({ id }) => id === policySelect.value);
    get("policy-name").textContent = policy.label;
    get("policy-rule").textContent = policy.rule;
    get("policy-threshold").hidden = Boolean(policy.mode);
  }
  showPolicyRule();
  policySelect.addEventListener("change", showPolicyRule);
  const packingSelect = get("packing-algorithm");
  packingSelect.innerHTML = options(packingAlgorithms);
  function showPackingRule() {
    get("packing-rule").textContent = packingAlgorithms.find(({ id }) => id === packingSelect.value).rule;
    setShown("reservation-fields", packingSelect.value === "two-layer-ff");
  }
  showPackingRule();
  packingSelect.addEventListener("change", showPackingRule);
  get("trace-policy").innerHTML = options(strategies);
  get("trace-policy").value = "satisfaction";
  get("legend").innerHTML = strategies.map(({ short, color }) => `<span><i style="background:${color}"></i>${short}</span>`).join("");
  get("trace-policy").addEventListener("change", renderTrace);
  get("random").addEventListener("click", runMultipleTrials);
  form.addEventListener("input", () => {
    if (displayed) get("status").textContent = "设置已更改，请重新运行以更新结果。";
  });
  get("distribution").addEventListener("change", updateFields);
  form.addEventListener("submit", run);
  if (window.ResizeObserver) new ResizeObserver(drawCurve).observe(get("curve"));
  else window.addEventListener("resize", drawCurve);
  updateFields();
  form.requestSubmit();
})();
