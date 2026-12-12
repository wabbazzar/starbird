// Gate scripts (--data flags) and the baseline comparator scripts/publish-gates.py,
// run for real against small synthetic datasets in a temp dir.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const TSX = join(ROOT, 'node_modules/.bin/tsx');
const run = (cmd: string, args: string[]) =>
	spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

describe('gate scripts without arguments', () => {
	it('dq-check keeps its success line', () => {
		const r = run(TSX, ['scripts/dq-check.mjs']);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain('data-quality OK');
	}, 30000);
	it('verify-harm-score keeps its success line', () => {
		const r = run('python3', ['scripts/verify-harm-score.py']);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain('harm score rubric OK: 6 buckets span 0-100');
	}, 30000);
});

/* eslint-disable @typescript-eslint/no-explicit-any */
type Data = { firms: any[]; brands: any[]; [k: string]: any };
let dir: string;
let n = 0;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'gates-')); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

function dataset(): Data {
	const real = JSON.parse(readFileSync(join(ROOT, 'static/data.json'), 'utf8'));
	const firm = real.firms.find((f: any) => f.harms?.length && f.evidence?.length);
	const brand = real.brands.find((b: any) => b.harms?.length && b.evidence?.length);
	const firms = ['2026-01', '2026-02'].flatMap((m, c) =>
		Array.from({ length: 10 }, (_, i) => ({
			...structuredClone(firm), id: `f_${c}_${i}`, addedAt: `${m}-01`, scope: 'single_company', harmScore: 60
		}))
	);
	const b = { ...structuredClone(brand), id: 'b1' };
	b.ownership = [{ ...b.ownership[0], firmId: firms[0].id }];
	return { ...real, firms, brands: [b] };
}
function write(d: Data | string) {
	const p = join(dir, `d${++n}.json`);
	writeFileSync(p, typeof d === 'string' ? d : JSON.stringify(d));
	return p;
}
function compare(base: Data, cand: Data | string) {
	const r = run('python3', ['scripts/publish-gates.py', '--baseline', write(base), '--candidate', write(cand)]);
	const lines = r.stdout.split('\n');
	return {
		status: r.status,
		out: r.stdout + r.stderr,
		checks: lines.find((l) => l.startsWith('BLOCKED_CHECKS='))?.slice(15).split(',') ?? [],
		block: lines.filter((l) => l.startsWith('BLOCK: ')),
		warn: lines.filter((l) => l.startsWith('WARN pre-existing: '))
	};
}

const cases: [string, (d: Data) => void][] = [
	['harmScore.unmapped', (d) => { d.firms[1].harmScore = 101; }],
	['harmScore.missingScope', (d) => { delete d.firms[1].scope; }],
	['harmScore.missingRole', (d) => { delete d.firms[1].role; }],
	['harmScore.badEnum', (d) => { d.firms[1].scope = 'galactic'; }],
	['harmScore.outOfBand', (d) => { d.firms[1].scope = 'narrow'; d.firms[1].harmScore = 90; }],
	['schema', (d) => { d.firms[1].name = 7; }],
	['strayKeys', (d) => { d.firms[1].zzStray = 1; }],
	['fkDangling', (d) => { d.brands[0].ownership[0].firmId = 'nobody'; }],
	['evidenceLinkage', (d) => { d.firms[1].evidence = []; }],
	['scopeRole', (d) => { delete d.firms[1].role; }]
];

describe('publish-gates.py', () => {
	it('passes identical clean data', () => {
		const r = compare(dataset(), dataset());
		expect(r.status, r.out).toBe(0);
		expect(r.warn).toEqual([]);
	}, 30000);

	it.each(cases)('%s: new blocks, pre-existing warns', (check, breakIt) => {
		const bad = dataset();
		breakIt(bad);
		const fresh = compare(dataset(), bad);
		expect(fresh.status, fresh.out).toBe(1);
		expect(fresh.checks).toContain(check);
		const old = compare(bad, bad);
		// D4: schema issues are absolute. Faults the schema also rejects still
		// block, but only as `schema`; the named check is downgraded to a WARN.
		const schemaToo = ['schema', 'harmScore.unmapped', 'harmScore.badEnum', 'fkDangling'].includes(check);
		expect(old.status, old.out).toBe(schemaToo ? 1 : 0);
		expect(old.checks).toEqual(schemaToo ? ['schema'] : []);
		if (check !== 'schema') expect(old.warn.some((l) => l.includes(check))).toBe(true);
	}, 30000);

	it('one old plus one new names only the new one', () => {
		const base = dataset();
		base.firms[1].zzOld = 1;
		const cand = structuredClone(base);
		cand.firms[2].zzNew = 1;
		const r = compare(base, cand);
		expect(r.status, r.out).toBe(1);
		expect(r.block).toHaveLength(1);
		expect(r.block[0]).toContain('zzNew');
		expect(r.warn).toEqual(['WARN pre-existing: strayKeys firm:f_0_1']);
	}, 30000);

	const drift = (d: Data, score: number) => {
		for (const f of d.firms.slice(10)) f.harmScore = score;
		return d;
	};
	it('introduced cohort drift blocks', () => {
		const r = compare(dataset(), drift(dataset(), 25));
		expect(r.status, r.out).toBe(1);
		expect(r.checks).toEqual(['cohortDrift']);
	}, 30000);
	it('already-failing drift that widens only warns, with both spreads', () => {
		const r = compare(drift(dataset(), 45), drift(dataset(), 25));
		expect(r.status, r.out).toBe(0);
		expect(r.warn.join()).toMatch(/cohortDrift.*15.*35/);
	}, 30000);

	it('unparsable candidate is a gate error', () => {
		const r = compare(dataset(), '{nope');
		expect(r.status, r.out).toBe(2);
		expect(r.checks).toEqual(['gate_error']);
	}, 30000);
});
