#!/usr/bin/env node
/**
 * Validate every project entry.
 *
 * Runs on each pull request. The checks are deliberately structural: firmware
 * cannot be load-tested in CI the way an npm package can — that needs the
 * board — so this proves an entry is well-formed and its assets are real, and
 * says plainly that it proves nothing more.
 */

import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { gh, TOKEN } from "./github.mjs";
import { checkShape, loadCatalogue, ROOT } from "./catalogue.mjs";

const errors = [];
const notes = [];

function fail(file, message) { errors.push(`${file}: ${message}`); }

const schema = JSON.parse(
  await readFile(join(ROOT, "schema/project.schema.json"), "utf8"),
);

const dir = join(ROOT, "projects");
const files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
const seenIds = new Map();
const seenApps = new Map();
const parsed = [];

for (const file of files) {
  let entry;
  try {
    entry = JSON.parse(await readFile(join(dir, file), "utf8"));
  } catch (e) {
    fail(file, `not valid JSON: ${e.message}`);
    // Still known by its filename, so a use case naming it is not reported
    // as pointing at a missing project on top of the real error.
    parsed.push({ id: basename(file, ".json") });
    continue;
  }
  parsed.push(entry);

  // Required and unknown fields, and the enums and patterns of each board
  // entry: `support` and `runsOn` decide ranking and which boards are offered.
  checkShape(file, entry, schema, fail);

  // The filename is the id: a mismatch makes the entry unfindable.
  const expected = basename(file, ".json");
  if (entry.id !== expected) {
    fail(file, `id "${entry.id}" does not match the filename`);
  }

  if (seenIds.has(entry.id)) fail(file, `id also used by ${seenIds.get(entry.id)}`);
  seenIds.set(entry.id, file);

  // Two projects claiming one app name would fight over the same manifest:
  // a manifest serves exactly one application.
  if (entry.app !== undefined) {
    if (seenApps.has(entry.app)) {
      fail(file, `app "${entry.app}" is already claimed by ${seenApps.get(entry.app)}`);
    }
    seenApps.set(entry.app, file);
  }

  for (const board of entry.boards ?? []) {
    if (!(entry.targets ?? []).includes(board.target)) {
      fail(file, `board "${board.id}" names target ${board.target}, which the project does not list`);
    }
  }

  // Anchored and ReDoS-free: these run in a browser.
  for (const [kind, pattern] of Object.entries(entry.assets ?? {})) {
    if (!pattern.startsWith("^") || !pattern.endsWith("$")) {
      fail(file, `assets.${kind} must be anchored with ^ and $`);
    }
    if (/\.\*|\(\.\+\)\+|\(\S*\+\)\+/.test(pattern)) {
      fail(file, `assets.${kind} uses an unbounded quantifier`);
    }
    try { new RegExp(pattern, "u"); } catch (e) {
      fail(file, `assets.${kind} is not a valid regex: ${e.message}`);
    }
  }

  // The repository has to exist and be usable.
  if (typeof entry.repo === "string" && TOKEN !== undefined) {
    try {
      const repo = await gh(`/repos/${entry.repo}`);
      if (repo.archived === true) notes.push(`${file}: ${entry.repo} is archived`);
    } catch (e) {
      fail(file, `repo ${entry.repo} is not reachable (${e.message})`);
    }
  }

  if (entry.signed === false) {
    notes.push(`${file}: marked unsigned — those builds accept no updates afterwards`);
  }
  // Several boards on one chip only works if a release can say which image is
  // for which board. That needs two things together: a `board` named group in
  // the asset patterns, and an `assetSegment` on each of those boards for the
  // group to match against. With either missing, reindex ties no image to a
  // board and the flasher withholds every one of them as ambiguous -- so the
  // entry validates, publishes, and nobody can flash it. This used to be a
  // note reading "the flasher will ask which one the user has", which is the
  // opposite of what happens.
  if ((entry.boards ?? []).length > 1) {
    const perTarget = {};
    for (const b of entry.boards) (perTarget[b.target] ??= []).push(b);
    for (const [t, boards] of Object.entries(perTarget)) {
      if (boards.length < 2) continue;

      // Does the pattern declare a `board` capture group? Asking the regex
      // itself is unreliable -- groups only appear on a match, and these
      // patterns match filenames, not the empty string -- so read the source.
      const captures = (kind) => /\(\?<board>/.test(entry.assets?.[kind] ?? "");
      // Both kinds matter, and a half-declared entry fails in a way that is
      // easy to miss: with `ota` undefined, matchAssets falls back to a plain
      // suffix match, which refuses two -ota.bin files. The boards would be
      // flashable over USB and never updatable over the air.
      const KINDS = ["ota", "merged"];
      const missingPattern = KINDS.filter((k) => entry.assets?.[k] === undefined);
      const missingGroup = KINDS.filter(
        (k) => entry.assets?.[k] !== undefined && !captures(k),
      );
      const noSegment = boards.filter(
        (b) => (b.assetSegment ?? "").trim() === "",
      );

      if (missingPattern.length === KINDS.length) {
        fail(
          file,
          `${boards.length} boards share target ${t}, but the entry declares no ` +
            `assets patterns. A release with one image per board cannot be tied ` +
            `to boards without them, so none of its images would be offered. ` +
            `Add assets.ota/assets.merged with a (?<board>...) group.`,
        );
      } else if (missingPattern.length > 0) {
        fail(
          file,
          `${boards.length} boards share target ${t}, but the entry declares ` +
            `assets.${missingPattern.map((k) => k).join(" and assets.")} ` +
            `nowhere. Without ${missingPattern.length === 1 ? "that pattern" : "those patterns"} ` +
            `the matching images fall back to a plain suffix match, which ` +
            `refuses a release carrying one per board — so those boards would ` +
            `be ${missingPattern.includes("ota") ? "flashable but never updatable" : "updatable but never flashable"}.`,
        );
      } else if (missingGroup.length > 0) {
        fail(
          file,
          `${boards.length} boards share target ${t}, but assets.` +
            `${missingGroup.join(" and assets.")} has no (?<board>...) named ` +
            `group, so images for those boards cannot be told apart and none ` +
            `would be offered.`,
        );
      } else if (noSegment.length > 0) {
        fail(
          file,
          `${boards.length} boards share target ${t}, but ` +
            `${noSegment.map((b) => `"${b.id}"`).join(", ")} declare${noSegment.length === 1 ? "s" : ""} ` +
            `no assetSegment, so the board group in the asset name matches ` +
            `nothing and that firmware would never be offered.`,
        );
      } else {
        const segs = boards.map((b) => b.assetSegment.trim().toLowerCase());
        const dupes = segs.filter((x, i) => segs.indexOf(x) !== i);
        if (dupes.length > 0) {
          fail(
            file,
            `boards on target ${t} share the assetSegment ` +
              `"${dupes[0]}" — two boards claiming one segment is ambiguous, ` +
              `so reindex ties the image to neither.`,
          );
        }
      }
    }
  }

  // reportsNoBoard names the board a device that reports none is, on a target
  // with several. The Signal K manager honours it only where it settles that
  // (resolve.ts, unreportedBoardOn): on one board per target, not beside
  // reportedAs, and while every other board on the target declares
  // reportedAs. Anything else validates, publishes, and quietly leaves the
  // devices it was written for without updates.
  {
    // A blank reportedAs names nothing: the manager trims what a device
    // reports, so a device reporting blanks counts as silent.
    const named = (b) => typeof b.reportedAs === "string" && b.reportedAs.trim() !== "";
    const perTarget = {};
    for (const b of entry.boards ?? []) (perTarget[b.target] ??= []).push(b);
    for (const [t, boards] of Object.entries(perTarget)) {
      const silent = boards.filter((b) => b.reportsNoBoard === true);
      for (const b of silent.filter((b) => b.reportedAs !== undefined)) {
        fail(
          file,
          `board "${b.id}" declares both reportsNoBoard and reportedAs: its ` +
            `firmware either reports a board or it does not`,
        );
      }
      if (silent.length > 1) {
        fail(
          file,
          `${silent.map((b) => `"${b.id}"`).join(", ")} all declare ` +
            `reportsNoBoard on target ${t}: a device that reports no board ` +
            `could be any of them, so it is offered none`,
        );
      }
      const unnamed = boards.filter((b) => !named(b) && b.reportsNoBoard !== true);
      if (silent.length === 1 && boards.length > 1 && unnamed.length > 0) {
        fail(
          file,
          `"${silent[0].id}" declares reportsNoBoard on target ${t}, but ` +
            `${unnamed.map((b) => `"${b.id}"`).join(", ")} declare${unnamed.length === 1 ? "s" : ""} ` +
            `no reportedAs and may report none as well, so the flag settles ` +
            `nothing and is ignored`,
        );
      }
      if (silent.length === 0 && boards.length > 1 && unnamed.length > 0) {
        notes.push(
          `${file}: ${boards.length} boards share target ${t} and ` +
            `${unnamed.map((b) => `"${b.id}"`).join(", ")} declare${unnamed.length === 1 ? "s" : ""} ` +
            `no reportedAs, so a device there that reports no board is ` +
            `offered no update. If one of them is the board whose firmware ` +
            `reports none, mark it reportsNoBoard.`,
        );
      }
    }
  }
}

const { boards, useCases } = await loadCatalogue(parsed, fail, (n) => notes.push(n));

for (const note of notes) console.log(`note: ${note}`);
if (errors.length > 0) {
  for (const e of errors) console.log(`::error::${e}`);
  console.log(`\n${errors.length} problem(s).`);
  process.exit(1);
}
console.log(
  `${files.length} project entr${files.length === 1 ? "y" : "ies"}, ` +
    `${boards.size} board(s) and ${useCases.size} use case(s) valid.`,
);
if (TOKEN === undefined) {
  console.log(
    "Repositories were NOT checked: set GITHUB_TOKEN or GH_TOKEN " +
      "(GH_TOKEN=$(gh auth token)) to check that each one exists.",
  );
}
console.log(
  "Structural checks only: firmware needs a board to test, so a valid entry " +
  "means well-formed, not known-good.",
);
