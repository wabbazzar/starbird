// The runner's data gate, on a sed-rewritten copy of scripts/starbird-runner.sh
// against a local bare remote. claude/npx/notify/log_event and the comparator
// are stubs: no model, network, page or live-data access.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';

const ROOT = resolve(__dirname, '../..');
let base: string;
beforeAll(() => { base = mkdtempSync(join(tmpdir(), 'data-gate-')); });
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

const GIT_ENV = {
	GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
	GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
	GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0'
};
function git(cwd: string, ...args: string[]) {
	const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
	if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
	return r.stdout.trim();
}
function put(path: string, content: string, mode = 0o644) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	chmodSync(path, mode);
}
const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const lines = (p: string) => read(p).split('\n').filter(Boolean);

type Gate = { out?: string; rc?: number };
let n = 0;

function fixture(o: { notifyFails?: boolean } = {}) {
	const d = join(base, `f${++n}`);
	const [remote, seed, work, bin] = ['remote.git', 'seed', 'work', 'bin'].map((x) => join(d, x));
	mkdirSync(d, { recursive: true });
	git(d, 'init', '--bare', '-b', 'main', remote);
	git(d, 'init', '-b', 'main', seed);
	git(seed, 'config', 'commit.gpgsign', 'false');
	put(join(seed, '.gitignore'), 'tmp/\n.worktrees/\n');
	put(join(seed, 'static/data.json'), '{"v":0}\n');
	put(join(seed, 'static/blog.json'), '{}\n');
	put(join(seed, 'static/cards/.gitkeep'), '');
	put(join(seed, 'static/posts/.gitkeep'), '');
	put(join(seed, 'scripts/starbird-runner-prompt.md'), 'prompt\n');
	mkdirSync(join(seed, 'scripts/lib'), { recursive: true });
	copyFileSync(join(ROOT, 'scripts/lib/claude-preflight.sh'), join(seed, 'scripts/lib/claude-preflight.sh'));
	put(join(seed, 'scripts/update-strategy-scores.py'), 'pass\n');
	put(join(seed, 'scripts/pick-strategy.py'), 'print("stub_strategy")\n');
	put(join(seed, 'scripts/labels.py'), 'print("x")\n');
	put(join(seed, 'scripts/compute-run-metrics.py'),
		'import json\nprint(json.dumps({"new_entities":2,"new_firms":1,"new_brands":1}))\n');
	put(join(seed, 'scripts/append-blog-post.py'),
		'import sys\nsys.stdin.read()\nopen("static/blog.json","a").write("post\\n")\n');
	put(join(seed, 'scripts/generate-card-images.py'), 'pass\n');
	put(join(seed, 'scripts/coerce-data.mjs'), '// noop\n');
	put(join(seed, 'scripts/validate-data.mjs'), '// noop\n');
	const gateCalls = join(d, 'gate-calls');
	put(join(seed, 'scripts/publish-gates.py'), `import os, sys
open(${JSON.stringify(gateCalls)}, "a").write(" ".join(sys.argv[1:]) + "\\n")
sys.stdout.write(os.environ.get("GATE_OUT", ""))
sys.exit(int(os.environ.get("GATE_RC", "0")))
`);
	git(seed, 'add', '-A'); git(seed, 'commit', '-m', 'seed');
	git(seed, 'remote', 'add', 'origin', remote);
	git(seed, 'push', 'origin', 'main');
	git(d, 'clone', remote, work);
	git(work, 'config', 'commit.gpgsign', 'false');

	const [events, titles, bodies, models] = ['events', 'titles', 'bodies', 'models'].map((x) => join(d, x));
	put(join(bin, 'npx'), '#!/bin/bash\nexit 0\n', 0o755);
	put(join(bin, 'claude'), `#!/bin/bash
if [ "$1" = auth ]; then echo '{"loggedIn": true}'; exit 0; fi
for a in "$@"; do if [ "$a" = --dangerously-skip-permissions ]; then
  echo call >> "${models}"; printf '{"v":%s}\\n' "$RANDOM$RANDOM" > static/data.json
  echo '{}' > tmp/blog-draft.json
fi; done
echo '{"result":"stub","total_cost_usd":0.1,"usage":{}}'
`, 0o755);
	// land.sh stand-in: the fixture's bare remote has no PRs, so publish straight to it.
	put(join(bin, 'land.sh'), '#!/bin/bash\nexec git push\n', 0o755);
	put(join(bin, 'log_event.sh'), `#!/bin/bash\necho "$*" >> "${events}"\n`, 0o755);
	put(join(bin, 'notify.sh'), `#!/bin/bash\necho "$1" >> "${titles}"\necho "$2" >> "${bodies}"\nexit ${o.notifyFails ? 1 : 0}\n`, 0o755);
	const script = join(d, 'runner.sh');
	const src = readFileSync(join(ROOT, 'scripts/starbird-runner.sh'), 'utf8')
		.replace(/^STARBIRD_DIR=.*$/m, `STARBIRD_DIR="${work}"`)
		.replace(/^NOTIFY=.*$/m, `NOTIFY="${join(bin, 'notify.sh')}"`)
		.replace(/^LOG_EVENT=.*$/m, `LOG_EVENT="${join(bin, 'log_event.sh')}"`);
	writeFileSync(script, src);
	expect(src).toContain(`STARBIRD_DIR="${work}"`);
	expect(src).not.toMatch(/^(STARBIRD_DIR|NOTIFY|LOG_EVENT)="\/home\//m);

	return (gate: Gate = {}, mode = 'daily') => {
		for (const f of [events, titles, bodies]) rmSync(f, { force: true });
		const env: NodeJS.ProcessEnv = {
			...process.env, ...GIT_ENV, PATH: `${bin}:${process.env.PATH}`, LAND_CMD: join(bin, 'land.sh'),
			CLAUDE_BIN: join(bin, 'claude'), FORCE_STRATEGY: 'stub_strategy', TARGET_PAIRS: '1',
			GATE_OUT: gate.out ?? '', GATE_RC: String(gate.rc ?? 0)
		};
		delete env.QUARTET_NOTIFY_CMD;
		const r = spawnSync('bash', [script, mode], { cwd: d, encoding: 'utf8', env, timeout: 90000 });
		const marker = join(work, 'tmp/runner-blocked/PENDING');
		return {
			status: r.status, work,
			jobEnds: lines(events).filter((l) => l.includes(' job.end ')),
			titles: lines(titles), body: read(bodies),
			log: read(join(work, 'tmp/starbird-runner-last-run.log')),
			localHead: git(work, 'rev-parse', 'HEAD'), remoteHead: git(remote, 'rev-parse', 'main'),
			dirty: git(work, 'status', '--porcelain', 'static/data.json') !== '',
			blog: read(join(work, 'static/blog.json')),
			archive: existsSync(marker) ? read(marker).trim() : '',
			modelCalls: lines(models).length,
			gateCalls: lines(gateCalls).length
		};
	};
}

const BLOCK: Gate = { rc: 1, out: 'BLOCK: cohortDrift spread\nBLOCKED_CHECKS=cohortDrift\n' };

describe('runner data gates', () => {
	it('a blocked run publishes nothing, reports once and archives the diff', () => {
		const run = fixture();
		const seedHead = git(join(base, `f${n}`, 'work'), 'rev-parse', 'HEAD');
		const r = run(BLOCK);
		expect(r.status, r.log).toBe(1);
		expect(r.localHead).toBe(seedHead);
		expect(r.remoteHead).toBe(seedHead);
		expect(r.blog).toBe('{}\n');
		expect(r.dirty).toBe(true);
		expect(r.jobEnds).toHaveLength(1);
		expect(r.jobEnds[0]).toMatch(/status=fail .*reason=data_gate check=cohortDrift/);
		expect(r.titles).toHaveLength(1);
		expect(r.body).toContain(r.archive);
		expect(r.body).toContain('git checkout -- static/data.json');
		for (const f of ['data.json', 'data.patch', 'gates.txt', 'blog-draft.json']) {
			expect(existsSync(join(r.archive, f)), f).toBe(true);
		}
		expect(read(join(r.archive, 'gates.txt'))).toContain('BLOCKED_CHECKS=cohortDrift');
	});

	it('a comparator that crashes silently is a gate_error', () => {
		const r = fixture()({ rc: 1 });
		expect(r.status).toBe(1);
		expect(r.jobEnds).toHaveLength(1);
		expect(r.jobEnds[0]).toMatch(/reason=data_gate check=gate_error/);
		expect(r.remoteHead).toBe(r.localHead);
		expect(r.dirty).toBe(true);
	});

	it('a failing notifier changes nothing', () => {
		const r = fixture({ notifyFails: true })(BLOCK);
		expect(r.status).toBe(1);
		expect(r.jobEnds).toHaveLength(1);
		expect(r.jobEnds[0]).toMatch(/reason=data_gate/);
	});

	it('stalls before research until the diff is cleared, then publishes', () => {
		const run = fixture();
		const first = run(BLOCK);
		const stalled = run();
		expect(stalled.status).toBe(1);
		expect(stalled.jobEnds).toHaveLength(1);
		expect(stalled.jobEnds[0]).toMatch(/status=fail .*reason=blocked_data_pending/);
		expect(stalled.titles).toHaveLength(1);
		expect(stalled.body).toContain(first.archive);
		expect(stalled.modelCalls).toBe(1);
		git(stalled.work, 'checkout', '--', 'static/data.json');
		const after = run();
		expect(after.status, after.log).toBe(0);
		expect(after.archive).toBe('');
		expect(existsSync(first.archive)).toBe(true);
		expect(after.modelCalls).toBe(2);
		expect(after.jobEnds[0]).toMatch(/status=ok/);
		expect(after.remoteHead).toBe(after.localHead);
		expect(after.remoteHead).not.toBe(first.remoteHead);
	});

	it('pre-existing warnings publish and are counted in the summary', () => {
		const r = fixture()({ out: 'WARN pre-existing: strayKeys a\nWARN pre-existing: scopeRole b\n' });
		expect(r.status).toBe(0);
		expect(r.remoteHead).toBe(r.localHead);
		expect(r.body).toContain('Gate warnings (pre-existing): 2');
	});

	it('dry run does not invoke the comparator', () => {
		const r = fixture()(BLOCK, 'dry-run');
		expect(r.status).toBe(0);
		expect(r.gateCalls).toBe(0);
	});
});
