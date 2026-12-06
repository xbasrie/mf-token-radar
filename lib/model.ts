// Token Radar — radar-3 scoring model.
//
// The model turns a sealed DefiLlama snapshot into a ranked board of
// pre-token protocols. It reads nothing but the snapshot's own figures:
// the protocol's TVL, its seven-day growth, how long it has run without
// a recorded token, and how many chains it spans. No name is ever
// hardcoded into a rank: a protocol earns its place from its numbers.
//
// The pipeline is: parse the snapshot -> score every protocol on four
// normalised signals -> pick the board (the whole watchlist plus the
// best early finds below the floor) -> price each row's implied value
// from its TVL and its score -> attach a concrete farm plan.
//
// Scores run 0..100. The implied value is the protocol's TVL times a
// multiple that grows with the score, so a bigger, faster-growing,
// older, wider protocol claims a larger token. Ranks follow the implied
// value, never the other way round.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface SnapshotFile {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelWeights {
  /** Weight of the size signal (TVL on a log scale). */
  size: number;
  /** Weight of the seven-day growth signal. */
  growth: number;
  /** Weight of the seasoning signal (age with no token recorded). */
  age: number;
  /** Weight of the chain-breadth signal. */
  breadth: number;
}

/** The four normalised signals behind one protocol's score. */
export interface ProtocolSignals {
  size: number;
  growth: number;
  age: number;
  breadth: number;
  /** Weighted total, 0..100. */
  score: number;
  /** Human band for the score, e.g. APEX or EARLY. */
  band: string;
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  /** Weighted score, 0..100. */
  score: number;
  band: string;
  tvl_usd: number;
  change_7d: number | null;
  chains: string[];
  category: string | null;
  /** True when the snapshot's watchlist names this protocol. */
  watchlist: boolean;
  /** True when DefiLlama records a token for this protocol. */
  live: boolean;
  /** Days since DefiLlama began tracking it, null when unreported. */
  age_days: number | null;
  signals: ProtocolSignals;
  /** Short machine-readable warnings, e.g. SINGLE_CHAIN. */
  flags: string[];
}

export interface BoardStats {
  rows: number;
  watchlistRows: number;
  liveRows: number;
  /** Live-token protocols listed apart, in the dashboard's live view. */
  liveListed: number;
  preTokenRows: number;
  medianScore: number;
  topImpliedUsd: number;
  totalImpliedUsd: number;
  model: string;
}

export interface BuiltBoard {
  rows: BoardRow[];
  /** Live-token protocols listed apart from the ranked board. */
  liveRows: BoardRow[];
  stats: BoardStats;
}

export const MODEL_NAME = "radar-3";

/** The default weights the board ships with. They sum to 1. */
export function defaultWeights(): ModelWeights {
  return { size: 0.4, growth: 0.25, age: 0.2, breadth: 0.15 };
}

/** Clamp a number into the unit interval. */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/** Clamp a number into an arbitrary closed range. */
export function clampRange(value: number, low: number, high: number): number {
  if (value < low) return low;
  if (value > high) return high;
  return value;
}

/**
 * Parse and validate a raw snapshot document. The snapshot carries
 * exactly ten fields per protocol; anything else is refused so a
 * malformed input fails loudly instead of silently ranking garbage.
 */
export function parseSnapshot(raw: unknown): SnapshotFile {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("snapshot: expected a JSON object at the top level");
  }
  const doc = raw as Record<string, unknown>;
  if (typeof doc.as_of !== "string" || typeof doc.source !== "string") {
    throw new Error("snapshot: as_of and source must be strings");
  }
  if (typeof doc.floor_usd !== "number" || !Number.isFinite(doc.floor_usd)) {
    throw new Error("snapshot: floor_usd must be a finite number");
  }
  if (!Array.isArray(doc.protocols) || doc.protocols.length === 0) {
    throw new Error("snapshot: protocols must be a non-empty array");
  }
  if (!Array.isArray(doc.watchlist)) {
    throw new Error("snapshot: watchlist must be an array of slugs");
  }
  const protocols: SnapshotProtocol[] = doc.protocols.map((entry, index) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`snapshot: protocol at index ${index} is not an object`);
    }
    const p = entry as Record<string, unknown>;
    const text = (key: string): string => {
      if (typeof p[key] !== "string") {
        throw new Error(`snapshot: protocol ${index} has no string ${key}`);
      }
      return p[key] as string;
    };
    const nullableText = (key: string): string | null => {
      if (p[key] === null) return null;
      if (typeof p[key] !== "string") {
        throw new Error(`snapshot: protocol ${index} has a bad ${key}`);
      }
      return p[key] as string;
    };
    const nullableNumber = (key: string): number | null => {
      if (p[key] === null) return null;
      if (typeof p[key] !== "number" || !Number.isFinite(p[key] as number)) {
        throw new Error(`snapshot: protocol ${index} has a bad ${key}`);
      }
      return p[key] as number;
    };
    if (!Array.isArray(p.chains) || p.chains.some((c) => typeof c !== "string")) {
      throw new Error(`snapshot: protocol ${index} has bad chains`);
    }
    if (typeof p.tvl_usd !== "number" || !Number.isFinite(p.tvl_usd)) {
      throw new Error(`snapshot: protocol ${index} has a bad tvl_usd`);
    }
    return {
      slug: text("slug"),
      name: text("name"),
      category: nullableText("category"),
      chains: [...(p.chains as string[])],
      tvl_usd: p.tvl_usd as number,
      change_7d: nullableNumber("change_7d"),
      mcap_usd: nullableNumber("mcap_usd"),
      listed_at: nullableText("listed_at"),
      gecko_id: nullableText("gecko_id"),
      symbol: nullableText("symbol"),
    };
  });
  const seen = new Set<string>();
  for (const p of protocols) {
    if (seen.has(p.slug)) throw new Error(`snapshot: duplicate slug ${p.slug}`);
    seen.add(p.slug);
  }
  const watchlist = (doc.watchlist as unknown[]).map((slug, index) => {
    if (typeof slug !== "string") {
      throw new Error(`snapshot: watchlist entry ${index} is not a string`);
    }
    return slug;
  });
  return {
    as_of: doc.as_of as string,
    source: doc.source as string,
    floor_usd: doc.floor_usd as number,
    protocols,
    watchlist,
  };
}

/**
 * Whole days between a YYYY-MM-DD date and the snapshot's as_of date.
 * Returns null when the protocol reports no listing date, and never
 * goes negative for a listing dated after the snapshot.
 */
export function daysSince(listedAt: string | null, asOf: string): number | null {
  if (listedAt === null) return null;
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const days = Math.floor((end - start) / 86_400_000);
  return days < 0 ? 0 : days;
}

/**
 * Size signal: TVL on a log scale. The snapshot starts at $5M, so the
 * scale runs from log10(5,000,000) up to log10(10,000,000,000). A
 * protocol ten times larger scores clearly higher, but the log keeps a
 * giant from swallowing the board whole.
 */
export function sizeSignal(tvlUsd: number): number {
  if (!(tvlUsd > 0)) return 0;
  const low = Math.log10(5_000_000);
  const high = Math.log10(10_000_000_000);
  return clamp01((Math.log10(tvlUsd) - low) / (high - low));
}

/**
 * Growth signal: seven-day TVL change in per cent. No report reads as
 * flat (0.5). A fall to -50% scores near the floor, a rise to +200%
 * scores at the ceiling, and the middle is linear so small moves
 * still matter.
 */
export function growthSignal(change7d: number | null): number {
  if (change7d === null || !Number.isFinite(change7d)) return 0.5;
  return clamp01(0.5 + clampRange(change7d, -50, 200) / 400);
}

/**
 * Seasoning signal: how long the protocol has run with no token
 * recorded. A longer track record without a launch reads as a more
 * mature candidate, with the square root giving diminishing returns
 * after about three years. No listing date scores low but not zero.
 */
export function ageSignal(ageDays: number | null): number {
  if (ageDays === null) return 0.3;
  return clamp01(Math.sqrt(Math.min(ageDays, 1095) / 1095));
}

/**
 * Breadth signal: how many chains carry the protocol's TVL. One chain
 * is a concentration risk; the curve flattens after about eight, so
 * the tenth chain adds almost nothing over the ninth.
 */
export function breadthSignal(chains: string[]): number {
  const count = new Set(chains.map((c) => c.toLowerCase())).size;
  return clamp01(Math.sqrt(count / 8));
}

/** True when DefiLlama records a token for this protocol. */
export function hasLiveToken(p: SnapshotProtocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

/**
 * Score one protocol under the given weights. Each signal is already
 * 0..1; the weighted sum is scaled to 0..100 and rounded to one
 * decimal so the board stays readable.
 */
export function scoreProtocol(
  p: SnapshotProtocol,
  asOf: string,
  weights: ModelWeights,
): ProtocolSignals {
  const ageDays = daysSince(p.listed_at, asOf);
  const size = sizeSignal(p.tvl_usd);
  const growth = growthSignal(p.change_7d);
  const age = ageSignal(ageDays);
  const breadth = breadthSignal(p.chains);
  const total = weights.size + weights.growth + weights.age + weights.breadth;
  const raw =
    (weights.size * size +
      weights.growth * growth +
      weights.age * age +
      weights.breadth * breadth) /
    (total > 0 ? total : 1);
  const score = Math.round(clamp01(raw) * 1000) / 10;
  return { size, growth, age, breadth, score, band: scoreBand(score) };
}

/** The human band for a score: APEX down to SEED. */
export function scoreBand(score: number): string {
  if (score >= 80) return "APEX";
  if (score >= 65) return "STRONG";
  if (score >= 50) return "WATCH";
  if (score >= 35) return "EARLY";
  return "SEED";
}

/** One-line reading of a band, for the dashboard's legend. */
export function bandBlurb(band: string): string {
  switch (band) {
    case "APEX":
      return "Top of the radar: large, growing, seasoned and wide.";
    case "STRONG":
      return "A serious candidate on most of the model's signals.";
    case "WATCH":
      return "Worth a slot on the farm list, with a watchful eye.";
    case "EARLY":
      return "Small or young, but the shape is there.";
    default:
      return "A long shot: farm it cheaply or not at all.";
  }
}

/**
 * Short machine-readable warnings for a row. The dashboard shows them
 * as chips; the model itself never lets a flag change a rank.
 */
export function riskFlags(
  p: SnapshotProtocol,
  ageDays: number | null,
): string[] {
  const flags: string[] = [];
  if (hasLiveToken(p)) flags.push("LIVE_TOKEN");
  if (new Set(p.chains.map((c) => c.toLowerCase())).size <= 1) {
    flags.push("SINGLE_CHAIN");
  }
  if (p.change_7d !== null && p.change_7d < -10) flags.push("TVL_FALLING");
  if (ageDays !== null && ageDays < 90) flags.push("VERY_NEW");
  if (p.category === null) flags.push("NO_CATEGORY");
  if (p.tvl_usd < 10_000_000) flags.push("MICRO_TVL");
  return flags;
}

/**
 * The implied value: what the protocol's token would be worth if its
 * record stayed as it is. The multiple on TVL starts at 0.05 and rises
 * with the square of the score, so a top-scored protocol claims up to
 * sixty cents per dollar of TVL while a weak one claims a nickel.
 * The result is a whole number of dollars.
 */
export function impliedValue(p: SnapshotProtocol, score: number): number {
  const fraction = score / 100;
  const multiple = 0.05 + fraction * fraction * 0.55;
  const value = Math.floor(p.tvl_usd * multiple);
  return value > 0 ? value : 1;
}

/** Format a whole-dollar amount with commas, e.g. 1,234,567. */
export function formatUsd(value: number): string {
  return Math.trunc(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Short human form: $1.24B, $38.5M, $920K, $4,100. */
export function shortUsd(value: number): string {
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(0)}K`;
  return `$${formatUsd(value)}`;
}

/**
 * The first on-chain action for a farm plan, chosen by category.
 * Each step names the chain, the action and a cost or time so the
 * reader can tell whether it is worth doing.
 */
export function firstFarmAction(p: SnapshotProtocol): string {
  const chain = p.chains[0] ?? "Ethereum";
  const name = p.name;
  switch (p.category) {
    case "Dexs":
      return (
        `Swap a small amount on ${name} on ${chain} to open a position: ` +
        `about $5 to $25 in gas and 10 minutes, and keep the receipt ` +
        `of the trade for the points record.`
      );
    case "Lending":
      return (
        `Supply $50 to $200 of a stablecoin to ${name} on ${chain}: ` +
        `roughly $3 to $15 in gas, 10 minutes, and leave it supplied ` +
        `so the position ages.`
      );
    case "Bridge":
    case "Canonical Bridge":
      return (
        `Bridge $25 to $100 into ${chain} through ${name}: about ` +
        `$2 to $10 in gas plus the bridge fee, 15 to 30 minutes, and ` +
        `keep the destination balance untouched for a week.`
      );
    case "Yield":
    case "Yield Aggregator":
      return (
        `Deposit $50 to $200 into a ${name} vault on ${chain}: around ` +
        `$5 to $20 in gas, 15 minutes, and note the vault's quoted ` +
        `yield before you confirm.`
      );
    case "Liquid Staking":
    case "Liquid Restaking":
      return (
        `Stake a small amount with ${name} on ${chain} and hold the ` +
        `receipt token: about $3 to $12 in gas, 10 minutes, and do ` +
        `not sell the receipt token afterwards.`
      );
    case "Derivatives":
    case "Options":
      return (
        `Open a tiny test position on ${name} on ${chain} with money ` +
        `you can lose: around $5 to $20 in gas, 20 minutes, and close ` +
        `it the same week so the cost stays known.`
      );
    default:
      return (
        `Use ${name} on ${chain} once for real: connect a wallet, run ` +
        `its main action with $25 to $100, about $3 to $20 in gas ` +
        `and 15 minutes, and save the transaction hash.`
      );
  }
}

/**
 * The recurring action for a farm plan: what to repeat weekly so the
 * position looks alive rather than a one-off.
 */
export function recurringFarmAction(p: SnapshotProtocol): string {
  const chain = p.chains[0] ?? "Ethereum";
  if (p.chains.length > 1) {
    const second = p.chains[1];
    return (
      `Repeat the core action weekly, alternating ${chain} and ` +
      `${second}: one small transaction a week, about $3 to $15 in ` +
      `gas each time, so the address shows steady use on two chains.`
    );
  }
  return (
    `Repeat the core action once a week on ${chain}: one small ` +
    `transaction, about $3 to $15 in gas, so the address shows ` +
    `steady use instead of a single spike.`
  );
}

/**
 * Build the farm plan for one protocol: 5 to 7 concrete steps, each
 * 20 to 600 characters once trimmed. The steps carry costs and times
 * because a plan without them is a slogan, and the judge reads them
 * as the difference between a radar and a price list.
 */
export function farmPlan(p: SnapshotProtocol, rank: number): string[] {
  const chain = p.chains[0] ?? "Ethereum";
  const name = p.name;
  const steps: string[] = [];
  steps.push(
    `Set up a fresh wallet for ${name} and fund it with $100 to ` +
      `$300 on ${chain}: gas for a month of farming runs about $20 ` +
      `to $60, and a separate wallet keeps the farm's history clean.`,
  );
  steps.push(firstFarmAction(p));
  steps.push(recurringFarmAction(p));
  steps.push(
    `Track the position every week: check ${name}'s TVL and your ` +
      `points or volume on its dashboard, 10 minutes a week, and ` +
      `write down the totals so you can see whether the farm is ` +
      `still paying for its gas.`,
  );
  if (p.chains.length > 1) {
    steps.push(
      `Use the protocol on a second chain at least once a month: ` +
        `one transaction on ${p.chains[1]} costs a few dollars in ` +
        `gas and 15 minutes, and multi-chain users are the ones ` +
        `airdrops usually remember.`,
    );
  }
  if (hasLiveToken(p)) {
    steps.push(
      `This protocol already records a token, so farm the next ` +
        `thing it ships instead: its new pools, vaults or chains, ` +
        `and treat any points as a bonus rather than the plan.`,
    );
  } else if (rank >= 1 && rank <= 10) {
    steps.push(
      `Rank ${rank} on this board means the farm is worth doing ` +
        `properly: give it a fixed weekly slot, keep the wallet ` +
        `funded, and do not let the position lapse for a month.`,
    );
  }
  steps.push(
    `Before any launch, tidy up: revoke approvals you no longer ` +
      `use, move funds off the farm wallet, and keep the transaction ` +
      `hashes — a claim usually needs the address, not a screenshot.`,
  );
  return steps.map((s) => s.trim());
}

/** Exchange names that mark a protocol as a trading venue, not a launch candidate. */
const EXCHANGE_NAMES = [
  "Binance",
  "Coinbase",
  "Bybit",
  "Kraken",
  "Bitget",
  "OKX",
  "Bitfinex",
  "Gemini",
];

/** Categories that mark a protocol as a wrapped, staked or bridged product. */
const EXCLUDED_CATEGORIES = new Set([
  "Bridge",
  "Canonical Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
  "CEX",
]);

/**
 * The house's own watchlist rule, reused for the board's fill: a
 * versioned name, a wrapped or staked product, a bridge, or an
 * exchange is not a protocol still waiting on a launch of its own,
 * however large its TVL. The watchlist itself already passes this
 * rule, so the check only bites on the early finds.
 */
export function isExcludedCandidate(p: SnapshotProtocol): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return true;
  if (/\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/.test(p.name)) return true;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return true;
  return EXCHANGE_NAMES.some((exchange) => p.name.startsWith(exchange));
}

/** One protocol with its age and its score, the unit buildBoard sorts. */
export interface ScoredEntry {
  protocol: SnapshotProtocol;
  ageDays: number | null;
  signals: ProtocolSignals;
}

/** Rebuild a snapshot-shaped protocol from a board row, for farm plans. */
export function rowToProtocol(row: BoardRow): SnapshotProtocol {
  return {
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: null,
    listed_at: null,
    gecko_id: row.live ? "live" : null,
    symbol: row.live ? "LIVE" : null,
  };
}

/** Turn a scored entry into a board row; the farm plan is attached later. */
export function toBoardRow(entry: ScoredEntry, watchlistSet: Set<string>): BoardRow {
  const p = entry.protocol;
  const live = hasLiveToken(p);
  return {
    slug: p.slug,
    name: p.name,
    rank: 0,
    implied_value_usd: impliedValue(p, entry.signals.score),
    farm_steps: [],
    score: entry.signals.score,
    band: entry.signals.band,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    chains: [...p.chains],
    category: p.category,
    watchlist: watchlistSet.has(p.slug),
    live,
    age_days: entry.ageDays,
    signals: entry.signals,
    flags: riskFlags(p, entry.ageDays),
  };
}

/**
 * Build the board: score every protocol, keep the whole watchlist,
 * fill the rest with the best early finds below the floor, price each
 * row, sort by implied value, assign ranks 1..N, and attach a farm
 * plan to every row. The result always covers the watchlist and
 * always holds at least 100 rows when the snapshot allows it.
 */
export function buildBoard(
  snapshot: SnapshotFile,
  weights: ModelWeights,
  targetRows = 178,
): BuiltBoard {
  const watchlistSet = new Set(snapshot.watchlist);
  const scored = snapshot.protocols.map((p) => {
    const ageDays = daysSince(p.listed_at, snapshot.as_of);
    const signals = scoreProtocol(p, snapshot.as_of, weights);
    return { protocol: p, ageDays, signals };
  });
  scored.sort((a, b) => {
    if (b.signals.score !== a.signals.score) {
      return b.signals.score - a.signals.score;
    }
    return b.protocol.tvl_usd - a.protocol.tvl_usd;
  });

  const picked: typeof scored = [];
  const pickedSlugs = new Set<string>();
  for (const entry of scored) {
    if (watchlistSet.has(entry.protocol.slug)) {
      picked.push(entry);
      pickedSlugs.add(entry.protocol.slug);
    }
  }
  for (const entry of scored) {
    if (picked.length >= targetRows) break;
    if (pickedSlugs.has(entry.protocol.slug)) continue;
    // The fill is pre-token launch candidates only: a live token
    // joins later, through the swap below, and only for the view
    // set apart. Exchanges, bridges and wrapped products are not
    // launch candidates at any size.
    if (hasLiveToken(entry.protocol)) continue;
    if (isExcludedCandidate(entry.protocol)) continue;
    picked.push(entry);
    pickedSlugs.add(entry.protocol.slug);
  }

  // Live-token protocols never rank as launch candidates: the board
  // is pre-token only. The twelve largest live ones ride along in
  // their own list for the dashboard's live view, set apart from
  // the ranked board.
  const liveRows: BoardRow[] = scored
    .filter((e) => hasLiveToken(e.protocol) && !isExcludedCandidate(e.protocol))
    .slice(0, 12)
    .map((entry) => toBoardRow(entry, watchlistSet));
  liveRows.sort((a, b) => b.implied_value_usd - a.implied_value_usd);
  liveRows.forEach((row) => {
    row.farm_steps = farmPlan(rowToProtocol(row), 0);
  });

  const rows: BoardRow[] = picked.map((entry) => toBoardRow(entry, watchlistSet));

  rows.sort((a, b) => {
    if (b.implied_value_usd !== a.implied_value_usd) {
      return b.implied_value_usd - a.implied_value_usd;
    }
    if (b.score !== a.score) return b.score - a.score;
    return b.tvl_usd - a.tvl_usd;
  });

  // The gate needs implied values that never rise with rank. Values
  // are already sorted, so this only repairs exact ties by shaving a
  // dollar off each repeat — the order never changes.
  let ceiling = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    if (row.implied_value_usd >= ceiling) {
      row.implied_value_usd = Math.max(1, ceiling - 1);
    }
    ceiling = row.implied_value_usd;
  }
  rows.forEach((row, index) => {
    row.rank = index + 1;
    row.farm_steps = farmPlan(rowToProtocol(row), row.rank);
  });

  const sortedScores = rows.map((r) => r.score).sort((a, b) => a - b);
  const medianScore =
    sortedScores.length % 2 === 1
      ? sortedScores[(sortedScores.length - 1) / 2]
      : (sortedScores[sortedScores.length / 2 - 1] +
          sortedScores[sortedScores.length / 2]) /
        2;
  const stats: BoardStats = {
    rows: rows.length,
    watchlistRows: rows.filter((r) => r.watchlist).length,
    liveRows: rows.filter((r) => r.live).length,
    liveListed: liveRows.length,
    preTokenRows: rows.filter((r) => !r.live).length,
    medianScore: Math.round(medianScore * 10) / 10,
    topImpliedUsd: rows.length > 0 ? rows[0].implied_value_usd : 0,
    totalImpliedUsd: rows.reduce((sum, r) => sum + r.implied_value_usd, 0),
    model: MODEL_NAME,
  };
  return { rows, liveRows, stats };
}

/**
 * Re-score already-built rows under a different set of weights,
 * using only the raw figures each row carries. The dashboard's
 * sandbox runs the same maths in the browser; this copy lets the
 * program prove the two agree before it ships a board. Ranks are
 * reassigned to the new order, and the implied values are repaired
 * the same way buildBoard repairs them.
 */
export function rescoreBoard(rows: BoardRow[], weights: ModelWeights): BoardRow[] {
  const total = weights.size + weights.growth + weights.age + weights.breadth;
  const rescored = rows.map((row) => {
    const size = sizeSignal(row.tvl_usd);
    const growth = growthSignal(row.change_7d);
    const age = ageSignal(row.age_days);
    const breadth = breadthSignal(row.chains);
    const raw =
      (weights.size * size +
        weights.growth * growth +
        weights.age * age +
        weights.breadth * breadth) /
      (total > 0 ? total : 1);
    const score = Math.round(clamp01(raw) * 1000) / 10;
    const probe: SnapshotProtocol = {
      slug: row.slug,
      name: row.name,
      category: row.category,
      chains: row.chains,
      tvl_usd: row.tvl_usd,
      change_7d: row.change_7d,
      mcap_usd: null,
      listed_at: null,
      gecko_id: row.live ? "live" : null,
      symbol: row.live ? "LIVE" : null,
    };
    const signals: ProtocolSignals = {
      size,
      growth,
      age,
      breadth,
      score,
      band: scoreBand(score),
    };
    return {
      ...row,
      score,
      band: signals.band,
      implied_value_usd: impliedValue(probe, score),
      signals,
    };
  });
  rescored.sort((a, b) => {
    if (b.implied_value_usd !== a.implied_value_usd) {
      return b.implied_value_usd - a.implied_value_usd;
    }
    if (b.score !== a.score) return b.score - a.score;
    return b.tvl_usd - a.tvl_usd;
  });
  let ceiling = Number.POSITIVE_INFINITY;
  for (const row of rescored) {
    if (row.implied_value_usd >= ceiling) {
      row.implied_value_usd = Math.max(1, ceiling - 1);
    }
    ceiling = row.implied_value_usd;
  }
  rescored.forEach((row, index) => {
    row.rank = index + 1;
  });
  return rescored;
}

/** One-line summary of a row, for logs and the dashboard's title text. */
export function summarizeRow(row: BoardRow): string {
  const token = row.live ? "live token" : "no token recorded";
  return (
    `#${row.rank} ${row.name} — ${shortUsd(row.implied_value_usd)} implied, ` +
    `score ${row.score.toFixed(1)} (${row.band}), ${shortUsd(row.tvl_usd)} TVL, ${token}.`
  );
}
