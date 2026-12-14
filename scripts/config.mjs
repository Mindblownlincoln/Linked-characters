export const MODULE_ID = "linked-characters";
export const ACTOR_TYPE = `${MODULE_ID}.linked`;
export const SOCKET = `module.${MODULE_ID}`;

/** Proficiency bonus is derived data, so a linked value is stored in this flag and applied during data preparation. */
export const PROF_PATH = "system.attributes.prof";
export const PROF_FLAG = `flags.${MODULE_ID}.prof`;

/** Sync modes for actor values and items. */
export const MODES = {
  off: "LINKED.Mode.off",
  sync: "LINKED.Mode.sync",
  share: "LINKED.Mode.share"
};

/** Modes for items: the same, plus Mirror, which shares the whole definition both ways. */
export const ITEM_MODES = { ...MODES, mirror: "LINKED.Mode.mirror" };

/** What happens to an item a linked character owns itself: kept there, copied once to the source, or mirrored with it. */
export const PASSBACK_MODES = {
  off: "LINKED.Passback.off",
  once: "LINKED.Passback.once",
  mirror: "LINKED.Passback.mirror"
};

/** One preset per ability score. The old single "abilities" preset still applies to all six through the fallback. */
const ABILITY_ICONS = {
  str: "fa-solid fa-dumbbell", dex: "fa-solid fa-person-running", con: "fa-solid fa-heart-pulse",
  int: "fa-solid fa-brain", wis: "fa-solid fa-eye", cha: "fa-solid fa-comments"
};
const ABILITY_PRESETS = Object.fromEntries(Object.entries(ABILITY_ICONS).map(([id, icon]) => {
  const key = `ability${id[0].toUpperCase()}${id.slice(1)}`;
  return [key, {
    label: `LINKED.Preset.${key}`,
    icon,
    fallback: "abilities",
    paths: [`abilities.${id}.value`, `abilities.${id}.proficient`, `abilities.${id}.bonuses`, `abilities.${id}.max`]
  }];
}));

/**
 * Preset groups of actor data paths (relative to `system.`). Each group can be set to
 * off, sync (source -> linked) or share (two-way, edits are redirected to the source).
 * Wildcards `*` match one path segment and are expanded against the source data.
 *
 * A preset with a `fallback` inherits that key's setting when it has none of its own. Several presets used to be
 * bigger groups (the key they fall back to), and saved configurations still carry the old keys, so they keep working.
 */
export const PRESETS = {
  ...ABILITY_PRESETS,
  skills: {
    label: "LINKED.Preset.skills",
    icon: "fa-solid fa-person-running",
    paths: ["skills.*.value", "skills.*.ability", "skills.*.bonuses"]
  },
  tools: {
    label: "LINKED.Preset.tools",
    icon: "fa-solid fa-screwdriver-wrench",
    fallback: "skills",
    paths: ["tools"]
  },
  proficiency: {
    label: "LINKED.Preset.proficiency",
    icon: "fa-solid fa-award",
    paths: ["attributes.prof"]
  },
  hitPoints: {
    label: "LINKED.Preset.hitPoints",
    icon: "fa-solid fa-heart",
    paths: ["attributes.hp.value", "attributes.hp.max", "attributes.hp.formula"]
  },
  tempHitPoints: {
    label: "LINKED.Preset.tempHitPoints",
    icon: "fa-solid fa-heart-circle-plus",
    fallback: "hitPoints",
    paths: ["attributes.hp.temp", "attributes.hp.tempmax"]
  },
  hitDice: {
    label: "LINKED.Preset.hitDice",
    icon: "fa-solid fa-dice-d20",
    paths: ["attributes.hd.spent"]
  },
  deathSaves: {
    label: "LINKED.Preset.deathSaves",
    icon: "fa-solid fa-skull",
    paths: ["attributes.death.success", "attributes.death.failure"]
  },
  armorClass: {
    label: "LINKED.Preset.armorClass",
    icon: "fa-solid fa-shield",
    paths: ["attributes.ac"]
  },
  movement: {
    label: "LINKED.Preset.movement",
    icon: "fa-solid fa-shoe-prints",
    paths: ["attributes.movement"]
  },
  senses: {
    label: "LINKED.Preset.senses",
    icon: "fa-solid fa-eye",
    fallback: "movement",
    paths: ["attributes.senses"]
  },
  spellSlots: {
    label: "LINKED.Preset.spellSlots",
    icon: "fa-solid fa-wand-sparkles",
    paths: ["spells"]
  },
  spellcasting: {
    label: "LINKED.Preset.spellcasting",
    icon: "fa-solid fa-book-skull",
    fallback: "spellSlots",
    paths: ["attributes.spellcasting"]
  },
  legendaryActions: {
    label: "LINKED.Preset.legendaryActions",
    icon: "fa-solid fa-crown",
    fallback: "legendary",
    paths: ["resources.legact"]
  },
  legendaryResistances: {
    label: "LINKED.Preset.legendaryResistances",
    icon: "fa-solid fa-chess-rook",
    fallback: "legendary",
    paths: ["resources.legres"]
  },
  lairActions: {
    label: "LINKED.Preset.lairActions",
    icon: "fa-solid fa-dungeon",
    fallback: "legendary",
    paths: ["resources.lair"]
  },
  exhaustion: {
    label: "LINKED.Preset.exhaustion",
    icon: "fa-solid fa-bed",
    fallback: "conditions",
    paths: ["attributes.exhaustion"]
  },
  inspiration: {
    label: "LINKED.Preset.inspiration",
    icon: "fa-solid fa-star",
    fallback: "conditions",
    paths: ["attributes.inspiration"]
  },
  currency: {
    label: "LINKED.Preset.currency",
    icon: "fa-solid fa-coins",
    paths: ["currency"]
  },
  resistances: {
    label: "LINKED.Preset.resistances",
    icon: "fa-solid fa-shield-halved",
    fallback: "traits",
    paths: ["traits.dr"]
  },
  immunities: {
    label: "LINKED.Preset.immunities",
    icon: "fa-solid fa-ban",
    fallback: "traits",
    paths: ["traits.di"]
  },
  vulnerabilities: {
    label: "LINKED.Preset.vulnerabilities",
    icon: "fa-solid fa-burst",
    fallback: "traits",
    paths: ["traits.dv"]
  },
  conditionImmunities: {
    label: "LINKED.Preset.conditionImmunities",
    icon: "fa-solid fa-virus-slash",
    fallback: "traits",
    paths: ["traits.ci"]
  },
  languages: {
    label: "LINKED.Preset.languages",
    icon: "fa-solid fa-language",
    fallback: "traits",
    paths: ["traits.languages"]
  },
  size: {
    label: "LINKED.Preset.size",
    icon: "fa-solid fa-up-down-left-right",
    fallback: "traits",
    paths: ["traits.size"]
  },
  damageModification: {
    label: "LINKED.Preset.damageModification",
    icon: "fa-solid fa-sliders",
    fallback: "traits",
    paths: ["traits.dm"]
  },
  important: {
    label: "LINKED.Preset.important",
    icon: "fa-solid fa-circle-exclamation",
    fallback: "traits",
    paths: ["traits.important"]
  },
  challenge: {
    label: "LINKED.Preset.challenge",
    icon: "fa-solid fa-skull-crossbones",
    fallback: "details",
    paths: ["details.cr", "details.xp"]
  },
  creatureType: {
    label: "LINKED.Preset.creatureType",
    icon: "fa-solid fa-paw",
    fallback: "details",
    paths: ["details.type"]
  },
  alignment: {
    label: "LINKED.Preset.alignment",
    icon: "fa-solid fa-scale-balanced",
    fallback: "details",
    paths: ["details.alignment"]
  },
  habitatTreasure: {
    label: "LINKED.Preset.habitatTreasure",
    icon: "fa-solid fa-mountain-sun",
    fallback: "details",
    paths: ["details.habitat", "details.treasure"]
  },
  biography: {
    label: "LINKED.Preset.biography",
    icon: "fa-solid fa-feather",
    paths: ["details.biography"]
  },
  personality: {
    label: "LINKED.Preset.personality",
    icon: "fa-solid fa-masks-theater",
    fallback: "biography",
    paths: ["details.ideal", "details.bond", "details.flaw", "details.trait"]
  },
  bonuses: {
    label: "LINKED.Preset.bonuses",
    icon: "fa-solid fa-plus",
    paths: ["bonuses"]
  }
};

/** Item types that can be linked, with their default mode. */
export const ITEM_TYPES = {
  feat: "sync",
  weapon: "off",
  equipment: "off",
  consumable: "off",
  tool: "off",
  loot: "off",
  container: "off",
  spell: "off",
  class: "off",
  subclass: "off",
  race: "off",
  background: "off"
};

/**
 * Item data that is shared (two-way) when an item type is set to "share". Everything else
 * on a shared item still flows source -> linked. Entries are regular expressions.
 */
export const SHARED_ITEM_PATHS = [
  /^system\.uses\.spent$/,
  /^system\.quantity$/,
  /^system\.activities\.[^.]+\.uses\.spent$/
];

/** Properties of an item that are never copied from the source. */
export const ITEM_LOCAL_KEYS = ["_id", "_stats", "sort", "folder", "ownership", "flags", "effects"];

export const DEFAULT_LINK = {
  source: "",
  presets: {},
  rules: [],
  items: { types: {}, exclude: [] },
  effects: "off"
};
