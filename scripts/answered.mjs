#!/usr/bin/env node
// Has this head already been answered by a trusted record of `kind`?
//   node answered.mjs <pr> <head> verdict|fix   → prints yes or no
import { records } from './markers.mjs';

const [pr, head, kind] = process.argv.slice(2);
const recs = records(Number(pr));
const yes = recs.some((r) => r.data.head === head && (kind === 'verdict' ? r.kind === 'verdict' || r.kind === 'no-verdict' : r.kind === kind));
console.log(yes ? 'yes' : 'no');
