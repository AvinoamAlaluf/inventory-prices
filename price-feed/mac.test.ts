import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRANCH, due, FILE, install, LABEL, launchAgent, publish, readAndPublish, uninstall } from './mac.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mac & '));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** A stand-in for the public repo, with one commit on main. */
async function remote(): Promise<string> {
  const repo = join(dir, 'remote.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', repo);
  const work = join(dir, 'work');
  git(dir, 'init', '-q', '-b', 'main', work);
  await writeFile(join(work, 'README.md'), 'x');
  git(work, 'add', '.');
  git(work, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', 'first');
  git(work, 'push', '-q', repo, 'main');
  return repo;
}

describe('putting the file in the public repo', () => {
  it('keeps one commit with one file on its own branch, and leaves main alone', async () => {
    const repo = await remote();
    const main = git(repo, 'rev-parse', 'main');
    for (const text of ['one', 'two']) {
      await writeFile(join(dir, 'chains.json'), text);
      await publish(join(dir, 'chains.json'), repo);
      expect(git(repo, 'show', `${BRANCH}:${FILE}`)).toBe(text);
    }
    expect(git(repo, 'rev-list', '--count', BRANCH)).toBe('1');
    expect(git(repo, 'ls-tree', '-r', '--name-only', BRANCH)).toBe(FILE);
    expect(git(repo, 'rev-parse', 'main')).toBe(main);
  });

  it("does not put the owner's name or email in the public commit", async () => {
    const repo = await remote();
    await writeFile(join(dir, 'chains.json'), 'x');
    await publish(join(dir, 'chains.json'), repo);
    expect(git(repo, 'log', '-1', '--format=%an %ae %cn %ce', BRANCH)).toBe(
      'price-feed price-feed@localhost price-feed price-feed@localhost',
    );
  });

  it('fails when the repo cannot be reached', async () => {
    await writeFile(join(dir, 'chains.json'), 'x');
    await expect(publish(join(dir, 'chains.json'), join(dir, 'none.git'))).rejects.toThrow();
  });
});

describe('when to run', () => {
  const at = (s: string) => new Date(s);
  it('waits for 09:30 in Israel, in winter and in summer time', () => {
    expect(due(at('2026-12-27T07:29:00Z'), null)).toBe(false);
    expect(due(at('2026-12-27T07:30:00Z'), null)).toBe(true);
    expect(due(at('2026-07-27T06:29:00Z'), null)).toBe(false);
    expect(due(at('2026-07-27T06:30:00Z'), null)).toBe(true);
  });

  it('runs once a day by the date in Israel', () => {
    expect(due(at('2026-12-27T14:00:00Z'), at('2026-12-27T07:40:00Z'))).toBe(false);
    expect(due(at('2026-12-28T07:40:00Z'), at('2026-12-27T07:40:00Z'))).toBe(true);
    // 22:30 UTC on the 26th is already the 27th in Israel.
    expect(due(at('2026-12-27T07:40:00Z'), at('2026-12-26T22:30:00Z'))).toBe(false);
  });

  it('remembers only a run that was published', async () => {
    const last = join(dir, 'last');
    const now = at('2026-12-27T08:00:00Z');
    const wait = vi.fn(async () => {});
    const steps = { read: vi.fn(async () => true), publish: vi.fn(async () => {}), wait };
    const run = (over = {}) => readAndPublish({ repo: 'r', last, scheduled: true, now: () => now, ...steps, ...over });

    // A Mac that just woke may not be online yet: a scheduled run waits and tries three times.
    for (let i = 0; i < 3; i++) steps.publish.mockRejectedValueOnce(new Error('offline'));
    await expect(run()).rejects.toThrow('offline');
    expect(steps.publish).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
    await run();
    expect(steps.publish).toHaveBeenCalledTimes(4);
    await run();
    expect(steps.publish).toHaveBeenCalledTimes(4);
    // By hand, it always runs, once.
    steps.read.mockRejectedValueOnce(new Error('offline'));
    await expect(run({ scheduled: false })).rejects.toThrow('offline');
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it('publishes without a chain that failed, and tries again at the next time', async () => {
    const publish = vi.fn(async () => {});
    const now = () => at('2026-12-27T08:00:00Z');
    const last = join(dir, 'last');
    const run = (whole: boolean) =>
      readAndPublish({ repo: 'r', last, scheduled: true, now, read: async () => whole, publish });
    await run(false);
    await run(true);
    await run(true);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('runs when the note of the last run is damaged, and makes its folder when there is none', async () => {
    const last = join(dir, 'new', 'last');
    const publish = vi.fn(async () => {});
    const now = () => at('2026-12-27T08:00:00Z');
    const run = () => readAndPublish({ repo: 'r', last, scheduled: true, now, read: async () => true, publish });
    await run();
    await writeFile(last, 'damaged');
    await run();
    expect(publish).toHaveBeenCalledTimes(2);
    expect(await readFile(last, 'utf8')).toBe('2026-12-27T08:00:00.000Z');
  });

  it('does not publish on a dry run, or when reading fails', async () => {
    const publish = vi.fn(async () => {});
    const base = { repo: 'r', last: join(dir, 'last'), scheduled: false, now: () => new Date(), publish };
    await readAndPublish({ ...base, dryRun: true, read: async () => true });
    await expect(
      readAndPublish({ ...base, read: () => Promise.reject(new Error('Only 1 of 12 stores')) }),
    ).rejects.toThrow('Only 1 of 12');
    expect(publish).not.toHaveBeenCalled();
    expect(existsSync(base.last)).toBe(false);
  });
});

describe('the daily schedule', () => {
  const repo = 'https://github.com/someone/prices.git';
  const setup = async () => {
    const from = join(dir, 'price-feed');
    await mkdir(from);
    for (const f of ['mac.ts', 'run.ts', 'run.test.ts', 'config.json']) await writeFile(join(from, f), f);
    const launchctl = vi.fn(async (..._args: string[]) => {});
    return { from, launchctl, home: join(dir, 'home'), node: '/path/to/node', uid: 501 };
  };

  it('installs its own copy of the job and loads it, and removes both', async () => {
    const o = await setup();
    const { app, plist } = await install(repo, o);
    expect(existsSync(join(app, 'run.ts'))).toBe(true);
    expect(existsSync(join(app, 'run.test.ts'))).toBe(false);
    expect(await readFile(plist, 'utf8')).toContain(`<string>${join(app, 'mac.ts').replace('&', '&amp;')}</string>`);
    expect(o.launchctl).toHaveBeenLastCalledWith('bootstrap', 'gui/501', plist);

    // Again, for a new version: replaced, not added to.
    await writeFile(join(app, 'old.ts'), 'x');
    await install(repo, o);
    expect(existsSync(join(app, 'old.ts'))).toBe(false);

    await uninstall(o);
    expect(o.launchctl).toHaveBeenLastCalledWith('bootout', `gui/501/${LABEL}`);
    expect(existsSync(plist) || existsSync(app)).toBe(false);
  });

  it('removes what is there when the schedule is not loaded', async () => {
    const o = await setup();
    o.launchctl.mockRejectedValue(new Error('No such process'));
    await expect(uninstall(o)).resolves.toBeUndefined();
  });

  it('takes only a plain https address, so no token can end up in the file', async () => {
    const o = await setup();
    for (const bad of ['', '--upload-pack=x', 'git@github.com:a/b.git', 'https://user:token@github.com/a/b.git'])
      await expect(install(bad, o)).rejects.toThrow('https://github.com/');
  });

  it('starts at login and three times a day, the later ones for a day that failed', () => {
    const xml = launchAgent({ node: '/n', script: '/a & b/mac.ts', repo, log: '/log' });
    expect(xml).toContain('/a &amp; b/mac.ts');
    expect(xml.match(/<key>Hour<\/key>/g)).toHaveLength(3);
    expect(xml).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(xml).toContain('<string>--scheduled</string>');
  });
});

describe('the GitHub job', () => {
  it("takes the Mac's file from the branch and name it is published under", async () => {
    const yml = await readFile('price-feed/publish-prices.yml', 'utf8');
    expect(yml).toContain(`ref: ${BRANCH}\n`);
    expect(yml).toContain(`--given laib=mac/${FILE}\n`);
    expect(yml).toContain('continue-on-error: true');
  });
});
