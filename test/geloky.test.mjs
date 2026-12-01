// node --test test/*.test.mjs : the Actor's work against a fake Geloky API, without the Apify SDK or the network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CALL_LIMIT, FREE_PLAN_LIMIT, GelokyError, MAX_LOCATIONS, readLocation, readPlace, readSettings, run, toRow } from '../src/geloky.js';

const KNOWN = {
    '875 N Michigan Ave, Chicago, IL': [41.8988, -87.623],
    '1060 W Addison St, Chicago, IL': [41.9474, -87.6564],
    '233 S Wacker Dr, Chicago, IL': [41.8787, -87.6359],
};

/**
 * A fake nearest-location API: finds the addresses it knows, matches each customer to the nearest location in a
 * straight line, counts lookups like ApifyController (each different address found, and per customer matched 1 a
 * location compared by road, 3 at most, or 1 in a straight line), and records the calls.
 */
function fakeApi({ status = [], busy = [] } = {}) {
    const calls = [];
    const fetchImpl = async (url, options) => {
        const body = JSON.parse(options.body);
        calls.push({ url, method: options.method, body, secret: options.headers['X-Geloky-Apify-Secret'] });
        const code = status.length ? status.shift() : 200;
        if (code !== 200) {
            return { ok: false, status: code, headers: new Headers(), json: async () => ({}) };
        }
        const found = new Set();
        const locate = (text) => {
            const point = /^(-?[\d.]+),(-?[\d.]+)$/.exec(text);
            if (point) {
                return [Number(point[1]), Number(point[2])];
            }
            if (KNOWN[text]) {
                found.add(text);
                return KNOWN[text];
            }
            return null;
        };
        const locations = body.locations.map((l) => (l.address !== undefined ? { ...l, at: locate(l.address) } : { ...l, at: [l.latitude, l.longitude] }));
        const placed = locations.filter((l) => l.at);
        if (!placed.length) {
            return { ok: true, status: 200, headers: new Headers(), json: async () => ({ code: 'ERROR', message: `None of the ${locations.length} locations was found.` }) };
        }
        const direct = body.vehicle === 'direct';
        let lookups = 0;
        const results = body.customers.map((text) => {
            const at = locate(text);
            if (!at) {
                return { input: text, found: false, latitude: null, longitude: null, nearest: null, by_road: false };
            }
            let best = null;
            locations.forEach((l, index) => {
                if (l.at) {
                    const d = Math.hypot(l.at[0] - at[0], l.at[1] - at[1]) * 69;
                    if (!best || d < best.d) {
                        best = { index, d, l };
                    }
                }
            });
            const road = !direct && !busy.includes(text);
            lookups += road ? Math.min(3, placed.length) : 1;
            return {
                input: text,
                found: true,
                latitude: at[0],
                longitude: at[1],
                ...(KNOWN[text] ? { address: `Found: ${text}` } : {}),
                nearest: { index: best.index, name: best.l.name, latitude: best.l.at[0], longitude: best.l.at[1] },
                straight_line: Math.round(best.d * 100) / 100,
                road_distance: road ? Math.round(best.d * 130) / 100 : null,
                travel_time: road ? 5 : null,
                by_road: road,
                ...(!direct && !road ? { reason: 'unavailable' } : {}),
            };
        });
        lookups += found.size;
        const sent = locations.map((l, index) => (l.address !== undefined
            ? { index, input: l.address, found: Boolean(l.at), latitude: l.at ? l.at[0] : null, longitude: l.at ? l.at[1] : null, address: l.at ? `Found: ${l.address}` : null }
            : null)).filter(Boolean);
        return {
            ok: true,
            status: 200,
            headers: new Headers(lookups ? { 'X-Geloky-Lookups': String(lookups) } : {}),
            json: async () => ({ results, location_addresses: sent, units: body.units, lookups }),
        };
    };
    return { calls, fetchImpl };
}

function harness({ input, freePlan = false, limit = Infinity, api = fakeApi(), secret = 's3cret' }) {
    const pushed = [];
    const charges = [];
    const warnings = [];
    let left = limit;
    const promise = run({
        input,
        secret,
        freePlan,
        charge: async (count) => {
            charges.push(count);
            left -= count;
            return { eventChargeLimitReached: left <= 0 };
        },
        chargeableLookups: () => left,
        pushData: async (rows) => { pushed.push(...rows); },
        log: { info: () => {}, warning: (m) => warnings.push(m) },
        fetchImpl: api.fetchImpl,
        base: 'https://example.test/api/apify',
        sleep: async () => {},
    });
    return { promise, pushed, charges, warnings, api };
}

const stores = ['Loop | 41.8827,-87.6233', 'Lincoln Park | 41.9214,-87.6513', 'Hyde Park | 41.7943,-87.5907', 'Magnificent Mile | 875 N Michigan Ave, Chicago, IL'];
const settings = readSettings({});

test('readPlace and readLocation: points, addresses, names before |, and two numbers that are no point', () => {
    assert.deepEqual(readPlace('41.8789, -87.6359'), { kind: 'point', query: '41.8789,-87.6359', latitude: 41.8789, longitude: -87.6359 });
    assert.deepEqual(readPlace('1060 W Addison St, Chicago, IL'), { kind: 'address', query: '1060 W Addison St, Chicago, IL' });
    assert.equal(readPlace('95,200').kind, 'bad');
    assert.deepEqual(readLocation('Loop | 41.8827,-87.6233'), { name: 'Loop', place: '41.8827,-87.6233', kind: 'point', query: '41.8827,-87.6233', latitude: 41.8827, longitude: -87.6233 });
    const unnamed = readLocation('875 N Michigan Ave, Chicago, IL');
    assert.equal(unnamed.name, '875 N Michigan Ave, Chicago, IL', 'a location without a name is named by its place');
    assert.equal(unnamed.kind, 'address');
    assert.equal(readLocation(' | 41.8827,-87.6233').name, '41.8827,-87.6233');
});

test('readSettings: car, fastest and miles by default; walk and straight; no trucks', () => {
    assert.deepEqual(settings, { mode: 'car', vehicle: 'auto', route: 'fastest', priority: 'fast', units: 'mi', apiUnits: 'ml' });
    assert.equal(readSettings({ travelMode: 'walk' }).vehicle, 'walk');
    assert.deepEqual(readSettings({ travelMode: 'straight', route: 'shortest', units: 'km' }),
        { mode: 'straight', vehicle: 'direct', route: 'shortest', priority: 'short', units: 'km', apiUnits: 'km' });
    assert.throws(() => readSettings({ travelMode: 'truck' }), GelokyError);
    assert.throws(() => readSettings({ route: 'scenic' }), GelokyError);
});

test('toRow: by road, in a straight line, routing busy, not found, no place', () => {
    const sent = [{ name: 'Loop', place: '41.8827,-87.6233' }, { name: 'Magnificent Mile', place: '875 N Michigan Ave', found: '875 N Michigan Ave, Chicago, Illinois, 60611' }];
    const result = { found: true, latitude: 41.9, longitude: -87.6, address: 'Found X', nearest: { index: 1, latitude: 41.8988, longitude: -87.623 }, straight_line: 0.8, road_distance: 1.1, travel_time: 6.5, by_road: true };
    const row = toRow('X', { kind: 'address' }, result, sent, settings);
    assert.deepEqual([row.nearest, row.nearest_place, row.distance, row.minutes, row.by_road, row.address], ['Magnificent Mile', '875 N Michigan Ave, Chicago, Illinois, 60611', 1.1, 6.5, true, 'Found X']);
    assert.equal('note' in row, false);
    const straight = toRow('1,1', { kind: 'point', query: '1,1' }, { ...result, nearest: { index: 0, latitude: 41.88, longitude: -87.62 }, road_distance: null, travel_time: null, by_road: false }, sent, readSettings({ travelMode: 'straight' }));
    assert.deepEqual([straight.nearest, straight.nearest_place, straight.distance, straight.minutes, straight.route, straight.address, 'note' in straight], ['Loop', '41.8827,-87.6233', 0.8, null, null, '1,1', false], 'a point is found as itself');
    const busy = toRow('1,1', { kind: 'point' }, { ...result, road_distance: null, travel_time: null, by_road: false, reason: 'unavailable' }, sent, settings);
    assert.match(busy.note, /routing was busy/);
    assert.match(toRow('1,1', { kind: 'point' }, { ...result, by_road: false, road_distance: null, reason: 'no_road' }, sent, settings).note, /no road leads there/);
    assert.deepEqual(toRow('Nowhere', { kind: 'address' }, { found: false }, sent, settings), { input: 'Nowhere', found: false, error: 'This place was not found.' });
    assert.match(toRow('95,200', { kind: 'bad' }, null, sent, settings).error, /Not a point/);
});

test('run: the first call sends the location addresses, later ones their points; rows in order; charges what was counted', async () => {
    const customers = ['1060 W Addison St, Chicago, IL', '95,200', ...Array.from({ length: 59 }, (_, i) => `41.${8000 + i},-87.6359`)];
    const h = harness({ input: { customers, locations: stores } });
    const result = await h.promise;
    assert.equal(h.api.calls.length, 2, '60 customers: 50 and 10');
    const [first, second] = h.api.calls;
    assert.equal(first.secret, 's3cret');
    assert.equal(first.method, 'POST');
    assert.equal(first.url, 'https://example.test/api/apify/nearest-location');
    assert.equal(first.body.customers.length, CALL_LIMIT);
    assert.deepEqual(first.body.locations[3], { name: 'Magnificent Mile', address: '875 N Michigan Ave, Chicago, IL' });
    assert.deepEqual(first.body.locations[0], { name: 'Loop', latitude: 41.8827, longitude: -87.6233 });
    assert.deepEqual(second.body.locations[3], { name: 'Magnificent Mile', latitude: 41.8988, longitude: -87.623 }, 'found once, sent as its point after that');
    assert.deepEqual([first.body.vehicle, first.body.priority, first.body.units], ['auto', 'fast', 'ml']);
    // first call: 2 addresses found (a customer and a location) + 50 customers by road x 3; second: 10 x 3
    assert.deepEqual(h.charges, [2 + 150, 30]);
    assert.equal(h.pushed.length, 61);
    assert.equal(h.pushed[0].nearest, 'Lincoln Park');
    assert.equal(h.pushed[0].address, 'Found: 1060 W Addison St, Chicago, IL');
    assert.equal(h.pushed[1].found, false, 'the line that is no place keeps its place in the order');
    assert.deepEqual([result.customers, result.matched, result.lookups], [61, 60, 182]);
});

test('run: a location not found is left out after the first call; one with no location found at all stops the run', async () => {
    let h = harness({ input: { customers: Array.from({ length: 51 }, () => '41.8789,-87.6359'), locations: ['Loop | 41.8827,-87.6233', 'Lost | 1 Nowhere Rd, Atlantis'] } });
    await h.promise;
    assert.equal(h.api.calls[1].body.locations.length, 1);
    assert.match(h.warnings.join(' '), /1 location\(s\) were not found/);
    assert.equal(h.pushed[0].nearest, 'Loop');

    h = harness({ input: { customers: ['41.8789,-87.6359'], locations: ['Lost | 1 Nowhere Rd, Atlantis'] } });
    await assert.rejects(h.promise, /None of the 1 locations was found/);
    assert.deepEqual(h.charges, []);
});

test('run: in a straight line each customer counts 1; a customer not found counts nothing; busy routing is noted', async () => {
    let h = harness({ input: { customers: ['41.8789,-87.6359', 'Nowhere 0'], locations: stores.slice(0, 3), travelMode: 'straight', units: 'km' } });
    await h.promise;
    assert.deepEqual(h.charges, [1]);
    assert.equal(h.api.calls[0].body.vehicle, 'direct');
    assert.equal(h.api.calls[0].body.units, 'km');
    assert.equal(h.pushed[0].minutes, null);
    assert.equal(h.pushed[1].found, false);

    h = harness({ input: { customers: ['41.8789,-87.6359'], locations: stores.slice(0, 3) }, api: fakeApi({ busy: ['41.8789,-87.6359'] }) });
    await h.promise;
    assert.deepEqual(h.charges, [1]);
    assert.match(h.pushed[0].note, /routing was busy/);
});

test('run: Apify\'s free plan matches the first 100 customers and says so', async () => {
    const h = harness({ input: { customers: Array.from({ length: 130 }, () => '41.8789,-87.6359'), locations: stores.slice(0, 3) }, freePlan: true });
    const result = await h.promise;
    assert.equal(h.api.calls.flatMap((c) => c.body.customers).length, FREE_PLAN_LIMIT);
    assert.match(result.stopped, /free plan/);
});

test('run: the maximum cost per run stops it before customers it can\'t pay, counting the location addresses first', async () => {
    const h = harness({ input: { customers: ['41.8789,-87.6359', '41.9,-87.63', '41.91,-87.64'], locations: stores }, limit: 5 });
    const result = await h.promise;
    assert.deepEqual(h.api.calls[0].body.customers, ['41.8789,-87.6359'], 'the location address (1) and one customer by road (3) fit in 5');
    assert.deepEqual(h.charges, [4]);
    assert.match(result.stopped, /maximum cost/);
});

test('run: input problems fail before any call', async () => {
    await assert.rejects(harness({ input: { customers: [], locations: stores } }).promise, /at least one customer/);
    await assert.rejects(harness({ input: { customers: ['1,1'], locations: [] } }).promise, /at least one location/);
    await assert.rejects(harness({ input: { customers: ['1,1'], locations: Array.from({ length: MAX_LOCATIONS + 1 }, (_, i) => `${i % 80},1`) } }).promise, /up to 500 locations/);
    await assert.rejects(harness({ input: { customers: ['1,1'], locations: ['95,200'] } }).promise, /None of the locations is a place/);
    await assert.rejects(harness({ input: { customers: ['1,1'], locations: stores, travelMode: 'truck' } }).promise, /travel mode/);
    await assert.rejects(harness({ input: { customers: ['1,1'], locations: stores }, secret: '' }).promise, /GELOKY_APIFY_SECRET/);
});

test('run: a refused secret and a server that keeps failing stop the run, charging nothing', async () => {
    let h = harness({ input: { customers: ['41.8789,-87.6359'], locations: stores.slice(0, 3) }, api: fakeApi({ status: [403] }) });
    await assert.rejects(h.promise, /secret is missing or wrong/);
    h = harness({ input: { customers: ['41.8789,-87.6359'], locations: stores.slice(0, 3) }, api: fakeApi({ status: [502, 502, 502, 502] }) });
    await assert.rejects(h.promise, /Tried 4 times/);
    assert.deepEqual(h.charges, []);
    h = harness({ input: { customers: ['41.8789,-87.6359'], locations: stores.slice(0, 3) }, api: fakeApi({ status: [502, 200] }) });
    const result = await h.promise;
    assert.equal(result.lookups, 3, 'a second try that works is charged once');
});
