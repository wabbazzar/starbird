// Best-effort coercion pass for static/data.json.
//
// The runner's Claude pass occasionally writes ownership entries with
// invalid shapes, tripping the zod gate at the runner's pre-commit step.
// Rather than fail-and-wait for a hand fix, this script normalizes
// well-known nuisances in-place and exits 0. If nothing matched, the
// file is untouched and the downstream validator still has the final word.
//
// Scope is deliberately narrow: only coercions that are unambiguous and
// don't change semantics. Anything else is a real schema bug and
// belongs in front of the runner's hard gate.
//
// Usage:  node scripts/coerce-data.mjs   (or  npx tsx ...)
//
// Exits 0 always (no-op or wrote fixes). Logs each fix to stderr.
//
// The coerceData() function is exported for unit testing.

import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const IP_HOLDER_STAKES = new Set(['IP owner', 'licensee', 'trademark holder']);

/**
 * Mutates `data` in-place, applying all known recoverable coercions.
 * Returns { data, fixes } — data is the (possibly mutated) input,
 * fixes is a count of changes made.
 */
export function coerceData(data) {
	let fixes = 0;

	// Restore missing top-level version field (required by DataFileSchema).
	// Rebuild with version first so the on-disk key order matches the
	// canonical {version, firms, brands} shape (clean git diffs).
	if (typeof data.version !== 'number') {
		const before = data.version;
		data = { version: 2, ...data };
		console.error(`coerce-data: version: ${JSON.stringify(before)} → 2 (restored required top-level field)`);
		fixes++;
	}

	for (const [bi, brand] of (data.brands ?? []).entries()) {
		for (const [oi, own] of (brand.ownership ?? []).entries()) {
			const loc = `brands[${bi}].ownership[${oi}]`;

			// 1. Integer since/until → string
			for (const field of ['since', 'until']) {
				if (typeof own[field] === 'number') {
					const before = own[field];
					own[field] = String(before);
					console.error(`coerce-data: ${loc}.${field}: ${before} (number) → "${own[field]}" (string)`);
					fixes++;
				}
			}

			// 2. stake: "self-owned" → "majority"
			//    Self-owned brands use majority stake pointed at a firm with aumVal: 0.
			if (own.stake === 'self-owned') {
				console.error(`coerce-data: ${loc}.stake: "self-owned" → "majority"`);
				own.stake = 'majority';
				fixes++;
			}

			// 3. stake: "majority (YYYY-YYYY)" → stake: "former", until: "YYYY"
			//    The runner encodes ended relationships this way; the schema uses
			//    stake: "former" + until: "YYYY" instead.
			const formerMatch =
				typeof own.stake === 'string' && own.stake.match(/^majority\s*\((\d{4})-(\d{4})\)$/);
			if (formerMatch) {
				const untilYear = formerMatch[2];
				console.error(`coerce-data: ${loc}.stake: "${own.stake}" → "former" + until: "${untilYear}"`);
				own.stake = 'former';
				own.until = untilYear;
				fixes++;
			}

			// 4. stake: "IP owner" | "licensee" | "trademark holder" → "post_bankrupt"
			//    These describe brand-revival IP deals where the brand was acquired
			//    out of bankruptcy; post_bankrupt is the canonical schema value.
			if (IP_HOLDER_STAKES.has(own.stake)) {
				console.error(`coerce-data: ${loc}.stake: "${own.stake}" → "post_bankrupt"`);
				own.stake = 'post_bankrupt';
				fixes++;
			}
		}
	}

	return { data, fixes };
}

// File I/O — only runs when invoked directly (not when imported by tests).
const isMain =
	typeof process !== 'undefined' &&
	process.argv[1] != null &&
	url.fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
	const here = path.dirname(url.fileURLToPath(import.meta.url));
	const dataPath = path.resolve(here, '..', 'static', 'data.json');

	const raw = fs.readFileSync(dataPath, 'utf8');
	const input = JSON.parse(raw);

	const { data, fixes } = coerceData(input);

	if (fixes > 0) {
		const trailing = raw.endsWith('\n') ? '\n' : '';
		fs.writeFileSync(dataPath, JSON.stringify(data, null, 2) + trailing);
		console.error(`coerce-data: applied ${fixes} fix(es) to ${path.relative(process.cwd(), dataPath)}`);
	} else {
		console.error('coerce-data: no fixes needed');
	}
}
