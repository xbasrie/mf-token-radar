// Token Radar — entrypoint.
//
// Reads a sealed snapshot, ranks its protocols with the radar-3 model
// in lib/model.ts, and writes everything the dashboard and the gate
// need into the output directory:
//
//   board.json     the ranked board (rows + build metadata)
//   data.js        the same board as a script the page loads
//   dashboard/     a copy of the static page (html, css, js)
//   screenshots/   a copy of the three board screenshots
//   dossier.json   the make.fun dossier, built by the shipped library
//
// Run it with `node main.ts --input snapshot.json --output out`.
// With no flags it reads /input/snapshot.json and writes /output,
// which is how the grader runs it. Node 22.18 or later, standard
// library only — nothing to install.

import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildDossier } from "./vendor/makefun-board.ts";
import {
  buildBoard,
  defaultWeights,
  MODEL_NAME,
  parseSnapshot,
  rescoreBoard,
  shortUsd,
} from "./lib/model.ts";
import type { BoardRow, ModelWeights, SnapshotFile } from "./lib/model.ts";

/** The flags this program accepts, with the grader's paths as defaults. */
interface RunOptions {
  input: string;
  output: string;
  /** Optional custom weights as "size,growth,age,breadth" in whole points. */
  weightsArg: string | null;
}

/** Turn "40,25,20,15" into normalised weights that sum to 1. */
function parseWeightsArg(arg: string): ModelWeights {
  const parts = arg.split(",").map((piece) => Number(piece.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error(`--weights needs four non-negative numbers, got ${arg}`);
  }
  const total = parts[0] + parts[1] + parts[2] + parts[3];
  if (total <= 0) throw new Error("--weights must sum above zero");
  return {
    size: parts[0] / total,
    growth: parts[1] / total,
    age: parts[2] / total,
    breadth: parts[3] / total,
  };
}

/** Read --input and --output from argv; anything else is refused. */
function readOptions(argv: string[]): RunOptions {
  const options: RunOptions = {
    input: "/input/snapshot.json",
    output: "/output",
    weightsArg: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--input" || arg === "--output") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`flag ${arg} needs a value after it`);
      }
      if (arg === "--input") options.input = value;
      else options.output = value;
      i++;
      continue;
    }
    if (arg === "--weights") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("flag --weights needs a value after it");
      }
      options.weightsArg = value;
      i++;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

/** Load and parse the snapshot file at the given path. */
function loadSnapshot(inputPath: string): SnapshotFile {
  const text = readFileSync(inputPath, "utf-8");
  const raw: unknown = JSON.parse(text);
  return parseSnapshot(raw);
}

/**
 * Check a built board against every structural rule the gate holds:
 * ranks exactly 1..N, implied values never rising with rank, every
 * watchlist slug present, slugs unique and from the snapshot, and farm
 * steps within their length bounds. A violation throws before any
 * file is written, so a bad board never reaches the output directory.
 */
function validateBoard(rows: BoardRow[], snapshot: SnapshotFile): void {
  if (rows.length < 100) {
    throw new Error(`board holds ${rows.length} rows, fewer than 100`);
  }
  const watchlist = new Set(snapshot.watchlist);
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seenSlugs = new Set<string>();
  let previousValue = Number.POSITIVE_INFINITY;
  rows.forEach((row, index) => {
    if (row.rank !== index + 1) {
      throw new Error(`row ${row.slug} has rank ${row.rank}, expected ${index + 1}`);
    }
    if (!known.has(row.slug)) {
      throw new Error(`row ${row.slug} is not one of the snapshot's protocols`);
    }
    if (seenSlugs.has(row.slug)) {
      throw new Error(`row ${row.slug} appears twice on the board`);
    }
    seenSlugs.add(row.slug);
    if (!(row.implied_value_usd > 0)) {
      throw new Error(`row ${row.slug} has a non-positive implied value`);
    }
    if (row.implied_value_usd > previousValue) {
      throw new Error(`implied value rises at rank ${row.rank}`);
    }
    previousValue = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      throw new Error(`row ${row.slug} has ${row.farm_steps.length} farm steps`);
    }
    for (const step of row.farm_steps) {
      const length = step.trim().length;
      if (length < 20 || length > 600) {
        throw new Error(`row ${row.slug} has a farm step of ${length} characters`);
      }
    }
  });
  for (const slug of watchlist) {
    if (!seenSlugs.has(slug)) {
      throw new Error(`watchlist protocol ${slug} is missing from the board`);
    }
  }
}

/** Write a value as indented JSON, always ending with a newline. */
function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
}

/**
 * The dashboard's data file: the board as a script the page loads.
 * The sandbox in the page re-scores from the raw figures each row
 * carries, so every row ships its TVL, growth, age and chain count
 * beside its score.
 */
function renderDataScript(
  rows: BoardRow[],
  liveRows: BoardRow[],
  snapshot: SnapshotFile,
  generatedAt: string,
): string {
  const payload = {
    meta: {
      model: MODEL_NAME,
      as_of: snapshot.as_of,
      floor_usd: snapshot.floor_usd,
      generated_at: generatedAt,
      rows: rows.length,
      watchlist: snapshot.watchlist.length,
    },
    weights: defaultWeights(),
    rows,
    liveRows,
  };
  return `window.RADAR_DATA = ${JSON.stringify(payload)};\n`;
}

function main(): void {
  const options = readOptions(process.argv.slice(2));
  const inputPath = resolve(options.input);
  const outDir = resolve(options.output);
  const repoRoot = resolve(new URL(".", import.meta.url).pathname);

  const snapshot = loadSnapshot(inputPath);
  const weights = options.weightsArg
    ? parseWeightsArg(options.weightsArg)
    : defaultWeights();
  const { rows, liveRows, stats } = buildBoard(snapshot, weights);
  validateBoard(rows, snapshot);
  // The dashboard's sandbox re-scores from the rows' raw figures;
  // prove the program-side copy of that maths agrees with the board
  // before anything is written.
  const rechecked = rescoreBoard(rows, weights);
  if (rechecked.some((row, index) => row.slug !== rows[index].slug)) {
    throw new Error("sandbox rescore disagrees with the shipped board order");
  }

  mkdirSync(outDir, { recursive: true });
  const generatedAt = new Date().toISOString();

  writeJson(join(outDir, "board.json"), {
    generated_at: generatedAt,
    model: MODEL_NAME,
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    rows,
  });
  writeFileSync(
    join(outDir, "data.js"),
    renderDataScript(rows, liveRows, snapshot, generatedAt),
    "utf-8",
  );
  cpSync(join(repoRoot, "dashboard"), join(outDir, "dashboard"), {
    recursive: true,
  });
  cpSync(join(repoRoot, "screenshots"), join(outDir, "screenshots"), {
    recursive: true,
  });
  const dossier = buildDossier(outDir, { text_max_bytes: 65536 });
  writeFileSync(join(outDir, "dossier.json"), dossier);

  console.log(`Token Radar (${MODEL_NAME}) — board built from ${inputPath}`);
  console.log(`  snapshot as of ${snapshot.as_of}, floor ${shortUsd(snapshot.floor_usd)}`);
  console.log(`  ${stats.rows} rows: ${stats.watchlistRows} watchlist, ${liveRows.length} live-token listed apart`);
  console.log(`  median score ${stats.medianScore}, top implied value ${shortUsd(stats.topImpliedUsd)}`);
  console.log(`  wrote ${outDir}`);
}

main();
