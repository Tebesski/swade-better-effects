import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";

const {ClassicLevel} = createRequire(import.meta.url)(process.argv[2] || "classic-level");
const names = ["Acid", "Bleed", "Bludgeoning", "Chaotic", "Cold", "Electricity", "Evil", "Fire", "Force", "Good",
  "Lawful", "Lightning", "Mental", "Negative", "Necrotic", "Nonlethal", "Piercing", "Poison", "Positive",
  "Precision", "Psychic", "Radiant", "Slashing", "Sonic", "Spirit", "Thunder", "Vitality", "Void"];
const db = new ClassicLevel(fileURLToPath(new URL("../packs/damage-types", import.meta.url)), {valueEncoding: "json"});
try {
  const records = [];
  for (const name of names) {
    const slug = name.toLowerCase();
    const id = ("sbe" + slug).padEnd(16, "0");
    const page = ("tag" + slug).padEnd(16, "0");
    records.push({type: "put", key: "!journal!" + id, value: {_id: id, name, pages: [page], flags: {}, ownership: {default: 2}}},
      {type: "put", key: "!journal.pages!" + id + "." + page, value: {_id: page, name, type: "text",
        text: {format: 1, content: "<p>Better Effects flag: <code>damage-" + slug + "</code></p>"}, sort: 0}});
  }
  await db.batch(records);
  await db.compactRange("!", "~");
} finally { await db.close(); }
