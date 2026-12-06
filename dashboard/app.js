"use strict";
/* Token Radar dashboard.
 *
 * Renders the board that main.ts wrote into data.js: a sortable,
 * filterable table of pre-token protocols, a top-10 spotlight, a
 * detail view for every protocol, a live-token view set apart, and a
 * model sandbox that re-ranks the board under different weights.
 * Everything runs from the snapshot's own figures; the page makes no
 * network requests at all.
 */

const DATA = window.RADAR_DATA || null;

const $ = (id) => document.getElementById(id);
const bodyEl = $("rdBody");
const detailEl = $("rdDetail");
const countEl = $("rdCount");
const metaEl = $("rdMeta");

/** Escape text for HTML so a protocol name can never break the page. */
function esc(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Whole dollars with commas. */
function fmtInt(value) {
  return Math.trunc(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Short dollars: $1.24B, $38.5M, $920K. */
function fmtUsd(value) {
  if (value >= 1e9) return "$" + (value / 1e9).toFixed(2) + "B";
  if (value >= 1e6) return "$" + (value / 1e6).toFixed(1) + "M";
  if (value >= 1e3) return "$" + (value / 1e3).toFixed(0) + "K";
  return "$" + fmtInt(value);
}

/** Signed per cent with one decimal, or an em dash when unreported. */
function fmtGrowth(change) {
  if (change === null || change === undefined || !Number.isFinite(change)) return "—";
  const sign = change > 0 ? "+" : "";
  return sign + change.toFixed(1) + "%";
}

/** Days since listing as a short phrase. */
function fmtAge(days) {
  if (days === null || days === undefined) return "unknown age";
  if (days < 30) return days + "d old";
  if (days < 365) return Math.round(days / 30) + "mo old";
  return (days / 365).toFixed(1) + "y old";
}

/** Band label for a score. */
function bandFor(score) {
  if (score >= 80) return "APEX";
  if (score >= 65) return "STRONG";
  if (score >= 50) return "WATCH";
  if (score >= 35) return "EARLY";
  return "SEED";
}

/** The model's four signals, recomputed from a row's raw figures. */
function signalsFor(row, weights) {
  const low = Math.log10(5000000);
  const high = Math.log10(10000000000);
  const size = row.tvl_usd > 0
    ? Math.min(1, Math.max(0, (Math.log10(row.tvl_usd) - low) / (high - low)))
    : 0;
  const growth = row.change_7d === null || row.change_7d === undefined
    ? 0.5
    : Math.min(1, Math.max(0, 0.5 + Math.min(200, Math.max(-50, row.change_7d)) / 400));
  const age = row.age_days === null || row.age_days === undefined
    ? 0.3
    : Math.min(1, Math.max(0, Math.sqrt(Math.min(row.age_days, 1095) / 1095)));
  const chains = new Set((row.chains || []).map((c) => String(c).toLowerCase())).size;
  const breadth = Math.min(1, Math.max(0, Math.sqrt(chains / 8)));
  const total = weights.size + weights.growth + weights.age + weights.breadth;
  const score = total > 0
    ? ((weights.size * size + weights.growth * growth + weights.age * age + weights.breadth * breadth) / total) * 100
    : 0;
  return { size, growth, age, breadth, score: Math.round(score * 10) / 10 };
}

/** Implied value from TVL and score, mirroring the model. */
function impliedFor(row, score) {
  const fraction = score / 100;
  const multiple = 0.05 + fraction * fraction * 0.55;
  return Math.max(1, Math.floor(row.tvl_usd * multiple));
}

const state = {
  rows: DATA ? DATA.rows.slice() : [],
  liveRows: DATA && DATA.liveRows ? DATA.liveRows.slice() : [],
  view: [],
  sortKey: "value",
  sortDir: -1,
  sandbox: null,
  selected: null,
};

function metaText() {
  if (!DATA) return "No board data found.";
  const meta = DATA.meta;
  return (
    meta.rows + " protocols · snapshot " + meta.as_of +
    " · floor " + fmtUsd(meta.floor_usd) +
    " · model " + meta.model + " · " + meta.watchlist + " on the watchlist"
  );
}

function renderMeta() {
  metaEl.textContent = metaText();
  const legend = $("rdLegend");
  const bands = [
    ["APEX", "80+"],
    ["STRONG", "65–79"],
    ["WATCH", "50–64"],
    ["EARLY", "35–49"],
    ["SEED", "0–34"],
  ];
  legend.innerHTML = bands
    .map(([band, range]) => `<span class="rd-band rd-band-${band.toLowerCase()}">${band} ${range}</span>`)
    .join("");
}

function fillFilterOptions() {
  const chains = new Set();
  const categories = new Set();
  for (const row of state.rows) {
    for (const chain of row.chains || []) chains.add(chain);
    if (row.category) categories.add(row.category);
  }
  const chainSel = $("rdChain");
  for (const chain of [...chains].sort()) {
    const option = document.createElement("option");
    option.value = chain;
    option.textContent = chain;
    chainSel.appendChild(option);
  }
  const catSel = $("rdCategory");
  for (const category of [...categories].sort()) {
    const option = document.createElement("option");
    option.value = category;
    option.textContent = category;
    catSel.appendChild(option);
  }
}

function readFilters() {
  return {
    query: $("rdQuery").value.trim().toLowerCase(),
    chain: $("rdChain").value,
    category: $("rdCategory").value,
    watchOnly: $("rdWatchOnly").checked,
    liveOnly: $("rdLiveOnly").checked,
  };
}

function applyFilters(rows, filters) {
  return rows.filter((row) => {
    if (filters.watchOnly && !row.watchlist) return false;
    if (filters.liveOnly && !row.live) return false;
    if (filters.chain && !(row.chains || []).includes(filters.chain)) return false;
    if (filters.category && row.category !== filters.category) return false;
    if (filters.query) {
      const hay = (row.name + " " + row.slug + " " + (row.category || "")).toLowerCase();
      if (!hay.includes(filters.query)) return false;
    }
    return true;
  });
}

function compareRows(a, b, key, dir) {
  let result = 0;
  if (key === "name") {
    result = a.name.localeCompare(b.name);
  } else if (key === "growth") {
    const ga = a.change_7d === null ? -Infinity : a.change_7d;
    const gb = b.change_7d === null ? -Infinity : b.change_7d;
    result = ga - gb;
  } else if (key === "tvl") {
    result = a.tvl_usd - b.tvl_usd;
  } else if (key === "score") {
    result = a.score - b.score;
  } else if (key === "rank") {
    result = a.rank - b.rank;
  } else {
    result = a.implied_value_usd - b.implied_value_usd;
  }
  return result * dir;
}

function currentView() {
  const filters = readFilters();
  const base = filters.liveOnly ? state.liveRows : state.rows;
  let rows = applyFilters(base, filters);
  if (state.sandbox) {
    rows = rows.slice().sort((a, b) => {
      const sa = state.sandbox.scores[a.slug];
      const sb = state.sandbox.scores[b.slug];
      const va = state.sandbox.values[a.slug];
      const vb = state.sandbox.values[b.slug];
      if (vb !== va) return vb - va;
      return sb - sa;
    });
  } else {
    rows = rows.slice().sort((a, b) => compareRows(a, b, state.sortKey, state.sortDir));
  }
  return rows;
}

function flagChips(row) {
  const chips = [];
  if (row.watchlist) chips.push('<span class="rd-chip rd-chip-watch">WATCHLIST</span>');
  if (row.live) chips.push('<span class="rd-chip rd-chip-live">LIVE TOKEN</span>');
  for (const flag of row.flags || []) {
    if (flag === "LIVE_TOKEN") continue;
    chips.push(`<span class="rd-chip">${esc(flag.replace(/_/g, " "))}</span>`);
  }
  return chips.join(" ");
}

function rowHtml(row, displayRank) {
  const band = bandFor(row.score);
  const growth = row.change_7d;
  const growthClass = growth === null ? "" : growth < 0 ? "rd-neg" : "rd-pos";
  return (
    `<tr data-slug="${esc(row.slug)}" tabindex="0">` +
    `<td class="rd-num">${displayRank}</td>` +
    `<td><span class="rd-name">${esc(row.name)}</span> ` +
    `<span class="rd-band rd-band-${band.toLowerCase()}">${band}</span><br>` +
    `<span class="rd-sub2">${esc(row.slug)}${row.category ? " · " + esc(row.category) : ""}</span></td>` +
    `<td class="rd-num">${row.score.toFixed(1)}</td>` +
    `<td class="rd-num">${fmtUsd(row.tvl_usd)}</td>` +
    `<td class="rd-num ${growthClass}">${fmtGrowth(growth)}</td>` +
    `<td class="rd-num rd-strong">${fmtUsd(row.implied_value_usd)}</td>` +
    `<td>${(row.chains || []).map((c) => esc(c)).join(", ")}</td>` +
    `</tr>`
  );
}

function renderBoard() {
  state.view = currentView();
  bodyEl.innerHTML = state.view
    .map((row, index) => rowHtml(row, row.rank > 0 && !state.sandbox ? row.rank : index + 1))
    .join("");
  const filters = readFilters();
  const shown = state.view.length;
  if (filters.liveOnly) {
    countEl.textContent = `Showing ${shown} live-token protocols, set apart — their tokens already trade. Click a row for its farm plan.`;
    return;
  }
  const total = state.rows.length;
  const note = state.sandbox ? " · sandbox order" : "";
  countEl.textContent = `Showing ${shown} of ${total} protocols${note}. Click a row for its farm plan.`;
}

function renderSpotlight() {
  const top = state.rows.slice().sort((a, b) => a.rank - b.rank).slice(0, 10);
  const spot = $("rdSpot");
  spot.innerHTML =
    `<h2>Top 10 spotlight</h2>` +
    `<div class="rd-cards">` +
    top.map((row) => {
      const band = bandFor(row.score);
      return (
        `<article class="rd-card" data-slug="${esc(row.slug)}" tabindex="0">` +
        `<div class="rd-card-rank">#${row.rank}</div>` +
        `<h3>${esc(row.name)}</h3>` +
        `<p class="rd-card-value">${fmtUsd(row.implied_value_usd)} implied</p>` +
        `<p class="rd-card-meta">${fmtUsd(row.tvl_usd)} TVL · ${fmtGrowth(row.change_7d)} 7d · ` +
        `<span class="rd-band rd-band-${band.toLowerCase()}">${band} ${row.score.toFixed(1)}</span></p>` +
        `<p class="rd-card-chains">${(row.chains || []).map((c) => esc(c)).join(" · ")}</p>` +
        `</article>`
      );
    }).join("") +
    `</div>`;
}

function signalBar(label, value) {
  const pct = Math.round(value * 100);
  return (
    `<div class="rd-signal"><span>${label}</span>` +
    `<div class="rd-bar"><div style="width:${pct}%"></div></div>` +
    `<span>${pct}%</span></div>`
  );
}

function renderDetail(slug, instant) {
  const row = state.rows.find((r) => r.slug === slug) || state.liveRows.find((r) => r.slug === slug);
  if (!row) {
    detailEl.hidden = true;
    detailEl.innerHTML = "";
    state.selected = null;
    return;
  }
  state.selected = slug;
  const signals = row.signals || signalsFor(row, DATA.weights);
  const band = bandFor(row.score);
  detailEl.innerHTML =
    `<button class="rd-close" id="rdCloseDetail" type="button">Close ×</button>` +
    `<h2>${esc(row.name)}</h2>` +
    `<p class="rd-detail-sub">${esc(row.slug)}${row.category ? " · " + esc(row.category) : ""} ${flagChips(row)}</p>` +
    `<div class="rd-stats">` +
    `<div><span>Implied value</span><strong>${fmtUsd(row.implied_value_usd)}</strong></div>` +
    `<div><span>Score</span><strong>${row.score.toFixed(1)} · ${band}</strong></div>` +
    `<div><span>TVL</span><strong>${fmtUsd(row.tvl_usd)}</strong></div>` +
    `<div><span>7d growth</span><strong>${fmtGrowth(row.change_7d)}</strong></div>` +
    `<div><span>Age</span><strong>${fmtAge(row.age_days)}</strong></div>` +
    `<div><span>Chains</span><strong>${(row.chains || []).length}</strong></div>` +
    `</div>` +
    `<div class="rd-signals">` +
    signalBar("Size", signals.size) +
    signalBar("Growth", signals.growth) +
    signalBar("Age", signals.age) +
    signalBar("Breadth", signals.breadth) +
    `</div>` +
    `<h3>Farm plan</h3>` +
    `<ol class="rd-steps">` +
    row.farm_steps.map((step) => `<li>${esc(step)}</li>`).join("") +
    `</ol>`;
  detailEl.hidden = false;
  $("rdCloseDetail").addEventListener("click", () => {
    detailEl.hidden = true;
    detailEl.innerHTML = "";
    state.selected = null;
    if (location.hash.startsWith("#/p/")) history.replaceState(null, "", "#");
  });
  detailEl.scrollIntoView({ behavior: instant ? "instant" : "smooth", block: "nearest" });
}

function readSliderWeights() {
  const total = Number($("rdWSize").value) + Number($("rdWGrowth").value) +
    Number($("rdWAge").value) + Number($("rdWBreadth").value);
  if (total <= 0) return null;
  return {
    size: Number($("rdWSize").value) / total,
    growth: Number($("rdWGrowth").value) / total,
    age: Number($("rdWAge").value) / total,
    breadth: Number($("rdWBreadth").value) / total,
  };
}

function applySandbox() {
  const weights = readSliderWeights();
  if (!weights) {
    $("rdSandboxNote").textContent = "Set at least one weight above zero.";
    return;
  }
  const scores = {};
  const values = {};
  for (const row of state.rows) {
    const signals = signalsFor(row, weights);
    scores[row.slug] = signals.score;
    values[row.slug] = impliedFor(row, signals.score);
  }
  state.sandbox = { weights, scores, values };
  const pct = (w) => Math.round(w * 100) + "%";
  $("rdSandboxNote").textContent =
    `Sandbox order — size ${pct(weights.size)}, growth ${pct(weights.growth)}, ` +
    `age ${pct(weights.age)}, breadth ${pct(weights.breadth)}.`;
  renderBoard();
}

function resetSandbox() {
  $("rdWSize").value = 40;
  $("rdWGrowth").value = 25;
  $("rdWAge").value = 20;
  $("rdWBreadth").value = 15;
  syncSliderLabels();
  state.sandbox = null;
  $("rdSandboxNote").textContent = "";
  renderBoard();
}

function syncSliderLabels() {
  $("rdWSizeVal").textContent = $("rdWSize").value;
  $("rdWGrowthVal").textContent = $("rdWGrowth").value;
  $("rdWAgeVal").textContent = $("rdWAge").value;
  $("rdWBreadthVal").textContent = $("rdWBreadth").value;
}

function routeFromHash(instant) {
  const hash = location.hash || "";
  if (hash.startsWith("#/p/")) {
    renderDetail(decodeURIComponent(hash.slice(4)), instant);
    return;
  }
  if (hash === "#/watchlist") {
    $("rdWatchOnly").checked = true;
    renderBoard();
    return;
  }
  if (hash === "#/live") {
    $("rdLiveOnly").checked = true;
    renderBoard();
    return;
  }
  if (hash === "#/top") {
    $("rdSpot").scrollIntoView({ behavior: "smooth" });
  }
}

function wireEvents() {
  const rerender = () => renderBoard();
  $("rdQuery").addEventListener("input", rerender);
  $("rdChain").addEventListener("change", rerender);
  $("rdCategory").addEventListener("change", rerender);
  $("rdWatchOnly").addEventListener("change", rerender);
  $("rdLiveOnly").addEventListener("change", rerender);
  $("rdSort").addEventListener("change", (event) => {
    state.sortKey = event.target.value;
    state.sortDir = state.sortKey === "name" ? 1 : -1;
    state.sandbox = null;
    $("rdSandboxNote").textContent = "";
    renderBoard();
  });
  document.querySelectorAll("th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.getAttribute("data-sort");
      if (state.sortKey === key) {
        state.sortDir = -state.sortDir;
      } else {
        state.sortKey = key;
        state.sortDir = key === "name" ? 1 : -1;
      }
      state.sandbox = null;
      $("rdSandboxNote").textContent = "";
      renderBoard();
    });
  });
  bodyEl.addEventListener("click", (event) => {
    const row = event.target.closest("tr[data-slug]");
    if (row) {
      location.hash = "#/p/" + encodeURIComponent(row.getAttribute("data-slug"));
    }
  });
  bodyEl.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const row = event.target.closest("tr[data-slug]");
    if (row) location.hash = "#/p/" + encodeURIComponent(row.getAttribute("data-slug"));
  });
  $("rdSpot").addEventListener("click", (event) => {
    const card = event.target.closest("[data-slug]");
    if (card) location.hash = "#/p/" + encodeURIComponent(card.getAttribute("data-slug"));
  });
  $("rdSpot").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const card = event.target.closest("[data-slug]");
    if (card) location.hash = "#/p/" + encodeURIComponent(card.getAttribute("data-slug"));
  });
  for (const id of ["rdWSize", "rdWGrowth", "rdWAge", "rdWBreadth"]) {
    $(id).addEventListener("input", syncSliderLabels);
  }
  $("rdApplyWeights").addEventListener("click", applySandbox);
  $("rdResetWeights").addEventListener("click", resetSandbox);
  $("rdCopy").addEventListener("click", async () => {
    const lines = ["rank\tname\tscore\ttvl_usd\tgrowth_7d\timplied_value_usd\tchains"];
    for (const row of state.view) {
      lines.push(
        [
          row.rank,
          row.name,
          row.score,
          row.tvl_usd,
          row.change_7d === null || row.change_7d === undefined ? "" : row.change_7d,
          row.implied_value_usd,
          (row.chains || []).join(","),
        ].join("\t"),
      );
    }
    const text = lines.join("\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      const area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    $("rdCopy").textContent = "Copied " + state.view.length + " rows";
    setTimeout(() => {
      $("rdCopy").textContent = "Copy visible rows";
    }, 2500);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && document.activeElement !== $("rdQuery")) {
      event.preventDefault();
      $("rdQuery").focus();
    }
    if (event.key === "Escape" && !detailEl.hidden) {
      detailEl.hidden = true;
      detailEl.innerHTML = "";
      state.selected = null;
      if (location.hash.startsWith("#/p/")) history.replaceState(null, "", "#");
    }
  });
  window.addEventListener("hashchange", () => routeFromHash(false));
}

function init() {
  if (!DATA) {
    metaEl.textContent = "No board data found — data.js did not load.";
    return;
  }
  renderMeta();
  fillFilterOptions();
  renderSpotlight();
  renderBoard();
  syncSliderLabels();
  wireEvents();
  routeFromHash(true);
}

init();
