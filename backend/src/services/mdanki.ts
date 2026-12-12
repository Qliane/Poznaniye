import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GeneratedDeck } from './llm';

const execFileAsync = promisify(execFile);

function safeName(name: string) {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim().slice(0, 100) || 'Колода';
}

function safeTag(tag: string) {
  return tag.trim().replace(/\s+/g, '_').replace(/[()[\]{}<>]/g, '') || 'Без_тега';
}

export async function createApkg(deck: GeneratedDeck, audioPaths: Map<string, string>, outputDirectory: string) {
  await fs.mkdir(outputDirectory, { recursive: true });
  const deckName = deck.deckName.replace(/\s+/g, ' ').trim() || 'Колода';
  const markdownPath = path.join(outputDirectory, `${safeName(deckName)}.md`);
  const apkgPath = path.join(outputDirectory, `${safeName(deckName)}.apkg`);
  const lines: string[] = [`# ${deckName}`, ''];

  for (const [index, card] of deck.cards.entries()) {
    lines.push(`## ${card.front}`);
    const frontAudio = audioPaths.get(`${index}:front`);
    const backAudio = audioPaths.get(`${index}:back`);
    if (frontAudio) lines.push(`[sound:media/${path.basename(frontAudio)}]`);
    lines.push('', '%', '', card.back);
    if (backAudio) lines.push(`[sound:media/${path.basename(backAudio)}]`);
    if (card.tags.length) lines.push(card.tags.map((tag) => `[#${safeTag(tag)}]`).join(' '));
    lines.push('', '');
  }
  await fs.writeFile(markdownPath, lines.join('\n'), 'utf8');

  const mdankiEntry = path.resolve(process.cwd(), 'node_modules', 'mdanki', 'src', 'index.js');
  try {
    await fs.access(mdankiEntry);
  } catch {
    throw new Error('MDAnki fork is not installed. Run `npm install` in the backend directory.');
  }
  await execFileAsync(process.execPath, [mdankiEntry, markdownPath, apkgPath], {
    cwd: process.cwd(),
    windowsHide: true,
    timeout: 60_000,
  });
  await fs.access(apkgPath);
  return { apkgPath, markdownPath };
}
