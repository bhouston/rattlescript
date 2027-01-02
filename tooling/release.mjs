import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  existsSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { join, resolve, sep, relative, basename, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { strictEqual, ok } from "node:assert";

const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const exemptions = ["verifyscript", "@verifyscript/*", "@clidoc/*", "yargs-file-commands"];
export function managerOf(manager, pkg, has) {
  if (manager) return manager;
  const declared = pkg.packageManager?.split("+")[0];
  if (declared) return declared;
  if (has("pnpm-lock.yaml")) return "pnpm@12.16.1";
  if (has("yarn.lock")) return "yarn@1.22.22";
  if (has("bun.lock") || has("bun.lockb")) return "bun@1.4.4";
  return "npm";
}
export function excludeAge(yaml) {
  const field = /^minimumReleaseAgeExclude:[ \t]*(?:#.*)?$/m;
  if (!field.test(yaml)) {
    if (/^minimumReleaseAgeExclude:/m.test(yaml))
      throw Error("Inspect inline minimumReleaseAgeExclude manually");
    yaml += "\nminimumReleaseAgeExclude:\n";
  }
  const rest = yaml.slice(yaml.match(field).index + yaml.match(field)[0].length);
  const block = rest.split(/\n(?=[^ \t\n#-])/)[0];
  const indent = block.match(/^([ \t]*)- /m)?.[1] ?? "  ";
  const missing = exemptions.filter(
    (name) =>
      !block
        .split("\n")
        .some((line) => line.trim().replace(/^-\s*/, "").replace(/['"]/g, "").trim() === name),
  );
  return yaml.replace(
    field,
    (line) => line + missing.map((name) => "\n" + indent + "- " + JSON.stringify(name)).join(""),
  );
}
function run(cwd, args, output = false, env = {}) {
  console.log("$", ...args);
  const result = spawnSync(args[0], args.slice(1), {
    cwd,
    stdio: output ? ["ignore", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  if (result.status !== 0)
    throw result.error ?? Error("Failed " + args[0] + " " + (result.signal ?? result.status));
  return result.stdout?.trim();
}
function install(cwd, pinned, version) {
  const has = (file) => existsSync(join(cwd, file));
  const pkg = read(join(cwd, "package.json"));
  const manager = managerOf(pinned, pkg, has);
  const deps = [
    "verifyscript",
    ...(pkg.devDependencies?.["@verifyscript/core"] ? ["@verifyscript/core"] : []),
  ];
  const add = deps.map((name) => name + "@" + version);
  const ready = deps.every((name) => pkg.devDependencies?.[name] === version);
  if (ready && !pinned) {
    const frozen = ["install", "--frozen-lockfile", "--ignore-scripts"];
    if (manager.startsWith("pnpm@"))
      run(process.cwd(), ["npx", "--yes", manager, "--dir", cwd, ...frozen]);
    else if (manager.startsWith("bun@") || manager.startsWith("yarn@1."))
      run(cwd, ["npx", "--yes", manager, ...frozen]);
    else if (manager.startsWith("yarn@"))
      run(
        cwd,
        [
          "npx",
          "--yes",
          "--package",
          "@yarnpkg/cli-dist@" + manager.slice(5),
          "yarn",
          "install",
          "--immutable",
          "--mode=skip-build",
        ],
        false,
        { YARN_NODE_LINKER: "node-modules" },
      );
    else
      run(cwd, [
        ...(manager === "npm" ? ["npm"] : ["npx", "--yes", manager]),
        has("package-lock.json") ? "ci" : "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
      ]);
  }
  if (!ready) {
    if (manager.startsWith("pnpm@")) {
      const file = join(cwd, "pnpm-workspace.yaml");
      const before = has("pnpm-workspace.yaml") ? readFileSync(file, "utf8") : "";
      const workspace = /^packages:/m.test(before);
      if (before || Number(manager.split("@")[1].split(".")[0]) >= 11)
        writeFileSync(file, excludeAge(before));
      run(process.cwd(), [
        "npx",
        "--yes",
        manager,
        "--dir",
        cwd,
        "add",
        ...(workspace ? ["-w"] : []),
        "-D",
        "-E",
        "--ignore-scripts",
        ...add,
      ]);
    } else if (manager.startsWith("yarn@1.")) {
      run(cwd, [
        "npx",
        "--yes",
        manager,
        "add",
        "--dev",
        "--exact",
        "--ignore-scripts",
        ...(pkg.workspaces ? ["-W"] : []),
        ...add,
      ]);
    } else if (manager.startsWith("yarn@")) {
      const bin = ".yarn/releases/yarn-" + manager.slice(5) + ".cjs";
      run(
        cwd,
        [
          ...(has(bin)
            ? ["node", bin]
            : ["npx", "--yes", "--package", "@yarnpkg/cli-dist@" + manager.slice(5), "yarn"]),
          "add",
          "--dev",
          "--exact",
          "--mode=skip-build",
          ...add,
        ],
        false,
        { YARN_NODE_LINKER: "node-modules", YARN_ENABLE_SCRIPTS: "false" },
      );
    } else if (manager.startsWith("bun@")) {
      run(cwd, ["npx", "--yes", manager, "add", "--dev", "--exact", "--ignore-scripts", ...add]);
    } else {
      ok(/^npm(@[0-9.]+)?$/.test(manager), "Unsupported package manager " + manager);
      appendFileSync(
        join(cwd, ".npmrc"),
        "\n" + exemptions.map((x) => "min-release-age-exclude[]=" + x).join("\n") + "\n",
      );
      run(cwd, [
        ...(manager === "npm" ? ["npm"] : ["npx", "--yes", manager]),
        "install",
        "--save-dev",
        "--save-exact",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        ...add,
      ]);
    }
  }
  for (const name of deps)
    strictEqual(read(join(cwd, "package.json")).devDependencies?.[name], version);
  const dir = realpathSync(join(cwd, "node_modules/verifyscript"));
  ok(dir.startsWith(cwd + sep), "Refusing a shared verifier");
  const data = read(join(dir, "package.json"));
  strictEqual(data.name, "verifyscript");
  strictEqual(data.version, version);
  const cli = realpathSync(join(dir, data.bin.vsc));
  ok(cli.startsWith(dir + sep));
  const printed = run(cwd, [process.execPath, cli, "--version"], true);
  ok(printed.match(/\d+\.\d+\.\d+/)?.[0] === version, "Unexpected version " + printed);
  writeFileSync(
    "study-results/installation.json",
    JSON.stringify({ manager, version, printed, cli, ready, deps }, null, 2) + "\n",
  );
  return cli;
}
const patchArgs = (path, reverse) => [
  "--force",
  "--fuzz=0",
  "-p1",
  ...(reverse ? ["-R"] : []),
  "-i",
  path,
];
export function applies(cwd, path, reverse = false) {
  const p = spawnSync("patch", ["--dry-run", ...patchArgs(path, reverse)], {
    cwd,
    encoding: "utf8",
  });
  if (p.error || ![0, 1].includes(p.status))
    throw p.error ?? Error("Cannot test " + path + " " + p.stderr);
  return p.status === 0;
}
export function apply(cwd, path, ensureAbsent = false) {
  if (!existsSync(path)) throw Error("Missing " + path);
  // Test both directions before changing a file. An offset is allowed, fuzz is not.
  const forward = applies(cwd, path);
  const reverse = applies(cwd, path, true);
  if (forward && reverse) {
    // A context-free insertion can apply again even when present. Never guess in this case.
    throw Error("Ambiguous patch state " + path);
  }
  if (!forward && !reverse) throw Error("Patch conflicts with checkout " + path);
  if (ensureAbsent ? reverse : forward) run(cwd, ["patch", ...patchArgs(path, ensureAbsent)]);
  else console.log("Patch already in requested state", path);
}
export function adapt(source) {
  const initial = "const cli = resolve(here, '../../packages/cli/dist/cli.js');";
  const after = "// Scripts of the project that create files its imports need.";
  const patch =
    "run('patch', ['--batch', '--forward', '--fuzz=0', '-p1', '-i', join(here, name, file)]);";
  for (const token of [initial, after, patch])
    strictEqual(source.split(token).length, 2, "Unexpected compare.mjs layout");
  const result = source
    .replace(initial, "let cli;")
    .replace(patch, "globalThis.studyPatch(cwd, join(here, name, file));")
    .replace(after, "cli = globalThis.installStudyRelease(cwd, manager);\n" + after);
  ok(!result.includes("'../../packages/cli/dist/cli.js'"), "Unexpected workspace CLI reference");
  return result;
}
export function compareNames(project, target, reports, baseline) {
  const names = reports
    .flatMap((report) => report.summaries)
    .filter((s) => s.postconditions > s.trivialPostconditions);
  const policy = project.added ? "lower-bound" : "exact";
  let expected = project.proofs ?? project.upstreamProofs;
  let actual = names.map((s) => {
    if (!project.proofs) return s.name;
    const file = isAbsolute(s.file) ? relative(target, s.file) : s.file;
    let src = project.strip?.find((item) => item.output === file)?.source ?? file;
    if (src.endsWith(".ts.js") && !expected.includes(src + "#" + s.name)) src = src.slice(0, -3);
    return src + "#" + s.name;
  });
  if (project.added) {
    const plain = (s) => s.replace(/ \(.*\)$/, "");
    expected = [...baseline.verified, ...project.added].map(plain);
    actual = reports.flatMap((r) => r.verified).map(plain);
  }
  const extra = [...actual],
    missing = [];
  for (const name of expected) {
    const i = extra.indexOf(name);
    if (i < 0) missing.push(name);
    else extra.splice(i, 1);
  }
  return {
    policy,
    actual: actual.toSorted(),
    expected: expected.toSorted(),
    missing,
    extra,
    verified: reports.flatMap((r) => r.verified).length,
    diagnostics: reports.flatMap((r) => r.diagnostics).length,
  };
}
function saveReport(project, target) {
  const prefix = project.proofs ? "fork" : project.upstreamProofs ? "upstream" : "expanded";
  const files = [project.args, ...(project.moreArgs ?? [])].map(
    (_, i) => "study-results/" + prefix + (i || "") + ".json",
  );
  if (!files.every((f) => existsSync(f))) return;
  const reports = files.map(read);
  const result = compareNames(
    project,
    target,
    reports,
    project.added ? read("study-results/baseline.json") : undefined,
  );
  writeFileSync("study-results/names.json", JSON.stringify(result, null, 2) + "\n");
  console.log(
    "Inventory",
    result.policy,
    result.verified,
    "verified",
    result.missing.length,
    "missing",
    result.extra.length,
    "additional",
  );
  if (result.missing.length || (result.policy === "exact" && result.extra.length))
    process.exitCode = 1;
}
export function expectedRef(name, project, metadata) {
  if (!metadata) return project.ref;
  const info = metadata[name];
  strictEqual(info.repo.toLowerCase(), "bhouston/" + name.toLowerCase());
  strictEqual(info.ref, project.ref);
  ok(/^[a-f0-9]{40}$/.test(info.head));
  return info.head;
}
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { copyFileSync } from "node:fs";
const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
const aliasFlag = "--assume-no-external-aliasing";
const globalsFlag = "--assume-stable-globals";
export const modeFlags = {
  regular: [],
  modular: ["--modular"],
  alias: ["--modular", aliasFlag],
  globals: ["--modular", globalsFlag],
  both: ["--modular", aliasFlag, globalsFlag],
};
export function modePlan({ MODES, ONLY_MODE, MODE_TIMEOUT_SECONDS }) {
  if (!MODES && !ONLY_MODE) return null;
  const requested = (ONLY_MODE || MODES).split(",").map((x) => x.trim());
  ok(!ONLY_MODE || requested.length === 1, "ONLY_MODE accepts a single mode");
  for (const name of requested) ok(Object.hasOwn(modeFlags, name), "Unknown mode " + name);
  const seconds = Number(MODE_TIMEOUT_SECONDS ?? 0);
  ok(Number.isSafeInteger(seconds) && seconds >= 0, "Invalid timeout");
  return {
    only: !!ONLY_MODE,
    modes: [...new Set(ONLY_MODE ? requested : ["regular", ...requested])],
    seconds,
  };
}
export function instrumentCompare(text) {
  const verify = "const report = runCheck(";
  const start = "if (mode === '--frames' || mode === '--identity') {";
  for (const marker of [verify, start])
    strictEqual(text.split(marker).length, 2, "Unexpected mode adapter layout");
  return text
    .replace(verify, "const report = globalThis.studyMeasure(runCheck,")
    .replace(
      start,
      "globalThis.studyVerify = verify; if(globalThis.onlyMode) throw globalThis.setupDone;\n" +
        start,
    );
}
export function instrumentCheck(text) {
  const start = "const child = spawnSync(process.execPath,";
  strictEqual(text.split(start).length, 2, "Unexpected check.mjs layout");
  return text.replace(start, "const child = globalThis.studySpawn(process.execPath,");
}
export function differences(before, after) {
  const pair = { label: after.label, before: before?.mode, after: after.mode };
  if (!before?.complete || !after.complete)
    return { ...pair, comparable: false, reason: "incomplete" };
  for (const key of [
    "name",
    "version",
    "sha",
    "candidateHash",
    "label",
    "runnerHash",
    "node",
    "inputHash",
  ]) {
    if (before[key] !== after[key]) return { ...pair, comparable: false, reason: key };
  }
  const index = (row) => new Map(row.proofLevels.map((p) => [p.file + "#" + p.name, p.level]));
  const a = index(before),
    b = index(after);
  if (a.size !== before.verified.length || b.size !== after.verified.length)
    return { ...pair, comparable: false, reason: "ambiguous or incomplete proof levels" };
  return {
    ...pair,
    comparable: true,
    gained: [...b.keys()].filter((k) => !a.has(k)),
    lost: [...a.keys()].filter((k) => !b.has(k)),
    levelChanges: [...a].flatMap(([key, from]) =>
      b.has(key) && b.get(key) !== from ? [{ key, from, to: b.get(key) }] : [],
    ),
    secondsDelta: after.seconds - before.seconds,
    peakKiBDelta: before.peakKiB && after.peakKiB ? after.peakKiB - before.peakKiB : null,
    diagnosticsDelta: after.diagnostics.length - before.diagnostics.length,
  };
}
export function capture({ plan, identity, target, folder = "study-results/modes" }) {
  const records = new Map();
  let active = "regular",
    metric = null;
  const runMeasured = (cmd, args, opts) => {
    if (!metric) return spawnSync(cmd, args, opts);
    let invocation = [cmd, ...args];
    const limit = metric.limits.timeoutSeconds;
    const linux = process.platform === "linux";
    const externalTimeout = linux && limit && existsSync("/usr/bin/timeout");
    if (externalTimeout)
      invocation = ["/usr/bin/timeout", "--kill-after=10s", limit + "s", ...invocation];
    const timePath = metric.base + ".rss";
    if (linux && existsSync("/usr/bin/time"))
      invocation = ["/usr/bin/time", "-f", "%M", "-o", timePath, ...invocation];
    const result = spawnSync(invocation[0], invocation.slice(1), {
      ...opts,
      ...(limit && !externalTimeout ? { timeout: limit * 1000, killSignal: "SIGKILL" } : {}),
    });
    metric.exitCode = result.status;
    metric.signal = result.signal;
    metric.timedOut =
      result.error?.code === "ETIMEDOUT" || (externalTimeout && [124, 137].includes(result.status));
    if (existsSync(timePath)) {
      const kb = Number(readFileSync(timePath, "utf8").trim().split("\n").at(-1));
      if (Number.isFinite(kb) && kb > 0) metric.peakKiB = kb;
    }
    if (result.stderr) writeFileSync(metric.base + ".stderr", result.stderr);
    return result;
  };
  const measure = (check, cwd, output, command, params) => {
    const label = basename(output);
    if (!/^(fork|upstream|expanded)\d*$/.test(label)) return check(cwd, output, command, params);
    const base = resolve(folder, active, label);
    mkdirSync(resolve(folder, active), { recursive: true });
    const flags = modeFlags[active];
    const argv = ["check", "--json", ...params];
    const nodeArgs = command.slice(0, -1);
    const normalized = argv.filter((a) => !modeFlags.both.includes(a));
    const inputHash = createHash("sha256")
      .update(JSON.stringify([nodeArgs, normalized]))
      .digest("hex");
    const meta = {
      ...identity,
      mode: active,
      label,
      target,
      argv,
      flags,
      nodeArgs,
      inputHash,
      started: new Date().toISOString(),
      limits: {
        timeoutSeconds: active === "regular" && !plan.only ? 0 : plan.seconds,
        heap: params.includes("--heap-size")
          ? params[params.indexOf("--heap-size") + 1]
          : (nodeArgs.find((s) => s.startsWith("--max-old-space-size")) ?? "default"),
        maxBufferBytes: 50 * 1024 * 1024,
      },
      complete: false,
      seconds: null,
      peakKiB: null,
      moduleBatches: null,
      exitCode: null,
      signal: null,
      error: "interrupted",
      verified: [],
      proofLevels: [],
      diagnostics: [],
    };
    save(base + ".meta.json", meta);
    const start = performance.now();
    metric = { base, limits: meta.limits };
    let report;
    try {
      report = check(cwd, output, command, params);
      meta.complete = report.complete !== false;
      meta.error = null;
      return report;
    } catch (error) {
      meta.error = String(error.message);
      if (existsSync(output + ".partial.json")) report = read(output + ".partial.json");
      throw error;
    } finally {
      const { base: _, ...stats } = metric;
      metric = null;
      const seconds = (performance.now() - start) / 1000;
      const ext = meta.complete ? ".json" : ".partial.json";
      if (existsSync(output + ext) && resolve(output) !== base)
        copyFileSync(output + ext, base + ext);
      const local = (row) =>
        row.file && isAbsolute(row.file) ? { ...row, file: relative(target, row.file) } : row;
      Object.assign(meta, stats, {
        seconds,
        moduleBatches: report?.moduleBatches ?? null,
        verified: report?.verified ?? [],
        proofLevels: (report?.proofLevels ?? []).map(local),
        diagnostics: (report?.diagnostics ?? []).map(local),
        outcomeCount: report?.outcomes?.length ?? null,
      });
      save(base + ".meta.json", meta);
      records.set(active + "/" + label, meta);
    }
  };
  const replay = (project, verify) => {
    const prefix = project.proofs ? "fork" : project.upstreamProofs ? "upstream" : "expanded";
    const groups = [project.args, ...(project.moreArgs ?? [])];
    const comparisons = [];
    let complete = true;
    for (const mode of plan.modes) {
      active = mode;
      for (const [i, params] of groups.entries()) {
        const label = prefix + (i || "");
        const key = mode + "/" + label;
        if (!records.has(key)) {
          try {
            verify("modes/" + key, [...modeFlags[mode], "--review", ...params]);
          } catch (error) {
            console.error("Experiment failed", key, error.message);
          }
        }
        const row = records.get(key);
        if (!row?.complete) complete = false;
        if (row && mode !== "regular") {
          for (const ref of mode === "modular" ? ["regular"] : ["regular", "modular"]) {
            const previous = records.get(ref + "/" + label);
            if (previous) comparisons.push(differences(previous, row));
          }
        }
      }
    }
    mkdirSync(folder, { recursive: true });
    save(join(folder, "comparison.json"), {
      ...identity,
      plan,
      complete,
      invocations: [...records.keys()],
      comparisons,
    });
    return complete;
  };
  return { measure, runMeasured, replay };
}

if (import.meta.main) {
  const [name, dir, mode] = process.argv.slice(2);
  ok(name && dir && !mode, "Expected project name and disposable target directory");
  const target = realpathSync(dir);
  const {
    VERSION: version,
    VS_SOURCE,
    STUDY_METADATA,
    CANDIDATE_DIFF,
    GITHUB_ACTIONS,
  } = process.env;
  ok(/^\d+\.\d+\.\d+$/.test(version));
  ok(
    basename(target) === "target" &&
      (GITHUB_ACTIONS === "true"
        ? target.startsWith(realpathSync(process.env.GITHUB_WORKSPACE) + sep)
        : process.env.STUDY_DISPOSABLE === target),
    "Use a fresh disposable target",
  );
  const here = resolve(VS_SOURCE, "studies/expansion");
  const project = read(join(here, "projects.json"))[name];
  const sha = expectedRef(name, project, STUDY_METADATA ? read(STUDY_METADATA) : null);
  if (GITHUB_ACTIONS === "true")
    strictEqual(readFileSync(join(target, ".git/HEAD"), "utf8").trim(), sha);
  else {
    strictEqual(run(target, ["git-dedup", "rev-parse", "HEAD"], true), sha);
    strictEqual(run(target, ["git-dedup", "rev-parse", "--abbrev-ref", "HEAD"], true), "HEAD");
    strictEqual(run(target, ["git-dedup", "status", "--porcelain"], true), "");
  }
  const latest = JSON.parse(
    run(
      process.cwd(),
      ["npm", "view", "verifyscript", "version", "--json", "--registry=https://registry.npmjs.org"],
      true,
    ),
  );
  strictEqual(latest, version, "Release unavailable or no longer latest");
  const plan = modePlan(process.env);
  const url = pathToFileURL(join(here, "compare.mjs")).href;
  const checkURL = pathToFileURL(join(here, "check.mjs")).href;
  adapt(readFileSync(join(here, "compare.mjs"), "utf8"));
  mkdirSync("study-results");
  writeFileSync(
    "study-results/source.json",
    JSON.stringify({ name, version, sha, ref: project.ref, candidate: !!CANDIDATE_DIFF }, null, 2) +
      "\n",
  );
  if (CANDIDATE_DIFF) apply(target, resolve(CANDIDATE_DIFF));
  // Expanded studies need the baseline even when a later tip already contains the additions.
  if (project.added && (STUDY_METADATA || CANDIDATE_DIFF))
    apply(target, join(here, name, "expanded.patch"), true);
  let expanded = false;
  globalThis.studyPatch = (cwd, file) => {
    if (name === "date-fns" && basename(file) === "lockfile.patch" && CANDIDATE_DIFF) return;
    apply(cwd, file);
    if (basename(file) === "expanded.patch") expanded = true;
  };
  globalThis.installStudyRelease = (cwd, manager) => {
    install(cwd, manager, version);
    return resolve("current/packages/cli/dist/cli.js");
  };
  const experiment =
    plan &&
    capture({
      plan,
      target,
      identity: {
        name,
        version,
        sha,
        ref: project.ref,
        candidateHash: CANDIDATE_DIFF ? hash(resolve(CANDIDATE_DIFF)) : null,
        host: hostname(),
        node: process.version,
        runnerHash: hash(import.meta.filename),
      },
    });
  if (experiment) {
    globalThis.studyMeasure = experiment.measure;
    globalThis.studySpawn = experiment.runMeasured;
    globalThis.onlyMode = plan.only;
    globalThis.setupDone = Symbol("setup");
  }
  registerHooks({
    load(file, context, next) {
      const r = next(file, context);
      if (file === url) {
        const adapted = adapt(String(r.source)).replace("const limits = executable", "const limits = ['openlayers','engine'].includes(name) ? ['--heap-size','8g'] : name === 'excalidraw' ? ['--heap-size','4g'] : executable");
        r.source = plan ? instrumentCompare(adapted) : adapted;
      }
      if (plan && file === checkURL) r.source = instrumentCheck(String(r.source));
      return r;
    },
  });
  process.env.MODULAR = "false";
  let primaryError;
  try {
    try {
      await import(url);
    } finally {
      if (!plan?.only) saveReport(project, target);
    }
    ok(
      existsSync("study-results/installation.json") && existsSync("study-results/names.json"),
      "Missing release installation or result",
    );
  } catch (error) {
    if (!plan?.only || error !== globalThis.setupDone) primaryError = error;
  }
  if (experiment && globalThis.studyVerify) {
    if (!plan.only)
      save("study-results/ordinary.json", {
        success: !primaryError && !process.exitCode,
        error: primaryError?.message ?? null,
      });
    try {
      if (project.added && !expanded) apply(target, join(here, name, "expanded.patch"));
      const complete = experiment.replay(project, globalThis.studyVerify);
      if (plan.only && !complete) process.exitCode = 1;
    } catch (error) {
      console.error("Experiments unavailable", error);
      if (plan.only) process.exitCode = 1;
    }
  }
  if (primaryError) throw primaryError;
}
