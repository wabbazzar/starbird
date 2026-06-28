import { describe, it, expect } from 'vitest';
import { coerceData } from '../../scripts/coerce-data.mjs';

function makeData(brands: unknown[]) {
	return { version: 2, firms: [], brands };
}

describe('coerceData — integer since/until', () => {
	it('converts numeric since to string', () => {
		const data = makeData([{ id: 'x', ownership: [{ firm: 'f', stake: 'majority', since: 2010 }] }]);
		const { fixes } = coerceData(data);
		expect(fixes).toBeGreaterThan(0);
		expect(data.brands[0].ownership[0].since).toBe('2010');
	});

	it('converts numeric until to string', () => {
		const data = makeData([{ id: 'x', ownership: [{ firm: 'f', stake: 'former', since: '2005', until: 2021 }] }]);
		const { fixes } = coerceData(data);
		expect(fixes).toBeGreaterThan(0);
		expect(data.brands[0].ownership[0].until).toBe('2021');
	});
});

describe('coerceData — stake: "self-owned" → "majority"', () => {
	it('replaces self-owned with majority', () => {
		const data = makeData([{ id: 'x', ownership: [{ firm: 'f', stake: 'self-owned', since: '2010' }] }]);
		const { fixes } = coerceData(data);
		expect(fixes).toBe(1);
		expect(data.brands[0].ownership[0].stake).toBe('majority');
	});
});

describe('coerceData — stake: "majority (YYYY-YYYY)" → former + until', () => {
	it('converts majority-range notation to former stake with until year', () => {
		const data = makeData([{ id: 'x', ownership: [{ firm: 'f', stake: 'majority (2010-2021)', since: '2010' }] }]);
		const { fixes } = coerceData(data);
		expect(fixes).toBe(1);
		expect(data.brands[0].ownership[0].stake).toBe('former');
		expect(data.brands[0].ownership[0].until).toBe('2021');
	});

	it('handles majority (YYYY-YYYY) with spaces', () => {
		const data = makeData([{ id: 'x', ownership: [{ firm: 'f', stake: 'majority (1998-2014)', since: '1998' }] }]);
		const { fixes } = coerceData(data);
		expect(fixes).toBe(1);
		expect(data.brands[0].ownership[0].stake).toBe('former');
		expect(data.brands[0].ownership[0].until).toBe('2014');
	});
});

describe('coerceData — IP-holder stakes → post_bankrupt', () => {
	it('converts "IP owner" to post_bankrupt', () => {
		const data = makeData([{ id: 'x', ownership: [{ firm: 'f', stake: 'IP owner', since: '2019' }] }]);
		const { fixes } = coerceData(data);
		expect(fixes).toBe(1);
		expect(data.brands[0].ownership[0].stake).toBe('post_bankrupt');
	});

	it('converts "licensee" to post_bankrupt', () => {
		const data = makeData([{ id: 'x', ownership: [{ firm: 'f', stake: 'licensee', since: '2020' }] }]);
		const { fixes } = coerceData(data);
		expect(fixes).toBe(1);
		expect(data.brands[0].ownership[0].stake).toBe('post_bankrupt');
	});

	it('converts "trademark holder" to post_bankrupt', () => {
		const data = makeData([{ id: 'x', ownership: [{ firm: 'f', stake: 'trademark holder', since: '2021' }] }]);
		const { fixes } = coerceData(data);
		expect(fixes).toBe(1);
		expect(data.brands[0].ownership[0].stake).toBe('post_bankrupt');
	});
});

describe('coerceData — restores missing version field', () => {
	it('adds version: 2 when absent', () => {
		const data = { firms: [], brands: [] } as unknown as ReturnType<typeof makeData>;
		const { fixes, data: out } = coerceData(data);
		expect(fixes).toBe(1);
		expect(out.version).toBe(2);
	});
});

describe('coerceData — no-op on clean data', () => {
	it('returns 0 fixes when data is already valid', () => {
		const data = makeData([
			{
				id: 'clean',
				ownership: [{ firm: 'f', stake: 'majority', since: '2010' }]
			}
		]);
		const { fixes } = coerceData(data);
		expect(fixes).toBe(0);
	});
});
