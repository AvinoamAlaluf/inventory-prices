import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Vitest compiles TypeScript fully; Node, which runs the job in Actions, only strips types and
// refuses anything else (enums, parameter properties…). Load every module the Node way.
describe('the job under plain Node', () => {
  it('loads without TypeScript Node cannot strip', () => {
    const files = ['run.ts', 'mac.ts'].map((f) => resolve('price-feed', f));
    const out = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', `for (const f of ${JSON.stringify(files)}) await import(f); console.log('ok')`],
      {
        encoding: 'utf8',
      },
    );
    expect(out.trim()).toBe('ok');
  });
});
