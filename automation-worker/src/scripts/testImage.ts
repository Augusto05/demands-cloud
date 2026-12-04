import fs from 'node:fs';
import path from 'node:path';
import { generateHourlyCardPng } from '../imageGenerator.js';

const sample = [
  { hourIndex: 8, hourLabel: '08h - 09h', transferencias: 47, contasAbertas: 3, abandonos: 3 },
  { hourIndex: 9, hourLabel: '09h - 10h', transferencias: 29, contasAbertas: 1, abandonos: 6 },
  { hourIndex: 10, hourLabel: '10h - 11h', transferencias: 33, contasAbertas: 0, abandonos: 3 },
  { hourIndex: 11, hourLabel: '11h - 12h', transferencias: 37, contasAbertas: 2, abandonos: 2 },
  { hourIndex: 12, hourLabel: '12h - 13h', transferencias: 39, contasAbertas: 1, abandonos: 5 },
];

const img = await generateHourlyCardPng(sample);
const outDir = path.resolve(process.cwd(), 'debug');
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, 'sample-hourly-card.png');
fs.writeFileSync(outPath, img.buffer);
console.log(
  `PNG gerado com sucesso em: ${outPath} (${img.buffer.length} bytes, ${img.width}x${img.height}, thumb=${img.jpegThumbnail.length} chars)`
);
