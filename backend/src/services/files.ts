import fs from 'node:fs/promises';
import path from 'node:path';
import pdfParse from 'pdf-parse';
import { query } from '../db';

const supportedSourceExtensions = new Set(['.pdf', '.txt', '.md', '.markdown', '.html', '.htm']);

export function isSupportedSource(filename: string): boolean {
  return supportedSourceExtensions.has(path.extname(filename).toLowerCase());
}

function stripHtml(value: string): string {
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

export async function extractText(filePath: string, filename: string): Promise<string> {
  const extension = path.extname(filename).toLowerCase();
  if (extension === '.pdf') {
    const parsed = await pdfParse(await fs.readFile(filePath));
    return parsed.text;
  }
  const text = await fs.readFile(filePath, 'utf8');
  return extension === '.html' || extension === '.htm' ? stripHtml(text) : text;
}

export async function collectChatContext(userId: number, chatId: number): Promise<string> {
  const messages = await query(
    `SELECT id, content, is_answer, weight
       FROM messages
      WHERE chat_id = $1
      ORDER BY created_at, id`,
    [chatId],
  );
  const relevantMessages = messages.rows.filter((message) => !message.is_answer && Number(message.weight) > 0);
  const relevantMessageIds = new Set(relevantMessages.map((message) => Number(message.id)));
  const files = await query(
    `SELECT id, original_name, path, message_id
       FROM files
      WHERE user_id = $1 AND chat_id = $2
        AND file_type_id = (SELECT id FROM file_types WHERE name = 'source')
      ORDER BY created_at, id`,
    [userId, chatId],
  );

  const sections: string[] = [];
  for (const message of relevantMessages) {
    sections.push(`Сообщение пользователя:\n${String(message.content)}`);
  }
  for (const file of files.rows) {
    if (file.message_id && !relevantMessageIds.has(Number(file.message_id))) continue;
    const text = await extractText(String(file.path), String(file.original_name));
    if (text.trim()) sections.push(`Содержимое файла «${file.original_name}»:\n${text}`);
  }
  return sections.join('\n\n---\n\n').slice(0, 180_000);
}
