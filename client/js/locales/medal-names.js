/**
 * @file The words of the medals' names (engine/medals.js MEDAL_WORDS) in
 * German and French, and how a name is made of them: an order after a
 * noun and its adjective, a medal after its cause. The nouns carry their
 * gender, which picks the article and the adjective's ending.
 */

/** @typedef {{ kind: 'order', adjective: string, noun: string } | { kind: 'medal', cause: string }} Parts */

const DE = {
    // Gender (m, f, n) and noun
    nouns: {
        Banner: ['n', 'Banner'],
        Star: ['m', 'Stern'],
        Front: ['f', 'Front'],
        Dawn: ['f', 'Morgenröte'],
        Hammer: ['m', 'Hammer'],
        Furnace: ['m', 'Hochofen'],
        Vanguard: ['f', 'Vorhut'],
        Anvil: ['m', 'Amboss'],
        Harvest: ['f', 'Ernte'],
        Beacon: ['n', 'Leuchtfeuer'],
        Sickle: ['f', 'Sichel'],
        Torch: ['f', 'Fackel'],
        Rampart: ['m', 'Wall'],
        Bastion: ['f', 'Bastion'],
        Locomotive: ['f', 'Lokomotive'],
        Tractor: ['m', 'Traktor'],
        Compass: ['m', 'Kompass'],
        Oak: ['f', 'Eiche'],
        Spark: ['m', 'Funken'],
        Summit: ['m', 'Gipfel'],
    },
    // The stem: "Roten" after vom or der
    adjectives: {
        Red: 'Rot',
        Iron: 'Eisern',
        Glorious: 'Ruhmreich',
        Steadfast: 'Standhaft',
        Victorious: 'Siegreich',
        Vigilant: 'Wachsam',
        Unbroken: 'Ungebrochen',
        Tireless: 'Unermüdlich',
        Radiant: 'Strahlend',
        Valiant: 'Tapfer',
        Indomitable: 'Unbeugsam',
        Resolute: 'Entschlossen',
        Crimson: 'Purpurrot',
        Golden: 'Golden',
        Northern: 'Nördlich',
        Eternal: 'Ewig',
        Heroic: 'Heldenhaft',
        Fearless: 'Furchtlos',
    },
    // After "Für"
    causes: {
        'Labour Valour': 'Heldentum in der Arbeit',
        Steadfastness: 'Standhaftigkeit',
        Diligence: 'Fleiß',
        Vigilance: 'Wachsamkeit',
        'Distinguished Toil': 'ausgezeichnete Arbeit',
        'the Plan Fulfilled': 'den erfüllten Plan',
        Perseverance: 'Beharrlichkeit',
        'Iron Will': 'eisernen Willen',
        'Exemplary Service': 'vorbildlichen Dienst',
        'Selfless Work': 'selbstlose Arbeit',
        'the Deadline Kept': 'die eingehaltene Frist',
        Tenacity: 'Zähigkeit',
        'Courage in Labour': 'Mut bei der Arbeit',
        'Exemplary Study': 'vorbildliches Studium',
        'the Night Shift': 'die Nachtschicht',
        Discipline: 'Disziplin',
        Initiative: 'Initiative',
        Mastery: 'Meisterschaft',
        'the Long March': 'den Langen Marsch',
        'Quality of Work': 'Qualität der Arbeit',
    },
    /** @param {Parts} p */
    name(p) {
        if (p.kind === 'medal') return `Medaille „Für ${this.causes[p.cause]}“`;
        const [gender, noun] = this.nouns[p.noun];
        return `Orden ${gender === 'f' ? 'der' : 'vom'} ${this.adjectives[p.adjective]}en ${noun}`;
    },
};

const FR = {
    // Gender (m, f) and noun
    nouns: {
        Banner: ['f', 'Bannière'],
        Star: ['f', 'Étoile'],
        Front: ['m', 'Front'],
        Dawn: ['f', 'Aube'],
        Hammer: ['m', 'Marteau'],
        Furnace: ['m', 'Haut Fourneau'],
        Vanguard: ['f', 'Avant-Garde'],
        Anvil: ['f', 'Enclume'],
        Harvest: ['f', 'Moisson'],
        Beacon: ['m', 'Phare'],
        Sickle: ['f', 'Faucille'],
        Torch: ['m', 'Flambeau'],
        Rampart: ['m', 'Rempart'],
        Bastion: ['m', 'Bastion'],
        Locomotive: ['f', 'Locomotive'],
        Tractor: ['m', 'Tracteur'],
        Compass: ['m', 'Compas'],
        Oak: ['m', 'Chêne'],
        Spark: ['f', 'Étincelle'],
        Summit: ['m', 'Sommet'],
    },
    // Masculine and feminine, after the noun
    adjectives: {
        Red: ['rouge', 'rouge'],
        Iron: ['de fer', 'de fer'],
        Glorious: ['glorieux', 'glorieuse'],
        Steadfast: ['inébranlable', 'inébranlable'],
        Victorious: ['victorieux', 'victorieuse'],
        Vigilant: ['vigilant', 'vigilante'],
        Unbroken: ['invaincu', 'invaincue'],
        Tireless: ['infatigable', 'infatigable'],
        Radiant: ['radieux', 'radieuse'],
        Valiant: ['vaillant', 'vaillante'],
        Indomitable: ['indomptable', 'indomptable'],
        Resolute: ['résolu', 'résolue'],
        Crimson: ['écarlate', 'écarlate'],
        Golden: ['d’or', 'd’or'],
        Northern: ['du Nord', 'du Nord'],
        Eternal: ['éternel', 'éternelle'],
        Heroic: ['héroïque', 'héroïque'],
        Fearless: ['intrépide', 'intrépide'],
    },
    // After "Pour"
    causes: {
        'Labour Valour': 'la vaillance au travail',
        Steadfastness: 'la constance',
        Diligence: 'l’assiduité',
        Vigilance: 'la vigilance',
        'Distinguished Toil': 'un labeur remarquable',
        'the Plan Fulfilled': 'le plan accompli',
        Perseverance: 'la persévérance',
        'Iron Will': 'une volonté de fer',
        'Exemplary Service': 'un service exemplaire',
        'Selfless Work': 'le travail désintéressé',
        'the Deadline Kept': 'l’échéance tenue',
        Tenacity: 'la ténacité',
        'Courage in Labour': 'le courage au travail',
        'Exemplary Study': 'des études exemplaires',
        'the Night Shift': 'l’équipe de nuit',
        Discipline: 'la discipline',
        Initiative: 'l’initiative',
        Mastery: 'la maîtrise',
        'the Long March': 'la Longue Marche',
        'Quality of Work': 'la qualité du travail',
    },
    /** @param {Parts} p */
    name(p) {
        if (p.kind === 'medal') return `Médaille « Pour ${this.causes[p.cause]} »`;
        const [gender, noun] = this.nouns[p.noun];
        const article = /^[AEIOUÉÈÊ]/.test(noun) ? 'de l’' : gender === 'f' ? 'de la ' : 'du ';
        return `Ordre ${article}${noun} ${this.adjectives[p.adjective][gender === 'f' ? 1 : 0]}`;
    },
};

/** The medal names of each language but English (whose are the engine's). */
export const MEDAL_NAMES = { de: DE, fr: FR };
