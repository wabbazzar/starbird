import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// The medic live-data probe pipes the deployed data.json into
// `validate-data.mjs --from-stdin`. The flag was ignored, so the probe
// validated the local checkout and could never fail on bad live data.
const run = (args: string[], input?: string) =>
	spawnSync(
		resolve('node_modules/.bin/tsx'),
		['scripts/validate-data.mjs', ...args],
		{ input, encoding: 'utf-8' }
	);

describe('validate-data.mjs --from-stdin', { timeout: 30_000 }, () => {
	const good = readFileSync(resolve('static/data.json'), 'utf-8');

	it('accepts a valid document on stdin', () => {
		const r = run(['--from-stdin'], good);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/schema OK/);
	});

	it('rejects a schema-invalid document on stdin', () => {
		const r = run(['--from-stdin'], '{"junk":1}');
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/schema FAILED/);
	});

	it('rejects non-JSON on stdin (e.g. an HTML error page)', () => {
		const r = run(['--from-stdin'], '<!doctype html>');
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/not valid JSON/);
	});

	it('still validates static/data.json without the flag', () => {
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/schema OK/);
	});
});
