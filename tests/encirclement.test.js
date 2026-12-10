import { describe, it, expect } from 'vitest';
import { generateMap } from '../engine/mapgen.js';
import { newCampaign } from '../engine/setup.js';
import { encircledUnits, starve, suppliedProvinces } from '../engine/encirclement.js';
import { endOfDay } from '../engine/recruit.js';
import { ownerOf } from '../engine/units.js';
import { ENCIRCLEMENT } from '../engine/config.js';

const map = generateMap({ seed: 'demo' });
const player = map.factions.find((f) => f.isPlayer).id;
const fresh = () => newCampaign(map, { placement: 'frontline' }, '2026-12-01');

/** A province of the player's away from its capital, with its land cut off by giving every neighbour to an enemy. */
function cutOff(campaign) {
    const capital = map.factions[player].capital;
    const near = new Set([capital, ...map.provinces[capital].neighbours]);
    const p = map.provinces.find((x) => x.owner === player && !near.has(x.id) && x.terrain !== 'range' && x.terrain !== 'sea');
    const enemy = map.factions.find((f) => !f.isPlayer).id;
    const owners = { ...(campaign.owners ?? {}) };
    for (const n of p.neighbours) if (map.provinces[n].terrain !== 'sea' && map.provinces[n].terrain !== 'range') owners[n] = enemy;
    const units = [
        ...campaign.units.filter((u) => u.province !== p.id),
        { id: 999, name: 'Cut off', number: 999, faction: player, province: p.id, strength: 60, motivation: 0.5 },
    ];
    return { campaign: { ...campaign, owners, units }, province: p.id };
}

describe('encirclement', () => {
    it('supplies a faction from its capitals through its own land', () => {
        const c = fresh();
        const supplied = suppliedProvinces(c, map, player);
        expect(supplied.has(map.factions[player].capital)).toBe(true);
        for (const id of supplied) expect(ownerOf(c, map, id)).toBe(player);
        expect(encircledUnits(c, map).size).toBe(0);
    });

    it('takes strength from units cut off, each day, until they are lost', () => {
        let { campaign } = cutOff(fresh());
        expect(encircledUnits(campaign, map).has(999)).toBe(true);
        const once = starve(campaign, map);
        expect(once.campaign.units.find((u) => u.id === 999).strength).toBe(60 - ENCIRCLEMENT.strengthLoss);
        // (taking its neighbours may cut off others too)
        expect(once.starved).toContainEqual(expect.objectContaining({ id: 999, destroyed: false }));
        for (const s of once.starved) expect(encircledUnits(campaign, map).has(s.id)).toBe(true);
        // (60 → 10 in five days, lost on the sixth: under COMBAT.minStrength)
        for (let i = 0; i < 6; i++) campaign = endOfDay(campaign, map).campaign;
        expect(campaign.units.find((u) => u.id === 999)).toBeUndefined();
    });

    it('keeps the largest region of a faction supplied, even without its capital', () => {
        const { campaign, province } = cutOff(fresh());
        const enemy = map.factions.find((f) => !f.isPlayer).id;
        // The capital lost: the main land is still supplied, the pocket is not
        const capital = map.factions[player].capital;
        const without = { ...campaign, owners: { ...campaign.owners, [capital]: enemy } };
        const supplied = suppliedProvinces(without, map, player);
        expect(supplied.has(capital)).toBe(false);
        expect(supplied.has(province)).toBe(false);
        expect(supplied.size).toBeGreaterThan(5);
    });

    it('supplies a pocket holding a capital', () => {
        const { campaign, province } = cutOff(fresh());
        const at = map.provinces[province];
        const supplied = suppliedProvinces(campaign, map, player);
        expect(supplied.has(province)).toBe(false);
        const withCapital = { ...map, provinces: map.provinces.map((p) => (p.id === at.id ? { ...p, isCapital: true } : p)) };
        expect(suppliedProvinces(campaign, withCapital, player).has(province)).toBe(true);
    });
});
