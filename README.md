# SWADE Better Effects — Codex usage guide

Use this guide when building or troubleshooting effects in Foundry VTT v14 with SWADE 6.x. Check the installed module versions and the active world before editing documents. Better Setting is required by the manifest. Other integrations depend on the modules installed in the world.

## Author and apply effects

1. For a reusable effect, use **Items → Create Item → Effect** and configure it in A.E.G.I.S. Save the effect before applying it. Reopen the item to edit its description or choose the Effect Builder or Manual Effect editor.
2. For a permanent feature of an edge, ancestry, power, or piece of gear, use **Add Effect** in that item's Effects tab. Use an item effect for features that should follow the item. For a temporary condition on one actor, create or apply an actor effect with its own duration.
3. Drag reusable effects onto an actor sheet or directly onto a token. Dropping on empty canvas does nothing. You can also drag an actor effect from a compendium actor into Items to make a reusable template.
4. Use the **Changes** search to find a behavior. Set its mode and value in **Preview**. The optional input beneath each change overrides its display name. Use **Conditions** on the individual change for automatic predicates. SWADE's **Conditional Effect** checkbox is a separate control.
5. Set **Duration** in rounds, minutes, or hours. Use **Onset** for a delay before activation. During the delay Foundry tracks a pending marker, and the effect's own duration starts when the real effect is applied. Leave Onset blank for immediate application. Onset visibility controls the marker. Preview visibility controls the active effect. Each dropdown sits next to its own **Hide from players** checkbox for GMs.

| Show mode | Token icon | SWADE HUD effect panel |
| --- | --- | --- |
| Show everywhere | Shown | Shown |
| Hide on token | Hidden | Shown |
| Hide completely | Hidden | Hidden |

**Hide from players** additionally hides the effect from non-GM UI surfaces that support the setting. It leaves the effect mechanically active. Treat it as display privacy when preparing descriptions and chat output.

## Flags and conditions

- Enter custom flags as a comma-separated list. The module normalizes them to lowercase with dashes. Use the searchable **Flag Library** in module settings to manage reusable names.
- Active effects contribute their generated name flag plus authored flags. Actor ancestry and size can provide automatic flags such as `elf`, `size0`, or `size-1`. Item flags can include the normalized item name and equipment state. Hand flags follow the actual equipped slot: `main-hand`, `off-hand`, or `two-hands`. Powers can contribute the Arcane field and `trapping-<name>` flags.
- Choose the flag source deliberately. **Effect owner has flag** checks the owner and can gate persistent changes. **Roll has flag** checks the current roll context. **Target has flag** checks the target being resolved. Item and attacker conditions check their respective documents. Opposed-roll predicates can inspect the initiating roll's flags.
- Nest **ALL (AND)** and **ANY (OR)** groups, and use **IF NOT** to negate a condition. A wildcard such as `sword*` matches flag prefixes. Roll-dependent conditions need a roll context, including negated conditions.
- **Flag Rules → Add** grants flags while the effect is active. **Flag Rules → Suppress** masks matching flags and can suppress effects carrying them. Suppressed fatigue also suppresses the penalty from the fatigue counter. The separate **Suppress** behavior can remove matching roll modifiers. Deactivate the granting effect when testing restoration.
- Inspect the roll's collapsed **Flags** accordion after a test roll. The GM-facing **Target flags** section is near the bottom of eligible cards. Useful context flags include `attack`, `damage`, `support`, `test`, `shake-off`, `opposed-roll`, `success`, `fail`, `critical-failure`, and `raise-1` (and higher raise counts). Power damage rolls use power and damage context. Initiative can contribute `card-face`, `card-number`, `card-joker`, and rank flags such as `card-king`.

## Recipes

| Goal | A.E.G.I.S. configuration |
| --- | --- |
| +4 Toughness against fire | **Derived Stats → Toughness → Add 4**, with **IF Roll has flag fire**. Put `fire` on the source item or action and verify the target's damage result. |
| +2 Armor unless invulnerable | **Armor → Add 2**, with **IF NOT Effect owner has flag armour-in-earth-invulnerable**. Test the actor's prepared Armor with the other effect enabled and disabled. |
| Dodge | **Other Stats → Modify targeting roll → Target Attack (Ranged)** with the desired penalty. Place the rule on the defender. |
| +1 Athletics against a grapple | Use **Skills → Athletics → Modifier → Add 1** and a condition matching the incoming grapple context. Check the initiating card's flags and the response card's modifier breakdown. |
| Bonus damage against vulnerable targets | Use **Global Modifiers → Damage → All Damage → Add**, with a formula such as `1d6x+2` and **IF Target has flag vulnerable**. Check the actual dice and target totals, particularly with multiple targets. |
| Ignore range and recoil penalties | Use **Better Effects → Suppress** with `range-penalty, recoil`, or replace `range-penalty` with specific bands such as `long-range`. |
| Reduce multi-action penalties | Use **Better Effects → MAP modifier → Add -1** to reduce the magnitude of each penalty by one, from −2/−4 to −1/−3. Add an owner flag condition for a stance-dependent benefit. |
| Add contextual instructions | Choose **Note** for the relevant attack, damage, or trait change and enter formatted text. Apply conditions to control when it appears at the bottom of the roll. |

Range flags are generated for targeted attacks with numeric short/medium/long ranges such as `3/6/12`. Each target gets its own band, including `extreme-range` beyond long range. `range-penalty` matches the modifier rows as a group. A weapon Trait action with positive **Shots Used** adds the `recoil` roll flag and links the action's negative Trait Modifier to recoil suppression. Suppression can remove the penalty while the triggering roll flag stays available for other predicates.

## Better Effects behaviors

- **Weakness, Resistance, Immunity.** Match the incoming flag. Verify damage using the same resolver the world uses during play. Matching immunity can notify the user and post to chat when a flagged roll targets the actor or a matching effect is applied.
- **Application.** Use an attack or applied-damage trigger such as successful attack, Shaken applied, or a wounds threshold. Choose a note, roll request, effect application, or macro. Where applicable, choose Target, Source, or Both. **Remove on Use** prompts to remove the effect after use. For poison that triggers on Shaken, test actual damage application and test a target with poison immunity.
- **Add Item.** Drop the source item or enter its UUID. Verify the reference by opening its icon or name. With **Equipped**, choose Default, Any hand, Main hand, or Off hand. If the requested hand is occupied, verify that the item goes to inventory.
- **Restrict.** Use the behavior's flag matching to restrict the relevant action or template workflow. Verify the specific action in the installed integration.
- **No Power Points.** Use the Power Preparation and Power Maintenance presets in the applicable SWADE workflow.
- **Light.** Open Foundry's light configuration from the behavior. An active actor effect can make the token emit light. Dropping a light-bearing item onto empty canvas as GM can create a tile and attached light that move together. Deleting the tile removes its light.
- **Sense.** Configure Vision Mode, angle, range, and detection modes separately. Blank Vision Range is unlimited for darkvision or See All and otherwise inherits the token's setting. Visor effects are visual. Thermal coloring and See Heat detection serve different purposes. Select one editable token in a Token Vision scene to preview on the canvas while adjusting settings. Save Sense, then save the effect.

## Lingering effects and roll requests

- Enable **Lingering** to configure a start- or end-of-turn check. End of turn is the default. **Following turns** skips the turn on which the effect was applied, including when that turn ends the round.
- Enter a trait or formula such as `1d6x+1`, a signed modifier, and the successes needed. Missing skills use an Unskilled Attempt. Set TN to **Value** (default 4) or **Opposed roll**. For opposed checks, enter one or more source traits. The system uses the highest eligible source trait including its modifiers, then rolls it to determine the TN. Apply the effect through a workflow that records the source actor and check that binding when troubleshooting.
- Configure failure and success outcomes, with optional critical failure and raise outcomes. Outcomes can include text, inherited-flag damage, and multiple linked effects. **Remove with Lingering Effect** links cleanup of a child effect to its parent. Multi-success progress is represented by a temporary effect with its own flag.
- Lingering requests are public and the outcome text and damage can appear with the requested roll. The reroll button offers free or Benny rerolls and shows the actor's Benny count. An unavailable Benny option is disabled.
- Use **Oppose roll** on a targeted trait roll card to pick one of the target's attributes or skills. The chooser has separate sections and search. The original roll total becomes the TN and its flag context is carried into the response. Damage cards omit this button.
- For standalone requests use the dice button in **Scene Controls → Token Controls** as GM or Assistant GM. Set the trait, TN, and flags. Selecting players sends the request privately to those players. Manage saved requests in the module's **Roll Requests** settings.

## Working with live documents and integrations

1. Inspect the source UUID, the applied effect, and the selected token's actor before changing anything. Unlinked tokens have synthetic actors. Inspect a generated example from the same installed version before constructing effect data programmatically.
2. Prefer A.E.G.I.S. or the module API to hand-authored Active Effect data. Access the API through `game.modules.get("swade-better-effects")?.api`. Use `openAegis`, `applyEffectTemplate(template, actor)`, `getFlags(document)`, and `getRollContext(message)`. Read [the API registration](scripts/main.mjs) and the implementation for argument contracts.
3. Preserve other modules' flags and SWADE data. A.E.G.I.S. stores per-change conditions in `flags["swade-better-effects"].conditions` with signatures derived from the saved change. Rebuild matching signatures if changing rows programmatically. Consult [predicate validation](scripts/rules.mjs), [the builder save path](scripts/editors.mjs), and [effect application](scripts/effects.mjs). Validate referenced Items and Effects with `fromUuid` and handle missing or inaccessible references.
4. With Better Combat, verify targeting and recoil in the native roll dialog, including different range bands in a single multi-target attack. For toggleable attachments with a linked world or compendium effect, edit the original source to update the linked projections. Check the attachment reference when an older snapshot does not follow edits.
5. With Targeted Damage, verify the displayed result and applied result against the same target. For example, 11 damage against Toughness 6 with a matching +4 Toughness bonus should cause Shaken only on a previously unshaken target. Test one matching and one nonmatching case and check that a reroll retains the relevant context.
6. Check passive changes on the actor sheet, roll modifiers in the dialog and breakdown, and target-specific effects after application. For timing rules test both an ordinary turn transition and a round rollover. For visibility test with both GM and player views. If editing module code, run `npm run check` and `npm test`, then verify the affected workflow in Foundry.
