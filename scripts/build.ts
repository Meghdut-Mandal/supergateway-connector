#!/usr/bin/env bun
/**
 * Compile the TUI into standalone native executables.
 *
 *   bun run build                  # this machine's platform -> dist/supergateway-connector
 *   bun run build:all              # every supported platform, suffixed by target
 *   bun run scripts/build.ts bun-linux-x64 ...   # explicit targets
 *
 * Bun embeds its runtime, so the resulting file runs with no Bun, Node or
 * `bun install` on the target. It still shells out to `supergateway` and
 * `cloudflared`, which must be on PATH at run time.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const DIST = "dist";
const BIN = "supergateway-connector";

/** Bun targets we ship; `baseline` variants exist but are not built here. */
const TARGETS = [
  "bun-darwin-arm64",
  "bun-darwin-x64",
  "bun-linux-x64",
  "bun-linux-arm64",
  "bun-windows-x64",
] as const;

type Target = (typeof TARGETS)[number];

const current: Target = `bun-${process.platform}-${process.arch}` as Target;

/**
 * Ink lazily imports `react-devtools-core` when `DEV=true`. It is an optional
 * peer we do not install, so stub it out instead of leaving it external —
 * Bun validates external specifiers when a compiled binary boots, even for
 * code paths that never run.
 */
const stubReactDevtools = {
  name: "stub-react-devtools-core",
  setup(build: any) {
    build.onResolve({ filter: /^react-devtools-core$/ }, () => ({
      path: "react-devtools-core",
      namespace: "stub",
    }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: "export default {};",
      loader: "js",
    }));
  },
};

async function compile(target: Target, outfile: string) {
  const result = await Bun.build({
    entrypoints: ["src/index.tsx"],
    target: "bun",
    plugins: [stubReactDevtools],
    compile: { target, outfile },
  });

  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error(`build failed for ${target}`);
  }

  const { size } = await Bun.file(outfile).stat();
  const mb = (size / 1024 / 1024).toFixed(1);
  console.log(`  ${outfile}  ${mb} MB  (${target})`);
}

const argv = process.argv.slice(2);
const all = argv.includes("--all") || argv.includes("all");
const requested = argv.filter((a) => !a.startsWith("-") && a !== "all") as Target[];

const plan: Array<{ target: Target; outfile: string }> = all
  ? TARGETS.map((target) => ({ target, outfile: join(DIST, `${BIN}-${target.slice(4)}${target.includes("windows") ? ".exe" : ""}`) }))
  : (requested.length ? requested : [current]).map((target) => {
      const windows = target.includes("windows");
      const name = target === current ? BIN : `${BIN}-${target.slice(4)}`;
      return { target, outfile: join(DIST, `${name}${windows ? ".exe" : ""}`) };
    });

await mkdir(DIST, { recursive: true });
for (const { target, outfile } of plan) {
  await compile(target, outfile);
}
console.log(`Built ${plan.length} executable${plan.length === 1 ? "" : "s"} into ${DIST}/`);
