# Linked Characters for D&D 5e

Adds a **Linked Character** actor type (`linked-characters.linked`) to the dnd5e system (6.1+, Foundry v14).
It is the stock NPC data model and NPC sheet with one extra **Linked** tab (GM only) where you pick a source
actor and decide what is derived from it.

## Install

Copy or junction this folder into `<Foundry data>/Data/modules/linked-characters`, enable it in your world, then
create an actor and choose **Linked Character**.

```powershell
New-Item -ItemType Junction -Path "$env:LOCALAPPDATA\FoundryVTT\Data\modules\linked-characters" -Target "G:\Smithy\modules\linked-characters"
```

## Modes

| Mode | Direction | Behaviour |
| --- | --- | --- |
| Off | none | Independent of the source. |
| Sync | source → linked | The linked value is overwritten whenever the source changes. |
| Share | both | One pool. Edits on the linked actor are redirected to the source, then mirrored back. |
| Formula | source → linked | Custom rules only. Evaluated against the source's roll data, e.g. `floor(@attributes.hp.max / 2)`. |

### Attributes & resources
One preset per group, each off / sync / share: the six ability scores individually, skills, tool proficiencies,
proficiency bonus, hit points, temporary hit points, hit dice, death saves, AC, movement, senses, spell slots,
spellcasting ability, legendary actions, legendary resistances, lair actions, exhaustion, inspiration, currency, damage
resistances / immunities / vulnerabilities, condition immunities, languages, size, damage modification, important NPC,
challenge & XP, creature type, alignment, habitat & treasure, biography, personality, bonuses.

Presets that used to be bigger groups (for example "abilities", "traits", "details") fall back to the old setting when
they have none of their own, so existing links keep working.

### Custom rules
Any document path: `system.attributes.hp.max`, `name`, `img`, `prototypeToken.texture.src`. `*` matches one path
segment (`system.abilities.*.value`).

### Items & features
Per item type, plus per-item overrides for any item on the source.

- **Sync**: the item definition (name, description, activities, effects) mirrors the source. Uses and quantity stay local.
- **Share**: uses and quantity are also pooled with the source item (Legendary Resistance, shared potions…).
- Items you add to the linked actor yourself are never touched, except for types set to Mirror. Copies keep the source item's ID.
- *Keep Items as Local* detaches copies so they become ordinary items.
- **Mirror** shares the whole item both ways: name, description, activities, effects, other modules' flags, uses and quantity.
  An edit on either copy is written to the other, an item created on the linked character (of a type set to Mirror) is created
  on the source too with the same ID, and deleting a mirrored item on either side asks first, then deletes both. Players who
  cannot edit the source ask the active GM to make the write. Use it when the same controls must work from both sheets, such as
  a summon's Manifest and Dismiss features. Equipped and attuned state are shared too, so mirror features rather than gear.
- **Passback** is the rule set for items the linked character owns itself. Per item type (Linked tab, "Passback") it is
  *Keep here*, *Pass back once* (a new item is created on the source, nothing links the two) or *Pass back and mirror* (same ID,
  edits and deletion shared). Rules apply when an item is added; "Pass back existing items now" applies them to items already
  there. On the Own Items tab each item has its own selector that overrides its type's rule and acts immediately.
  Players who cannot edit the source ask the active GM, who checks the rule before writing.
- **Linking an actor's own items:** on the "Own Items" tab (GM, or players when player access is Editable) each item has a link
  button that creates a copy on the source with the same ID and mirrors the two. Items linked this way are set to Mirror in
  the per-item overrides, and appear under "Mirrored with the source", where a button stops mirroring (both copies stay).
- **Per-item overrides** are split into one collapsible section per item type, and the list can be resized by dragging its
  bottom edge. Which sections are open and the height are remembered while the sheet is open.
- **Level gates:** each per-item override has an optional minimum and maximum source level. An item is only copied while
  the source's level is in range, and its copy is removed when it is not. Empty means no limit.

### Player access
The world setting "Player access to the Linked tab" sets what players who own a linked character see on it (GMs always have
full access, and users who do not own the actor see nothing):

- **Hidden** (default): no Linked tab.
- **Summary only:** the source, tether distance, last sync and number of copied items.
- **Read-only:** the full tab with every control disabled.
- **Editable:** the full tab. The source list and drag-and-drop are limited to actors the player owns.

The "Own Items" tab is always shown to owners.

### Auto-dismiss
When a source actor reaches 0 hit points, or gains the unconscious or dead status, its linked characters' tokens are
removed from every scene and a chat note is posted. They are not brought back when the source recovers. A linked
character whose own hit points follow the source (synced or shared) and reach 0 is dismissed the same way. The active GM
acts. Switch it off with the world setting "Dismiss linked characters when the source goes down".

### Tether
Set a tether distance on the Linked tab to keep the linked token within that distance (3D, including elevation) of its
source's token. It retraces the source's path behind it, goes round walls where there is room inside the tether, and
stops the source when it cannot. Players moving the linked token stop at the end of its tether; GMs are exempt unless
"Hold GMs to tethers" is on in the token tools.

The token tools have two GM toggles (client setting, off by default): **Hold GMs to tethers**, and **Linked token drags
its source**. With the second on, moving a linked token as the GM pulls its source's token along behind it, by the same
rules (it retraces the path, stays within the tether, goes round walls or refuses the move if it cannot). It takes
precedence over the first for the linked token.

### Presence effects
`flags.smithy-lib.presentWhile` on an effect (of an actor or one of its items) enables it while an actor has a token on any
scene, and disables it when the last token goes. The value is an actor ID, UUID or name, or `@linked`: every actor linked to
the effect's owner. For example, put `@linked` on a source's "Enhanced Bond" effect and it is on only while its linked
summon is on a scene. The active GM keeps them current. This is a Smithy Library feature, and `api.presence` exposes it.

### Tether options
- **Hold this token only:** the tether limits the linked token but never stops the source.
- **Bypass:** a macro's update or move can pass `ignoreTether: true`, or call `game.modules.get("linked-characters").api.suspendTether(ms)`.

### Dismiss
Each link has "Dismiss at 0 hit points": the token goes when its own hit points reach 0 even if they are not linked.

### Source hit points
When hit points are synced or shared, the source's maximum hit points win over the linked actor's own class and Constitution maths.

### Pulling Rift (Midi-QOL)
While a linked actor (a manifest blade, say) is on the scene, ranged attacks and area effects from foes are pulled to it.
Put the flag `flags.linked-characters.pullingRift` on an effect of the protected actor, ideally on an item that transfers
to it so it only applies while the item is held:

```json
{ "actor": "Vantablack Sabre", "range": 10 }
```

`actor` is the ID or name of the pulling actor and `range` is in scene units (default 10). Add `flags.smithy-lib.presentWhile`
= `@linked` on the same effect so it is only active while the token is on a scene.

- **Ranged attacks:** a target whose line from the attacker passes within range of the token (measured to its edge) is
  replaced by the token.
- **Areas:** an area placed within range of the token, or one that already includes it, is moved: circles and squares are
  centred on the token, cones and lines are turned to point at it. Targets are then picked again for the new area.
- Only foes of the protected actor (opposite token disposition) are redirected.

It uses the `midi-qol.preAoETargetConfirmation` hook, which runs after the area is placed and before targets are confirmed.
Only the geometry has been tested here, against real regions with a stand-in workflow; the hook has not been run with Midi-QOL.

### Consuming Abyss (Midi-QOL)
Spells that target or include a linked actor (a manifest blade) affect its protected actor instead. Put the flag
`flags.linked-characters.consumingAbyss` on an effect of the protected actor (and `flags.smithy-lib.presentWhile` =
`@linked` so it is only on while the token is on a scene):

```json
{ "actor": "Vantablack Sabre" }
```

If the protected actor has a spell slot of exactly the spell's level, her player is asked (the GM if no owner is online)
whether to spend it for **advantage on the save** (save spells) or **resistance to the spell's damage types**. The benefit
is a temporary effect that is removed when the workflow finishes (`midi-qol.RollComplete`). Cantrips and levels she has no
slot for are redirected without a prompt. Only spells from foes (opposite token disposition) are redirected. It runs right
after Pulling Rift in the same hook, so a spell pulled onto the blade is then passed on.

The advantage effect uses Midi's `flags.midi-qol.advantage.ability.save.all`; the resistance effect adds the damage types to
`system.traits.dr.value`. Tested with a stand-in workflow and a stubbed dialog, not with Midi-QOL itself.

### Charge strike (Midi-QOL)
On a hit with a chosen weapon, the wielder may spend charges for extra damage. Put this on an effect of the wielder:

```json
flags.linked-characters.chargeStrike = {
  "item": "Nightblood",
  "counter": { "actor": "Vantablack Sabre", "item": "Charges" },
  "type": "force",
  "cap": "@details.level"
}
```

`item` is the weapon (name or ID; leave out for any attack), `counter` is the feature holding the charges (an actor and item,
defaulting to the wielder), `type` is the damage type (force by default) and `cap` is the most that can be spent at once, a
formula (default the wielder's level). On each hit the wielder's player is asked how many to spend, from 0 up to the lesser
of the cap and the charges left. Spending raises the counter's `uses.spent` and adds that much damage of the chosen type to
the hit, worked out against the target's resistances.

**Oblivion:** a second flag on an effect of the same wielder, `flags.linked-characters.chargeStrikeUnlimited = { "actors":
["Vantablack Sabre"] }`, removes the cap and lets spells cast by the listed actors get the same charge spend, paid by the
wielder. Gate it by level with an effect on a level-gated feature.

### Hit point drain
`flags.linked-characters.hpDrain` = `{ "amount": "@attributes.prof" }` on an effect of an item (one that transfers to the
holder, so it only applies while the item is equipped). The holder loses that many hit points when they first equip the item
and at the start of each of their turns in combat while it is applied. It comes straight off current hit points (not
temporary hit points, not reduced by resistance) and stops at 0. Only the active GM applies it.

### Damage types (Midi-QOL)
Flags on an actor's active effects change damage types in the `midi-qol.preTargetDamageApplication` hook. Only the
active GM applies them, and they do nothing unless Midi-QOL is installed.

| Flag (on the effect) | Value | Effect |
| --- | --- | --- |
| `flags.linked-characters.damageDealtType` | `"fire"` | Damage the actor deals becomes that type. |
| `flags.linked-characters.damageTakenType` | `{ "to": "fire", "except": ["cold", "psychic"] }` | Damage the actor takes becomes `to`, except the listed types. |
| `flags.linked-characters.tempHpOnDealt` | `"@abilities.con.mod"` | When the actor deals fire damage, its temporary hit points are set to the result, replacing the old amount. |

| `flags.linked-characters.chargeOnDamage` | `{ "item": "Charges", "actor": "Vantablack Sabre" }` | Damage the actor takes is added to that item's counter (`uses.spent` goes down, never below 0). `actor` defaults to the actor taking the damage. |

| `flags.linked-characters.healOnDealt` | `{ "item": "Nightblood", "activity": "Charge Strike", "fraction": 0.5 }` | When the actor deals damage with that item and activity (names or IDs; leave out for any), it heals half the damage dealt (`fraction`, rounded down), or all of it if the hit dropped the target to 0. |

After the types change, what the target takes is recalculated with dnd5e's own resistance rules.

## How it works / limits

- All syncing runs on the **active GM's client**. Players editing a shared value are relayed through the GM via a socket;
  with no GM online the edit stays local and is overwritten at the next sync.
- Only world actors can be a source, and a linked character cannot link to another linked character.
- Actor-level Active Effects, token settings (other than via custom rules) and items nested through containers
  by reference are not specially handled.
- Source updates are debounced (150 ms), and every sync is a diff, so unchanged data is never rewritten.
- Public API: `game.modules.get("linked-characters").api.syncActor(actor)`.

## Status

Written against the dnd5e 6.1.2 source and checked for syntax, but **not yet exercised in a live world**.

## Install

In Foundry, open **Add-on Modules**, choose **Install Module**, and paste this manifest URL:

```
https://github.com/Mindblownlincoln/linked-characters/releases/latest/download/module.json
```

Foundry checks the same URL for updates. This module requires **Smithy Library**; Foundry offers to install it too.

To publish a new version, bump `version` in `module.json`, commit, then push a tag (`git tag v<version> && git push --tags`).
