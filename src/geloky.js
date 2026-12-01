// The Actor's work, apart from the Apify SDK so it can be tested with plain Node (test/geloky.test.mjs).
// It calls the Geloky API behind this Actor (modules/api/controllers/ApifyController.php in Geloky's code), which
// matches each customer to the nearest of the locations: every location in a straight line, then the 3 closest by
// road. The API counts what it looked up in the X-Geloky-Lookups header: each different address found, and per
// customer matched 1 a road distance compared or 1 in a straight line. The Actor charges that many "lookup" events.
// A location given as an address is found once, on the first call, and sent as its point after that.

export const API_BASE = 'https://geloky.com/api/apify';
/** customers in one call, as the API takes them */
export const CALL_LIMIT = 50;
/** locations in one call, as the API takes them */
export const MAX_LOCATIONS = 500;
/** a longer line is no address; the API reads 500 characters at most anyway */
export const MAX_ITEM_CHARS = 500;
/** customers one run matches for a user on Apify's free plan, as Geloky's own free plan */
export const FREE_PLAN_LIMIT = 100;
/** locations compared by road for each customer */
export const ROAD_COMPARED = 3;
/** the pay-per-event event: one address found, one road distance compared, or one straight-line match */
export const EVENT = 'lookup';

/** the travel modes, as the API names them */
export const MODES = { car: 'auto', walk: 'walk', straight: 'direct' };

// two numbers, as the API reads a point: latitude first, then longitude, apart by a comma or a space
const POINT = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*(?:,\s*|\s+)(-?\d{1,3}(?:\.\d+)?)\s*$/;

/** The input's list without blank lines, each line trimmed and cut to MAX_ITEM_CHARS. */
export function cleanList(list) {
    return (Array.isArray(list) ? list : [])
        .map((item) => String(item ?? '').trim().slice(0, MAX_ITEM_CHARS))
        .filter((item) => item !== '');
}

/**
 * What a place is, as the API will read it: a point (latitude,longitude) or an address. Two numbers that can't be a
 * point on Earth are no place at all: the API would refuse the whole call, so they are answered at once, free.
 *
 * @returns {{kind: 'point'|'address'|'bad', query: string|null, latitude?: number, longitude?: number}}
 */
export function readPlace(text) {
    const value = String(text).trim();
    const match = POINT.exec(value);
    if (match) {
        const latitude = Number(match[1]);
        const longitude = Number(match[2]);
        if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
            return { kind: 'bad', query: null };
        }
        return { kind: 'point', query: `${match[1]},${match[2]}`, latitude, longitude };
    }
    return { kind: 'address', query: value };
}

/**
 * One line of the locations: "name | place", or the place alone, which then names it.
 *
 * @returns {{name: string, place: string, kind: 'point'|'address'|'bad', query: string|null}}
 */
export function readLocation(line) {
    const text = String(line);
    const bar = text.indexOf('|');
    const place = (bar >= 0 ? text.slice(bar + 1) : text).trim();
    const name = (bar >= 0 ? text.slice(0, bar).trim() : '') || place;
    return { name: name.slice(0, 200), place, ...readPlace(place) };
}

/** A problem with the input or a call the API refused: the run stops, and nothing is charged for it. */
export class GelokyError extends Error {}

/**
 * How the customers are matched, as the API takes it.
 *
 * @returns {{mode: string, vehicle: string, route: 'fastest'|'shortest', priority: 'fast'|'short', units: 'mi'|'km', apiUnits: 'ml'|'km'}}
 */
export function readSettings(input) {
    const mode = input?.travelMode ?? 'car';
    if (!Object.hasOwn(MODES, mode)) {
        throw new GelokyError('The travel mode must be car, walk or straight.');
    }
    const route = input?.route ?? 'fastest';
    if (route !== 'fastest' && route !== 'shortest') {
        throw new GelokyError('The route must be fastest or shortest.');
    }
    const units = String(input?.units ?? 'mi').toLowerCase() === 'km' ? 'km' : 'mi';
    return { mode, vehicle: MODES[mode], route, priority: route === 'shortest' ? 'short' : 'fast', units, apiUnits: units === 'km' ? 'km' : 'ml' };
}

/** A location as the API takes it: its point once known, else its address; named either way. */
function toSend(location) {
    if (location.latitude !== undefined && location.latitude !== null) {
        return { name: location.name, latitude: location.latitude, longitude: location.longitude };
    }
    return { name: location.name, address: location.query };
}

/**
 * Matches one call's customers.
 *
 * @returns {Promise<{answer: object, lookups: number}>} the API's answer (results in the customers' order, and the
 *     locations sent as addresses with the points found) and what it counted
 */
export async function match({ customers, locations, settings, secret, fetchImpl = fetch, base = API_BASE, sleep = wait, tries = 4 }) {
    const body = JSON.stringify({
        customers, locations: locations.map(toSend), vehicle: settings.vehicle, priority: settings.priority, units: settings.apiUnits,
    });
    let problem = '';
    for (let attempt = 1; attempt <= tries; attempt++) {
        let response;
        try {
            response = await fetchImpl(`${base}/nearest-location`, {
                method: 'POST',
                headers: { 'X-Geloky-Apify-Secret': secret, Accept: 'application/json', 'Content-Type': 'application/json' },
                body,
            });
        } catch (error) {
            problem = `Geloky could not be reached: ${error.message}`;
            response = null;
        }
        if (response && response.status === 403) {
            throw new GelokyError('Geloky refused the Actor\'s calls. Its secret is missing or wrong; please tell hello@geloky.com.');
        }
        if (response && response.ok) {
            const answer = await response.json();
            if (!answer || !Array.isArray(answer.results) || answer.results.length !== customers.length) {
                throw new GelokyError(`Geloky answered: ${answer && answer.message ? answer.message : JSON.stringify(answer).slice(0, 300)}`);
            }
            return { answer, lookups: Number.parseInt(response.headers.get('x-geloky-lookups') ?? '0', 10) || 0 };
        }
        if (response) {
            problem = `Geloky answered HTTP ${response.status}.`;
        }
        if (attempt < tries) {
            await sleep(1000 * 3 ** (attempt - 1));
        }
    }
    throw new GelokyError(`${problem} Tried ${tries} times; nothing was charged for these customers.`);
}

const numberOf = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

/**
 * The output row for one customer.
 *
 * @param {string} input the line as given
 * @param {{kind: string}} customer from readPlace()
 * @param {object|null} result the API's result for it, null for a line that is no place
 * @param {object[]} sent the locations as sent in its call, with name, place and the address found
 * @param {object} settings from readSettings()
 * @returns {object}
 */
export function toRow(input, customer, result, sent, settings) {
    if (!result) {
        return { input, found: false, error: 'Not a point: write it as latitude,longitude, like 41.8789,-87.6359.' };
    }
    if (!result.found) {
        return { input, found: false, error: 'This place was not found.' };
    }
    const at = result.nearest ? sent[result.nearest.index] : null;
    if (!at) {
        return { input, found: true, address: result.address ?? customer.query, latitude: result.latitude, longitude: result.longitude, error: 'No location was matched.' };
    }
    // found as: the address found, or the point as given (a missing value shows as "undefined" in Apify's table)
    const row = { input, found: true, address: customer.kind === 'address' ? result.address : customer.query };
    Object.assign(row, {
        latitude: result.latitude,
        longitude: result.longitude,
        nearest: at.name,
        nearest_place: at.found || at.place,
        nearest_latitude: numberOf(result.nearest.latitude),
        nearest_longitude: numberOf(result.nearest.longitude),
        distance: result.by_road ? numberOf(result.road_distance) : numberOf(result.straight_line),
        minutes: result.by_road ? numberOf(result.travel_time) : null,
        straight_line: numberOf(result.straight_line),
        by_road: Boolean(result.by_road),
        units: settings.units,
        mode: settings.mode,
        route: settings.mode === 'straight' ? null : settings.route,
    });
    if (settings.mode !== 'straight' && !result.by_road) {
        row.note = result.reason === 'no_road'
            ? 'Matched in a straight line: no road leads there.'
            : 'Matched in a straight line: routing was busy, so it was not measured by road.';
    }
    return row;
}

/**
 * The whole run.
 *
 * @param {object} o
 * @param {object} o.input the Actor's input: customers, locations, travelMode, route, units
 * @param {string} o.secret GELOKY_APIFY_SECRET
 * @param {boolean} o.freePlan the user is on Apify's free plan
 * @param {(count: number) => Promise<{eventChargeLimitReached: boolean}>} o.charge charges `count` lookups
 * @param {() => number} o.chargeableLookups how many more lookups the user's spending limit allows
 * @param {(rows: object[]) => Promise<void>} o.pushData
 * @param {{info: Function, warning: Function}} o.log
 * @returns {Promise<{customers: number, matched: number, rows: number, lookups: number, stopped: string}>}
 */
export async function run({ input, secret, freePlan, charge, chargeableLookups, pushData, log, fetchImpl = fetch, base = API_BASE, sleep = wait }) {
    const lines = cleanList(input && input.customers);
    if (!lines.length) {
        throw new GelokyError('Add at least one customer to the input: an address or a point.');
    }
    const locationLines = cleanList(input && input.locations);
    if (!locationLines.length) {
        throw new GelokyError('Add at least one location to the input: an address or a point, with a name before | if you like.');
    }
    if (locationLines.length > MAX_LOCATIONS) {
        throw new GelokyError(`A run takes up to ${MAX_LOCATIONS} locations; this one has ${locationLines.length}.`);
    }
    const settings = readSettings(input);
    if (!secret) {
        throw new GelokyError('The Actor has no GELOKY_APIFY_SECRET; please tell hello@geloky.com.');
    }

    let locations = locationLines.map(readLocation);
    const badLocations = locations.filter((l) => l.kind === 'bad');
    if (badLocations.length) {
        log.warning(`${badLocations.length} location(s) were two numbers that can't be a point, and were left out: ${badLocations.map((l) => l.place).join('; ').slice(0, 300)}`);
        locations = locations.filter((l) => l.kind !== 'bad');
    }
    if (!locations.length) {
        throw new GelokyError('None of the locations is a place: write each as an address or as latitude,longitude.');
    }
    // the addresses among the locations are found on the first call, and sent as points after it
    let resolved = !locations.some((l) => l.kind === 'address');

    let work = lines.map((line) => ({ input: line, ...readPlace(line) }));
    let stopped = '';
    if (freePlan && work.length > FREE_PLAN_LIMIT) {
        stopped = `Apify's free plan matches ${FREE_PLAN_LIMIT} customers a run; the first ${FREE_PLAN_LIMIT} were matched. A paid Apify plan matches the whole list.`;
        work = work.slice(0, FREE_PLAN_LIMIT);
    }

    const maxCost = 'The run reached the maximum cost you set for it; the rest was not matched.';
    const each = settings.vehicle === 'direct' ? 1 : Math.min(ROAD_COMPARED, locations.length);
    let rows = 0;
    let lookups = 0;
    let done = 0;
    let matched = 0;
    let next = 0;
    while (next < work.length) {
        // the call's customers in the input's order, up to CALL_LIMIT places, the lines that are no place among them
        let left = chargeableLookups();
        const addresses = new Set();
        if (!resolved) {
            for (const l of locations) {
                if (l.kind === 'address') {
                    addresses.add(l.query);
                }
            }
            left -= addresses.size;
        }
        const batch = [];
        let places = 0;
        let i = next;
        for (; i < work.length && places < CALL_LIMIT; i++) {
            const item = work[i];
            if (item.kind !== 'bad') {
                const cost = each + (item.kind === 'address' && !addresses.has(item.query) ? 1 : 0);
                if (cost > left) {
                    break;
                }
                left -= cost;
                if (item.kind === 'address') {
                    addresses.add(item.query);
                }
                places++;
            }
            batch.push(item);
        }
        if (!batch.length || (left < 0 && !places)) {
            stopped = maxCost;
            break;
        }

        const sent = locations;
        const customers = batch.filter((item) => item.kind !== 'bad');
        let results = [];
        let counted = 0;
        if (customers.length) {
            const { answer, lookups: got } = await match({ customers: customers.map((c) => c.query), locations: sent, settings, secret, fetchImpl, base, sleep });
            results = answer.results;
            counted = got;
            if (!resolved) {
                // the location addresses found are sent as points from now on; those not found are left out
                const placed = new Map((answer.location_addresses || []).map((l) => [l.index, l]));
                const missing = [];
                sent.forEach((l, index) => {
                    const found = placed.get(index);
                    if (l.kind === 'address' && found) {
                        if (found.found) {
                            l.latitude = found.latitude;
                            l.longitude = found.longitude;
                            l.found = found.address;
                        } else {
                            missing.push(l.place);
                        }
                    }
                });
                if (missing.length) {
                    log.warning(`${missing.length} location(s) were not found, and were left out: ${missing.join('; ').slice(0, 300)}`);
                }
                locations = sent.filter((l) => l.kind !== 'address' || l.found);
                resolved = true;
            }
        }
        const out = [];
        let r = 0;
        for (const item of batch) {
            const result = item.kind === 'bad' ? null : results[r++];
            const row = toRow(item.input, item, result, sent, settings);
            if (row.nearest) {
                matched++;
            }
            out.push(row);
        }
        await pushData(out);
        rows += out.length;
        done += batch.length;
        lookups += counted;
        next = i;
        if (counted > 0) {
            const charged = await charge(counted);
            if (charged && charged.eventChargeLimitReached && next < work.length) {
                stopped = maxCost;
                break;
            }
        }
        if (next < work.length && work[next].kind !== 'bad' && places < CALL_LIMIT) {
            // the next customer didn't fit in what the maximum cost left
            stopped = maxCost;
            break;
        }
        log.info(`Matched ${done} of ${work.length} customers.`);
    }
    if (stopped) {
        log.warning(stopped);
    }
    return { customers: done, matched, rows, lookups, stopped };
}

function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
