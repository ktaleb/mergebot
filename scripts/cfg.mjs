#!/usr/bin/env node
// Shell helper for the workflows, reading the EFFECTIVE config (defaults filled in).
//   node cfg.mjs <config.json> get <dotted.key>      a value (strings raw, the rest JSON)
//   node cfg.mjs <config.json> floor <files.txt>     the tier the files set: 0, 1 or 2
//   node cfg.mjs <config.json> never <files.txt>     "<file>: <reason>" for the first never-list file, or nothing
//   node cfg.mjs <config.json> commands              the install + check commands, one per line, install first

import { readFileSync } from 'node:fs';
import { loadConfig, neverHit, tierFloor } from './config.mjs';

const [path, cmd, arg] = process.argv.slice(2);
const { config } = loadConfig(JSON.parse(readFileSync(path, 'utf8') || 'null'));
const files = () => readFileSync(arg, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);

if (cmd === 'get') {
  const v = arg.split('.').reduce((o, k) => (o == null ? o : o[k]), config);
  console.log(typeof v === 'string' ? v : JSON.stringify(v ?? null));
} else if (cmd === 'floor') console.log(tierFloor(files(), config));
else if (cmd === 'never') { const h = neverHit(files(), config); if (h) console.log(`${h.file}: ${h.reason}`); }
else if (cmd === 'commands') console.log([config.commands.install, ...config.commands.check].filter(Boolean).join('\n'));
else { console.error('usage: cfg.mjs <config.json> get|floor|never|commands'); process.exit(2); }
