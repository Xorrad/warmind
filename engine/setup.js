/**
 * @file New games: the options of the new game menu (SETUP in config.js),
 * the map they make, and the campaign they start.
 *
 * A campaign keeps its options in `campaign.setup`, and its map is always
 * generated again from them (mapOptionsOf()): campaigns from before the
 * menu have none and keep the map they always had (SETUP.defaults).
 */

import { MAP, SETUP, FACTIONS } from './config.js';
import { MAP_VERSION, generateMap } from './mapgen.js';
import { deployUnits } from './units.js';
import { settlementsOf } from './settlements.js';

/**
 * @typedef {object} Setup
 * @property {'small'|'medium'|'large'} size
 * @property {number} factions Factions on the map, the player's included.
 * @property {number} points The player's starting action points.
 * @property {'easy'|'medium'|'hard'} difficulty
 * @property {'cities'|'frontline'} placement Where the starting units stand.
 * @property {number} player Id of the player's faction (picked on the
 *   preview), below `factions`.
 */

/**
 * Well-formed options from anything (a saved campaign, a form): unknown or
 * missing values take the default.
 * @param {Partial<Setup>} [raw]
 * @returns {Setup}
 */
export function normalizeSetup(raw = {}) {
    const d = SETUP.defaults;
    const pick = (value, table, fallback) => (Object.hasOwn(table, value) ? value : fallback);
    const count = Math.round(Number(raw?.factions));
    const max = Math.min(SETUP.factions.max, FACTIONS.length);
    const factions = Number.isFinite(count) ? Math.min(max, Math.max(SETUP.factions.min, count)) : d.factions;
    const player = Number(raw?.player);
    const points = Math.round(Number(raw?.points));
    const { min, max: most } = SETUP.points;
    return {
        size: pick(raw?.size, SETUP.sizes, d.size),
        factions,
        points: Number.isFinite(points) ? Math.min(most, Math.max(min, points)) : d.points,
        difficulty: pick(raw?.difficulty, SETUP.difficulties, d.difficulty),
        placement: pick(raw?.placement, SETUP.placements, d.placement),
        player: Number.isInteger(player) && player >= 0 && player < factions ? player : d.player,
    };
}

/**
 * Generator options of a map size, for a version 2 or later map. The
 * default size adds nothing (the map of the campaigns from before sizes).
 * @param {Setup['size']} size
 */
function sizeOptions(size) {
    const { scale } = SETUP.sizes[size];
    if (scale === 1) return {};
    const side = Math.sqrt(scale);
    const { ranges } = MAP.v2;
    return {
        provinceCount: Math.round(MAP.v2.provinceCount * scale),
        width: Math.round(MAP.width * side),
        height: Math.round(MAP.height * side),
        ranges: { ...ranges, count: Math.max(1, Math.round(ranges.count * scale)), frontier: Math.round(ranges.frontier * side) },
    };
}

/**
 * Options for generateMap() of a new map.
 * @param {string} seed
 * @param {Partial<Setup>} setup
 */
export function newMapOptions(seed, setup) {
    const s = normalizeSetup(setup);
    return { seed: String(seed), version: MAP_VERSION, ...sizeOptions(s.size), factionCount: s.factions, player: s.player };
}

/**
 * Options for generateMap() of a campaign's map: its version and its own
 * options (none for campaigns from before the menu).
 * @param {import('./units.js').Campaign} campaign
 */
export function mapOptionsOf(campaign) {
    const version = campaign.mapVersion ?? 1;
    if (!campaign.setup) return { seed: campaign.seed, version };
    const s = normalizeSetup(campaign.setup);
    return { seed: campaign.seed, version, ...sizeOptions(s.size), factionCount: s.factions, player: s.player };
}

/** A campaign's map. */
export const campaignMap = (campaign) => generateMap(mapOptionsOf(campaign));

/**
 * Start a campaign on a new map (from newMapOptions()): the starting units
 * where the options place them, and the enemies' starting action points.
 * @param {import('./mapgen.js').GameMap} map
 * @param {Partial<Setup>} setup
 * @param {string} startedOn YYYY-MM-DD.
 * @returns {import('./units.js').Campaign}
 */
export function newCampaign(map, setup, startedOn) {
    const s = normalizeSetup(setup);
    // (both placements put regiments in the towns)
    const cities = settlementsOf(map)
        .settlements.filter((st) => st.kind === 'town' && !st.foreign)
        .map((st) => st.province);
    const campaign = deployUnits(map, { placement: s.placement, cities });
    const points = SETUP.startingPoints * SETUP.difficulties[s.difficulty].multiplier;
    const ai = Object.fromEntries(map.factions.filter((f) => !f.isPlayer).map((f) => [f.id, points]));
    return { ...campaign, mapVersion: map.version, setup: s, ai, startedOn };
}
