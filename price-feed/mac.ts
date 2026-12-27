/**
 * Reads the chains whose portal GitHub's servers can't reach (laibcatalog) on a Mac in Israel,
 * once a day, and puts the result in the public price repo (ADR-0010).
 *
 * - `mac.ts run --dry-run`: reads the chains and publishes nothing.
 * - `mac.ts run <repo>`: reads them and publishes the file now.
 * - `mac.ts install <repo>`: does that every day; run it again after this folder changes.
 * - `mac.ts uninstall`: turns it off and removes everything it installed.
 *
 * `<repo>` is the public repo's https address. Git signs in as it always does on this Mac:
 * nothing here holds a key or a token.
 */
import { execFile, spawn } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { CHAIN_MISSING } from './run.ts';

const CHAINS = 'laib';
/** The branch the file is published on, and its name there (publish-prices.yml reads both). */
export const BRANCH = 'mac-prices';
export const FILE = 'laib.json';
export const LABEL = 'inventory-prices.laib';

const HERE = dirname(fileURLToPath(import.meta.url));
const exec = promisify(execFile);

/**
 * Publishes `file` as the only commit of its branch, replacing the one before it, so the repo's
 * history doesn't grow by megabytes a day. The commit is made in a new, temporary repo: it holds
 * nothing but this file, and no other branch can be touched.
 */
export async function publish(file: string, repo: string): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'inventory-prices-'));
  // Never wait for a password: nobody is there to type one.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const git = (...args: string[]) => exec('git', args, { cwd: dir, env, timeout: 5 * 60_000 });
  try {
    await git('init', '-q', '--object-format=sha1');
    await copyFile(file, join(dir, FILE));
    await git('add', '--force', FILE);
    // The repo is public: a neutral author, not this Mac's own name and email. No hooks or signing.
    const settings = ['user.name=price-feed', 'user.email=price-feed@localhost', 'commit.gpgsign=false'];
    const config = [...settings, 'core.hooksPath=/dev/null'].flatMap((s) => ['-c', s]);
    await git(...config, 'commit', '-q', '-m', 'Prices read outside GitHub');
    await git(...config, 'push', '-q', '--force', repo, `HEAD:refs/heads/${BRANCH}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const israel = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jerusalem',
  dateStyle: 'short',
  timeStyle: 'short',
  hourCycle: 'h23',
});
/** ["2026-12-27", "09:40"] on Israel's clock, whatever this Mac's own is set to. */
const clock = (d: Date) => israel.format(d).split(', ') as [string, string];

/** Is it time? Once a day, after 09:30 in Israel: the portal's list is empty overnight. */
export function due(now: Date, last: Date | null): boolean {
  const [today, time] = clock(now);
  return time >= '09:30' && (last === null || clock(last)[0] !== today);
}

export interface Task {
  repo: string;
  /** Where the time of the last published run is kept. */
  last: string;
  /** Started by the daily schedule, so only when it is due. */
  scheduled: boolean;
  dryRun?: boolean;
  now?: () => Date;
  /** Writes the file. False: one of the chains is missing from it. */
  read?: (file: string) => Promise<boolean>;
  publish?: (file: string, repo: string) => Promise<void>;
  wait?: () => Promise<unknown>;
}

/** A Mac that just woke may not be online yet, and no later time may be left that day. */
const TRIES = 3;
const twoMinutes = () => new Promise((r) => setTimeout(r, 2 * 60_000));

/** `run.ts` fails, and nothing is published, when it reads under half of the stores. */
const readChains = (file: string) =>
  new Promise<boolean>((done, fail) => {
    const job = spawn(process.execPath, [join(HERE, 'run.ts'), '--only', CHAINS, file], { stdio: 'inherit' });
    job.on('error', fail);
    job.on('exit', (code) =>
      code === 0 || code === CHAIN_MISSING ? done(code === 0) : fail(new Error(`The price job failed (${code})`)),
    );
  });

export async function readAndPublish(task: Task): Promise<void> {
  const { last, scheduled, now = () => new Date(), wait = twoMinutes } = task;
  const before = new Date(await readFile(last, 'utf8').catch(() => ''));
  if (scheduled && !due(now(), Number.isNaN(before.getTime()) ? null : before)) return;
  for (let attempt = 1; ; attempt++) {
    try {
      return await once(task, now);
    } catch (e) {
      if (!scheduled || attempt >= TRIES) throw e;
      console.log(`${(e as Error).message}. Trying again in two minutes`);
      await wait();
    }
  }
}

async function once({ repo, last, dryRun = false, read = readChains, ...task }: Task, now: () => Date): Promise<void> {
  console.log(`${now().toISOString()}: reading`);
  const dir = await mkdtemp(join(tmpdir(), 'inventory-prices-'));
  try {
    const file = join(dir, FILE);
    const whole = await read(file);
    if (dryRun) {
      console.log('Dry run: nothing was published');
      return;
    }
    await (task.publish ?? publish)(file, repo);
    console.log(`${now().toISOString()}: published${whole ? '' : ', without one of the chains'}`);
    // Without one of the chains, the day isn't done: the next time tries again.
    if (!whole) return;
    await mkdir(dirname(last), { recursive: true });
    await writeFile(last, now().toISOString());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The schedule, for macOS's launchd. It runs a missed time once the Mac wakes, and `RunAtLoad`
 * covers a Mac that was off. The two later times are for a day the first one failed (`due`).
 */
export function launchAgent(o: { node: string; script: string; repo: string; log: string }): string {
  const text = (s: string) => `<string>${escapeXml(s)}</string>`;
  const time = (hour: number) =>
    `<dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>40</integer></dict>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${text(LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${[o.node, o.script, 'run', o.repo, '--scheduled'].map(text).join('\n    ')}
  </array>
  <key>StartCalendarInterval</key>
  <array>
    ${[9, 12, 16].map(time).join('\n    ')}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  ${text(o.log)}
  <key>StandardErrorPath</key>
  ${text(o.log)}
</dict>
</plist>
`;
}

export interface Setup {
  /** The folder with this job. */
  from: string;
  home: string;
  node: string;
  uid: number;
  launchctl: (...args: string[]) => Promise<unknown>;
}

const thisMac = (): Setup => ({
  from: HERE,
  home: homedir(),
  node: process.execPath,
  uid: process.getuid?.() ?? 0,
  launchctl: (...args) => exec('launchctl', args),
});

const places = (home: string) => {
  const folder = join(home, 'Library/Application Support/inventory-prices');
  return {
    folder,
    app: join(folder, 'price-feed'),
    last: join(folder, 'last-published'),
    plist: join(home, 'Library/LaunchAgents', `${LABEL}.plist`),
    log: join(home, 'Library/Logs/inventory-prices.log'),
  };
};

/** Copies the job out of the project, whose folder changes with every branch, and schedules it. */
export async function install(
  repo: string,
  o: Setup = thisMac(),
): Promise<{ app: string; plist: string; log: string }> {
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo))
    throw new Error('Give the public repo as https://github.com/<user>/<repo>.git');
  const { app, plist, log } = places(o.home);
  if (o.from === app) throw new Error('Run this from the project, not from the installed copy');
  await o.launchctl('bootout', `gui/${o.uid}/${LABEL}`).catch(() => {});
  await rm(app, { recursive: true, force: true });
  await cp(o.from, app, { recursive: true, filter: (path) => !path.endsWith('.test.ts') });
  await mkdir(dirname(plist), { recursive: true });
  await mkdir(dirname(log), { recursive: true });
  await writeFile(plist, launchAgent({ node: o.node, script: join(app, 'mac.ts'), repo, log }));
  await o.launchctl('bootstrap', `gui/${o.uid}`, plist);
  return { app, plist, log };
}

/** Works also when it is half installed, or not at all. */
export async function uninstall(o: Omit<Setup, 'from' | 'node'> = thisMac()): Promise<void> {
  const { folder, plist } = places(o.home);
  await rm(plist, { force: true });
  await rm(folder, { recursive: true, force: true });
  await o.launchctl('bootout', `gui/${o.uid}/${LABEL}`).catch(() => {});
}

const USAGE = 'Usage: mac.ts run <repo> | run --dry-run | install <repo> | uninstall';

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { 'dry-run': { type: 'boolean', default: false }, scheduled: { type: 'boolean', default: false } },
  });
  const [command, repo = ''] = positionals;
  if (command === 'install') {
    const { log } = await install(repo);
    console.log(`Installed. It runs every day after 09:30, and now if today's run is due. Log: ${log}`);
  } else if (command === 'uninstall') {
    await uninstall();
    console.log('Turned off and removed.');
  } else if (command === 'run' && (repo || values['dry-run'])) {
    const { last } = places(homedir());
    await readAndPublish({ repo, last, scheduled: values.scheduled, dryRun: values['dry-run'] });
  } else throw new Error(USAGE);
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
