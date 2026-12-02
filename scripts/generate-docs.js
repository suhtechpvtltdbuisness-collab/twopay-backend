import { writeFileSync } from 'node:fs';
import { generateDocs } from '../src/docs/generate.js';

for (const [file, content] of Object.entries(generateDocs())) {
  writeFileSync(file, content);
  console.log(`wrote ${file}`);
}
