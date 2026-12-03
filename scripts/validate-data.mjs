// Pre-commit data.json gate for the runner.
// Exits 0 on success, 1 with a human-readable issue list on failure.
// Used by scripts/starbird-runner.sh between Claude's edit pass and
// `git commit`, so schema-invalid output never reaches main.
// With --from-stdin it validates the piped document instead (medic's
// live-data probe).
import { readFileSync } from 'node:fs';
import { text } from 'node:stream/consumers';
import { DataFileSchema } from '../src/lib/schema.ts';

const raw = process.argv.includes('--from-stdin')
	? await text(process.stdin)
	: readFileSync(new URL('../static/data.json', import.meta.url), 'utf-8');

let data;
try {
	data = JSON.parse(raw);
} catch (err) {
	console.error(`schema FAILED — input is not valid JSON: ${err.message}`);
	process.exit(1);
}

const result = DataFileSchema.safeParse(data);
if (result.success) {
	console.log(
		`schema OK — ${result.data.brands.length} brands, ${result.data.firms.length} firms`
	);
	process.exit(0);
}

console.error(`schema FAILED — ${result.error.issues.length} issue(s):`);
for (const issue of result.error.issues) {
	console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
}
process.exit(1);
