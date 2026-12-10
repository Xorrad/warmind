/**
 * @file Tunable game constants (points, costs, terrain modifiers).
 *
 * Every balancing number lives here so the rules can be tuned without
 * touching the logic.
 */

/** Map generation parameters. */
export const MAP = {
    width: 1600,
    height: 1000,
    provinceCount: 200,
    /**
     * Version 2 maps (see mapgen.js): more cells, of which `countryShare`
     * make the country (≈ as many provinces as version 1); the outline is
     * inland-ness plus `outlineNoise` × noise.
     */
    v2: {
        provinceCount: 290,
        countryShare: 0.74,
        outlineNoise: 0.8,
        /** Random nudge to the elevation when picking hills: scattered, not one blob. */
        hillNoise: 0.3,
        /** Random nudge to the moisture when picking forests: scattered too. */
        forestNoise: 1,
        // Longer, rougher ranges; `frontier`: up to that many more along
        // the border with the foreign lands
        ranges: { count: 4, minEdges: 7, maxEdges: 14, width: 26, smoothing: 1, rough: true, frontier: 3 },
    },
    factionCount: 5,
    /** Lloyd relaxation passes: more = more regular province sizes. */
    relaxIterations: 1,
    /** Border wobble, as a fraction of the edge length. */
    borderJitter: 0.35,
    /** Midpoint-displacement subdivisions per border edge (2^depth segments). */
    borderDepth: 5,
    /**
     * Share of the wobble kept at each finer subdivision (0..1). Low = a few
     * smooth bulges; high = rough, detailed borders.
     */
    borderRoughness: 0.6,
    /** Fraction of provinces per terrain (the rest is plains, capitals become cities). */
    terrainShare: { mountains: 0.1, hills: 0.2, forest: 0.25 },
    /**
     * Impassable mountain ranges: thin winding provinces laid along province
     * borders. They cut adjacency between the provinces on either side.
     * Length is counted in Voronoi edges; width is in map pixels.
     */
    ranges: { count: 3, minEdges: 4, maxEdges: 8, width: 22 },
    /**
     * Impassable seas: share of the cells flooded (low ground near the map
     * edges first), merged into sea provinces of minCells to maxCells cells.
     */
    seas: { share: 0.12, minCells: 2, maxCells: 3 },
};

/**
 * Terrain types. attack/defense multiply combat power, moveCost is the
 * number of action points needed to enter the province. Impassable terrain
 * (passable: false) can never be entered or garrisoned.
 */
export const TERRAINS = {
    plains: { label: 'Plains', color: '#d8d0a0', attack: 1.0, defense: 1.0, moveCost: 1, passable: true },
    forest: { label: 'Forest', color: '#8fae7e', attack: 0.8, defense: 1.2, moveCost: 1, passable: true },
    hills: { label: 'Hills', color: '#c2a57b', attack: 0.9, defense: 1.25, moveCost: 1, passable: true },
    mountains: { label: 'Mountains', color: '#9b918a', attack: 0.6, defense: 1.5, moveCost: 2, passable: true },
    city: { label: 'City', color: '#c8c0c8', attack: 1.0, defense: 1.3, moveCost: 1, passable: true },
    /** overlay: drawn on top of the borders it follows instead of as a tile. */
    range: { label: 'Mountain range', color: '#8a7a64', passable: false, overlay: true },
    sea: { label: 'Sea', color: '#8fb3d3', passable: false },
};

/**
 * Daily action points. Each day a faction gets
 *   base = base + perProvince × provinces owned
 * minus, for every unfinished task, severity × elapsed / total, where
 *   elapsed = time since the task was created, total = creation to due date
 *   (daily tasks run over their day, so they cost their full severity by
 *   midnight). The sum of these losses is capped at maxPenaltyShare × base:
 *   above it, every task's loss is scaled down in proportion.
 * plus completionBonus per task completed that day (up to completionBonusCap).
 * Any overdue unfinished task sets the whole amount to zero.
 */
export const POINTS = {
    base: 5,
    perProvince: 0.2,
    maxPenaltyShare: 0.9,
    completionBonus: 1,
    completionBonusCap: 5,
};

/** Task fields: allowed values. */
export const TASKS = {
    severity: { min: 1, max: 5 },
    titleMaxLength: 120,
    /** Days of history kept for recurring (streak) tasks. */
    historyDays: 400,
};

/**
 * Projects: groups of one-off tasks. A project completes at the end of the
 * day its last task is done, and awards its medal (see medals.js) and
 * pointsPerSeverity × the severity of each of its tasks, the next day. Its
 * tasks count for nothing in the daily points (see points.js).
 */
export const PROJECTS = {
    titleMaxLength: 80,
    medalNameMaxLength: 60,
    pointsPerSeverity: 5,
};

/**
 * Ceasefires: days off the war (vacations). On a ceasefire day no points are
 * granted nor lost, the enemy does not play, attacks are refused, daily
 * tasks keep their streak and deadlines are pushed back (see ceasefire.js).
 * One lasts at most maxDays, starts within noticeDays, and a calendar year
 * has daysPerYear of them.
 */
export const CEASEFIRE = {
    maxDays: 21,
    daysPerYear: 30,
    noticeDays: 90,
};

/**
 * Units. size counts battalions; strength is the state of their equipment
 * (0 to 100); motivation goes from 0 to 1. Each faction starts with one unit
 * on its capital plus one per provincesPerUnit provinces, placed on its
 * borders first. A unit can move or attack movesPerDay times a day.
 */
export const UNITS = {
    /** Most battalions in a group. */
    maxBattalions: 12,
    movesPerDay: 1,
    maxStrength: 100,
    strengthenAmount: 25,
    /**
     * Starting units (deployUnits()): a group of capitalBattalions on the
     * capital, groups of `battalions` (regiments) elsewhere, and with the
     * new game menu's placements, `cityRegiments[placement]` regiments in
     * each town (the capital included).
     */
    start: { capitalBattalions: 3, battalions: 2, strength: 70, motivation: 0.5, cityRegiments: { cities: 3, frontline: 2 } },
    provincesPerUnit: 8,
    /** Echelons by the battalions a unit holds (up to `upTo`), with their NATO marks. */
    echelons: [
        { upTo: 1, mark: 'II', name: 'Battalion' },
        { upTo: 2, mark: 'III', name: 'Regiment' },
        { upTo: 4, mark: 'X', name: 'Brigade' },
        { upTo: 6, mark: 'XX', name: 'Division' },
        { upTo: 9, mark: 'XXX', name: 'Corps' },
        { upTo: Infinity, mark: 'XXXX', name: 'Army' },
    ],
};

/**
 * Recruitment (recruit.js): a battalion is raised in a capital or a town
 * of the faction for baseCost + 1 AP per perBattalions battalions it has
 * (those in training included); a small army pays less: the cost of the
 * first `cheap` tier whose `below` its battalions are under. It trains for trainingDays and arrives at
 * `strength` and `motivation`; until full strength, a recruit gains
 * drillGain strength each day it neither moves nor attacks.
 */
export const RECRUIT = {
    baseCost: 4,
    perBattalions: 5,
    cheap: [
        { below: 5, cost: 1 },
        { below: 10, cost: 2 },
    ],
    trainingDays: 1,
    strength: 50,
    motivation: 0.5,
    drillGain: 10,
};

/**
 * Action point cost of each action. Moving costs move × the terrain's
 * moveCost of the destination (mountains count double). An attack costs
 * attack, plus attackExtraUnit for each unit beyond the first. Moving or
 * attacking across a river where no road bridges it costs riverCrossing
 * times as much (for an attack: if any unit crosses one).
 */
/**
 * Relocating (roads.js): one order moves a unit up to roadSteps provinces
 * along medium roads or highways, or up to highwaySteps along highways,
 * through its faction's land, for ACTION_COSTS.relocate. It is the unit's
 * move of the day.
 */
export const RELOCATE = { roadSteps: 3, highwaySteps: 5 };

export const ACTION_COSTS = {
    riverCrossing: 2,
    move: 1,
    attack: 3,
    attackExtraUnit: 1,
    strengthen: 2,
    stack: 1,
    split: 1,
    relocate: 2,
    ceasefire: 5,
};

/**
 * Encirclement (encirclement.js): units in a pocket of their faction's land
 * (cut off from its largest region and from its capitals) lose strengthLoss
 * strength a day.
 */
export const ENCIRCLEMENT = { strengthLoss: 10 };

/**
 * Combat. Each unit's power = size × strength/100 × (0.5 + motivation) ×
 * terrain modifier (attack for attackers, defense for defenders, both from
 * the attacked province, softened: 1 + (modifier − 1) × terrainWeight).
 * Attackers add up their powers and get attackBonus (the initiative);
 * defenders add up theirs and get defenseBonus (dug in). Each side's total
 * is multiplied by a random
 * roll; the higher result wins. With ratio = winner / loser rolled power:
 *   loser loses strengthLoss × ratio strength and loserSizeLoss × ratio of
 *   its battalions; the winner loses strengthLoss / ratio and
 *   winnerSizeLoss / ratio (each share capped at maxSizeLoss).
 * Units left under minStrength strength or 0 battalions are destroyed;
 * beaten defenders retreat to a neighbouring province of theirs, or are
 * destroyed when there is none.
 */
export const COMBAT = {
    roll: [0.6, 1.4],
    attackBonus: 1.2,
    defenseBonus: 1.2,
    terrainWeight: 0.5,
    strengthLoss: 20,
    loserSizeLoss: 0.2,
    winnerSizeLoss: 0.08,
    maxSizeLoss: 0.6,
    minStrength: 10,
    motivationWin: 0.05,
    motivationLoss: 0.1,
};

/**
 * Enemy factions. Each settled day, every AI faction earns
 *   (base + perProvince × provinces owned) × incomeFactor
 * action points (POINTS values; savings capped at maxSavingsDays of income)
 * and spends them greedily: attacks with at least minOdds chance of
 * victory first, then resupplies front units under strengthenBelow,
 * recruits while its army is small for its land (armyPerProvince), stacks
 * small units into groups, and moves rear units towards the front.
 */
export const AI = {
    incomeFactor: 1,
    maxSavingsDays: 3,
    minOdds: 0.6,
    strengthenBelow: 60,
    stackUpTo: 6,
    maxActions: 12,
    /** Recruits while its battalions (in training included) are fewer than this × its provinces. */
    armyPerProvince: 0.6,
    /** Attackers join, strongest first, until the odds reach this. */
    enoughOdds: 0.8,
    /** Score lost per enemy neighbour (beyond twice its own) of a province to attack: a salient. */
    salientPenalty: 0.12,
    /** Odds enough to try breaking out of a pocket. */
    breakoutOdds: 0.35,
    /** A neck is held when the enemy facing it has more than this × its own power. */
    holdRatio: 1,
    /** A front province wants this × the enemy power facing it. */
    coverRatio: 1,
    /** Power a front's need loses per action point of distance (units spread to nearer fronts). */
    distanceWeight: 0.5,
    /** More battalions than this in a province: some move on to a neighbouring front. */
    maxPerProvince: 8,
    /** Interior units move before front ones shift. */
    interiorBonus: 1000,
};

/** Faction identities. Index 0 is always the player. */
/**
 * Factions' names and colours. Maps before version 4 give faction `id` the
 * entry `id` of this list (the first ones); version 4 gives a name with a
 * `side` (north, south, east, west of the country) only to the faction
 * lying furthest that way, and the others the names without one, in this
 * order (mapgen.js: factionStyles()). Keep the first eight in place: the
 * maps of older campaigns use them.
 */
export const FACTIONS = [
    { name: 'Provisional Government', color: '#3b6fb6' },
    { name: 'Royalist League', color: '#b8433b' },
    { name: "People's Council", color: '#d1a03a' },
    { name: 'Northern Coalition', color: '#5c8f4a', side: 'north' },
    { name: 'Free Army', color: '#7b5aa6' },
    { name: 'Southern Directorate', color: '#3a9a9a', side: 'south' },
    { name: "Workers' Militia", color: '#c0698f' },
    { name: 'Eastern Assembly', color: '#8a7f3c', side: 'east' },
    { name: 'Revolutionary Front', color: '#d07a32' },
    { name: 'National Guard', color: '#8b5a3a' },
    { name: 'Republican Union', color: '#5d6d7e' },
];

/**
 * Version 4 maps: a faction gets a name with a side when its land's middle
 * lies in the outer `share` of the country that way, mainly that way from
 * the middle of the country, and furthest of all that way.
 */
export const FACTION_SIDES = { share: 0.35 };

/**
 * New game options (the new game menu). A campaign keeps its own in
 * `campaign.setup`; campaigns from before the menu have none and play with
 * `defaults` (the map they always had).
 *  - sizes: `scale` multiplies the number of provinces; the map grows with
 *    it (by its square root on each side), so provinces keep their size;
 *  - factions: how many factions share the country (the player's included);
 *  - points: the player's starting action points (a slider from `min` to
 *    `max`, by `step`);
 *  - difficulties: the enemy factions start with startingPoints ×
 *    `multiplier` action points;
 *  - placements: where the starting units stand, besides the capital (see
 *    deployUnits()): a few regiments in every town, and with 'frontline'
 *    one on every border province too.
 */
export const SETUP = {
    sizes: {
        small: { label: 'Small', scale: 0.6 },
        medium: { label: 'Medium', scale: 1 },
        large: { label: 'Large', scale: 1.5 },
    },
    factions: { min: 2, max: 8 },
    points: { min: 0, max: 100, step: 5 },
    difficulties: {
        easy: { label: 'Easy', multiplier: 1 },
        medium: { label: 'Medium', multiplier: 2 },
        hard: { label: 'Hard', multiplier: 3 },
    },
    startingPoints: 10,
    placements: {
        cities: { label: 'Main cities', hint: 'A few regiments in every town of the faction.' },
        frontline: { label: 'Frontline', hint: 'A regiment on every province bordering another faction, and a few in every town.' },
    },
    defaults: { size: 'medium', factions: 5, difficulty: 'easy', placement: 'frontline', player: 0, points: 20 },
};

/** Syllables for generated province names. */
/**
 * Cultures of version 3 maps (see cultures.js): each map has `perMap` of
 * them, in irregular regions independent of the factions. Names follow the
 * local culture: a province, a town or a range is start + middle + end, a
 * village start + end, a foreign country start + middle + one of `country`.
 * `spread`: how much harder a culture spreads into a terrain (so mountains
 * and hills tend to be cultural borders). A name that runs out of
 * combinations falls back to a longer form (see cultures.js).
 */
export const CULTURES = {
    perMap: 5,
    /** Colours of a map's cultures (in the culture view), in order: well apart, whichever cultures a map has. */
    palette: ['#b05050', '#c09030', '#4f9a5a', '#4a78b0', '#8a5ab0', '#3f9aa0'],
    spread: { mountains: 2.2, hills: 1.4, forest: 1.15 },
    /** How much slower a culture spreads per share of the land it holds already (evens the regions out). */
    crowding: 1.5,
    /** Times each culture's start moves to the middle of its region before the regions grow again (evens them out too). */
    relax: 3,
    list: [
        {
            name: 'Haldic',
            start: [
                'Hald',
                'Grim',
                'Skar',
                'Thor',
                'Ulf',
                'Vest',
                'Brann',
                'Sig',
                'Rag',
                'Hel',
                'Ask',
                'Frey',
                'Bjor',
                'Eid',
                'Kvit',
                'Lund',
            ],
            middle: ['', '', '', 'e', 'a', 's'],
            end: ['heim', 'vik', 'stad', 'borg', 'fjord', 'dal', 'holm', 'by', 'nes', 'sund', 'havn', 'gard'],
            country: ['land', 'mark', 'ia'],
        },
        {
            name: 'Veskan',
            start: ['Vel', 'Kos', 'Zar', 'Mir', 'Bor', 'Rad', 'Dob', 'Vlad', 'Stan', 'Pol', 'Zvol', 'Kras', 'Ljub', 'Ostr', 'Grod', 'Bel'],
            middle: ['', '', 'o', 'a', 'e', 'ov', 'en'],
            end: ['grad', 'ov', 'ova', 'ice', 'sk', 'in', 'ava', 'ets', 'nik', 'ovo', 'any', 'itsa'],
            country: ['ia', 'ovia', 'ania'],
        },
        {
            name: 'Coranian',
            start: ['Val', 'Cor', 'Alt', 'Sant', 'Mont', 'Lor', 'Ser', 'Cam', 'Fior', 'Ver', 'Lucc', 'Ter', 'Aren', 'Mar', 'Pal', 'Ors'],
            middle: ['', '', 'a', 'e', 'i', 'el', 'er', 'an'],
            end: ['ena', 'ano', 'ia', 'era', 'ona', 'eto', 'ara', 'ino', 'ezza', 'aro', 'ento', 'olo'],
            country: ['ia', 'aria', 'enza'],
        },
        {
            name: 'Belmontais',
            start: ['Bel', 'Beau', 'Ros', 'Mar', 'Fon', 'Char', 'Ver', 'Lun', 'Bres', 'Aub', 'Dor', 'Chal', 'Sauv', 'Cler', 'Rouv', 'Mont'],
            middle: ['', '', 'e', 'a', 'il', 'en'],
            end: ['ville', 'mont', 'court', 'ac', 'ay', 'eux', 'ignac', 'fort', 'val', 'champ', 'bourg', 'lieu'],
            country: ['ie', 'ance', 'aine'],
        },
        {
            name: 'Ashlander',
            start: [
                'Ash',
                'Brad',
                'Kings',
                'Holl',
                'Wex',
                'Ald',
                'Stan',
                'Mill',
                'Thorn',
                'Wood',
                'Brack',
                'Ches',
                'Dun',
                'Elm',
                'Har',
                'Lang',
            ],
            middle: ['', '', '', 'e', 'ing', 'er'],
            end: ['ford', 'ton', 'bury', 'ham', 'wick', 'ley', 'field', 'by', 'stead', 'worth', 'mouth', 'combe'],
            country: ['land', 'shire', 'mark'],
        },
        // Kin of the cultures above (similar sounds, their own syllables)
        {
            name: 'Skarnish',
            start: [
                'Skov',
                'Aal',
                'Hjor',
                'Rand',
                'Fred',
                'Holst',
                'Kold',
                'Nyk',
                'Sval',
                'Tond',
                'Vor',
                'Ebel',
                'Grind',
                'Hads',
                'Lem',
                'Rib',
            ],
            middle: ['', '', '', 'e', 'ing', 's'],
            end: ['sted', 'rup', 'lev', 'holt', 'bjerg', 'toft', 'strup', 'bro', 'lund', 'skov', 'ager', 'kobing'],
            country: ['mark', 'land', 'ia'],
        },
        {
            name: 'Zvolic',
            start: [
                'Hrad',
                'Krom',
                'Lub',
                'Plz',
                'Sob',
                'Tren',
                'Zlin',
                'Jihl',
                'Chrud',
                'Klad',
                'Pard',
                'Litom',
                'Brez',
                'Tab',
                'Most',
                'Dec',
            ],
            middle: ['', '', 'o', 'e', 'en', 'is'],
            end: ['ec', 'any', 'ice', 'ov', 'in', 'ava', 'nik', 'ovice', 'nice', 'ost', 'ina', 'ek'],
            country: ['ia', 'ovia', 'any'],
        },
        {
            name: 'Vellenese',
            start: ['Vill', 'Sant', 'Alc', 'Esp', 'Gran', 'Mur', 'Ped', 'Torr', 'Ov', 'Zam', 'Cuen', 'Sev', 'Tol', 'Bad', 'Corr', 'Lag'],
            middle: ['', '', 'a', 'e', 'al', 'er'],
            end: ['osa', 'eira', 'ales', 'ada', 'ejo', 'illa', 'ena', 'ar', 'edo', 'uela', 'ones', 'eda'],
            country: ['ia', 'ura', 'esa'],
        },
        {
            name: 'Aubrenc',
            start: ['Alb', 'Carc', 'Rod', 'Nim', 'Bez', 'Mill', 'Lod', 'Uz', 'Mend', 'Gaill', 'Maz', 'Laur', 'Cast', 'Font', 'Sald', 'Pez'],
            middle: ['', '', 'e', 'a', 'ar', 'en'],
            end: ['argues', 'ac', 'an', 'ens', 'ous', 'ols', 'ade', 'ignan', 'as', 'enc', 'ieu', 'ane'],
            country: ['ie', 'anie', 'ague'],
        },
        {
            name: 'Dunmoric',
            start: [
                'Kil',
                'Dun',
                'Inver',
                'Glen',
                'Bal',
                'Ard',
                'Ach',
                'Tob',
                'Loch',
                'Strath',
                'Kin',
                'Craig',
                'Drum',
                'Auch',
                'Bran',
                'Tull',
            ],
            middle: ['', '', 'a', 'e', 'na', 'ach'],
            end: ['more', 'ach', 'ie', 'lin', 'gorm', 'ness', 'beg', 'aig', 'ross', 'ock', 'ard', 'an'],
            country: ['ia', 'more', 'land'],
        },
        // Unlike any other
        {
            name: 'Tarvic',
            start: [
                'Hoch',
                'Lin',
                'Wald',
                'Stein',
                'Alt',
                'Rot',
                'Schw',
                'Eis',
                'Bad',
                'Mark',
                'Ober',
                'Lauf',
                'Hag',
                'Ried',
                'Fried',
                'Kirch',
            ],
            middle: ['', '', 'en', 'el', 'er', 's'],
            end: ['burg', 'hausen', 'dorf', 'feld', 'stein', 'bach', 'ingen', 'tal', 'au', 'berg', 'rode', 'brunn'],
            country: ['land', 'au', 'mark'],
        },
        {
            name: 'Kaledan',
            start: ['Kal', 'Ther', 'Ark', 'Mes', 'Lar', 'Pyl', 'Kor', 'Del', 'Eph', 'Tri', 'Sam', 'Nax', 'Pel', 'Kyth', 'Mil', 'Ol'],
            middle: ['', '', 'a', 'o', 'i', 'an'],
            end: ['os', 'ia', 'polis', 'ion', 'ene', 'ada', 'ikos', 'ara', 'issa', 'ymna', 'eia', 'akos'],
            country: ['ia', 'is', 'ene'],
        },
        {
            name: 'Valkan',
            start: ['Valk', 'Joen', 'Kuop', 'Tamp', 'Lah', 'Oul', 'Rauh', 'Sav', 'Kem', 'Por', 'Iis', 'Kar', 'Ham', 'Mikk', 'Sal', 'Tor'],
            middle: ['', '', 'a', 'i', 'e', 'en'],
            end: ['la', 'jarvi', 'koski', 'lahti', 'niemi', 'salo', 'vaara', 'linna', 'maki', 'suo', 'ranta', 'harju'],
            country: ['la', 'maa', 'nia'],
        },
    ],
};

/** Name syllables of maps without cultures (versions 1 and 2). */
export const NAME_PARTS = {
    start: [
        'Al',
        'Bel',
        'Cor',
        'Dra',
        'El',
        'Fen',
        'Gar',
        'Hal',
        'Ist',
        'Kar',
        'Lor',
        'Mar',
        'Nor',
        'Ost',
        'Pra',
        'Rav',
        'Sal',
        'Tor',
        'Val',
        'Zar',
        'Brest',
        'Vel',
        'Kos',
        'Lin',
    ],
    middle: ['', '', 'a', 'e', 'i', 'o', 'an', 'en', 'or', 'ar', 'el'],
    end: ['burg', 'grad', 'ia', 'mont', 'dor', 'heim', 'ova', 'stad', 'ford', 'lin', 'mir', 'vik', 'port', 'is', 'avia', 'enza'],
};
