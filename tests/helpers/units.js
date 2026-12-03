import { regroup } from '../../engine/units.js';

/**
 * A test unit: a battalion, or with `size` > 1 a group of that many
 * battalions, all with the given strength and motivation.
 * @param {object} fields Unit fields, with an optional `size`.
 */
export function formation({ size = 1, ...fields }) {
    const { id, faction, province, strength, motivation, movesUsed } = fields;
    if (size === 1) return { number: id, ...fields };
    const members = Array.from({ length: size }, (_, i) => ({
        id: id * 100 + i,
        number: id * 100 + i,
        name: `Battalion ${i + 1}`,
        faction,
        province,
        strength,
        motivation,
    }));
    return regroup({ id, number: id, faction, province, members, ...(movesUsed ? { movesUsed } : {}) });
}
