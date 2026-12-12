import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { WebSocket, WebSocketServer } from 'ws';
import { config } from './config';
import { initializeDatabase, query } from './db';
import { AuthRequest, authenticate } from './middleware/auth';
import { answerChat, createDeck } from './services/llm';
import { collectChatContext, isSupportedSource } from './services/files';
import { bakeVoice, deleteTtsVoice, getTtsModel, registerTtsVoice, synthesize, updateTtsVoice } from './services/tts';
import { createApkg } from './services/mdanki';

const app = express();
const server = http.createServer(app);
const webSockets = new WebSocketServer({ noServer: true });
const clients = new Map<number, Set<WebSocket>>();

app.use(cors());
app.use(express.json({ limit: '2mb' }));

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, config.filesDirectory),
  filename: (_req, file, callback) => callback(null, `${crypto.randomUUID()}${path.extname(file.originalname)}`),
});
const upload = multer({ storage, limits: { fileSize: 40 * 1024 * 1024, files: 20 } });
const allowedAudioExtensions = new Set(['.wav', '.mp3', '.flac', '.ogg', '.m4a', '.webm']);

function decodeMultipartFilename(filename: string): string {
  if ([...filename].some((character) => character.codePointAt(0)! > 0xff)) return filename;
  const decoded = Buffer.from(filename, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? filename : decoded;
}

function normalizeUploadedNames(req: Request, _res: Response, next: NextFunction) {
  const request = req as Request & { file?: Express.Multer.File; files?: Express.Multer.File[] };
  if (request.file) request.file.originalname = decodeMultipartFilename(request.file.originalname);
  if (Array.isArray(request.files)) {
    request.files.forEach((file) => { file.originalname = decodeMultipartFilename(file.originalname); });
  }
  next();
}

function sendToUser(userId: number, message: object) {
  const serialized = JSON.stringify(message);
  for (const client of clients.get(userId) ?? []) {
    if (client.readyState === WebSocket.OPEN) client.send(serialized);
  }
}

async function removeUploadedFiles(files: Express.Multer.File[]) {
  await Promise.all(files.map((file) => fs.promises.unlink(file.path).catch(() => undefined)));
}

async function removeStoredPath(filePath: string) {
  const resolved = path.resolve(filePath);
  const roots = [config.filesDirectory, config.outputDirectory].map((root) => path.resolve(root) + path.sep);
  if (!roots.some((root) => resolved.startsWith(root))) return;
  await fs.promises.unlink(resolved).catch(() => undefined);
}

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  try {
    const payload = jwt.verify(url.searchParams.get('token') ?? '', config.jwtSecret) as { userId: number };
    webSockets.handleUpgrade(request, socket, head, (webSocket) => {
      const connections = clients.get(payload.userId) ?? new Set<WebSocket>();
      connections.add(webSocket);
      clients.set(payload.userId, connections);
      webSocket.on('close', () => {
        connections.delete(webSocket);
        if (connections.size === 0) clients.delete(payload.userId);
      });
    });
  } catch {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
  }
});

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

app.post('/api/auth/register', async (req, res, next) => {
  try {
    const name = String(req.body?.name ?? '').trim();
    const login = String(req.body?.login ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    if (!name || !/^[a-z0-9_.-]{3,40}$/.test(login) || password.length < 8) {
      res.status(400).json({ error: 'Укажите имя, логин (от 3 символов) и пароль (от 8 символов)' });
      return;
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const inserted = await query(
      'INSERT INTO users(name, login, password_hash) VALUES ($1, $2, $3) RETURNING id, name, login',
      [name, login, passwordHash],
    );
    res.status(201).json({ ...inserted.rows[0], token: jwt.sign({ userId: Number(inserted.rows[0].id) }, config.jwtSecret) });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'Такой логин уже занят' });
      return;
    }
    next(error);
  }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const login = String(req.body?.login ?? '').trim().toLowerCase();
    const result = await query('SELECT id, name, login, password_hash FROM users WHERE login = $1', [login]);
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(String(req.body?.password ?? ''), String(user.password_hash)))) {
      res.status(401).json({ error: 'Неверный логин или пароль' });
      return;
    }
    res.json({
      id: user.id,
      name: user.name,
      login: user.login,
      token: jwt.sign({ userId: Number(user.id) }, config.jwtSecret),
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/me', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const result = await query('SELECT id, name, login FROM users WHERE id = $1', [req.userId]);
    if (!result.rows[0]) {
      res.status(404).json({ error: 'Пользователь не найден' });
      return;
    }
    res.json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});

app.get('/api/chats', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const result = await query(
      `SELECT c.id, c.name, c.description, c.created_at, c.default_voice_id,
              v.name AS voice_name,
              (SELECT count(*)::int FROM messages m WHERE m.chat_id = c.id) AS message_count
         FROM chats c LEFT JOIN voices v ON v.id = c.default_voice_id
        WHERE c.user_id = $1 ORDER BY c.created_at DESC, c.id DESC`,
      [req.userId],
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
});

app.post('/api/chats', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const name = String(req.body?.name ?? '').trim();
    const description = String(req.body?.description ?? '').trim();
    const voiceId = req.body?.defaultVoiceId ? Number(req.body.defaultVoiceId) : null;
    if (!name) {
      res.status(400).json({ error: 'Введите название чата' });
      return;
    }
    if (voiceId) {
      const voice = await query('SELECT id FROM voices WHERE id = $1 AND user_id = $2', [voiceId, req.userId]);
      if (!voice.rowCount) {
        res.status(400).json({ error: 'Голос не найден' });
        return;
      }
    }
    const result = await query(
      `INSERT INTO chats(user_id, name, description, default_voice_id)
       VALUES ($1, $2, $3, $4) RETURNING id, name, description, default_voice_id, created_at`,
      [req.userId, name, description, voiceId],
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});

app.get('/api/chats/:chatId', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const chatId = Number(req.params.chatId);
    const chat = await query(
      `SELECT c.*, v.name AS voice_name FROM chats c
       LEFT JOIN voices v ON v.id = c.default_voice_id WHERE c.id = $1 AND c.user_id = $2`,
      [chatId, req.userId],
    );
    if (!chat.rows[0]) {
      res.status(404).json({ error: 'Чат не найден' });
      return;
    }
    const messages = await query(
      `SELECT m.id, m.content, m.is_answer, m.weight, m.created_at,
              COALESCE(json_agg(json_build_object('id', f.id, 'name', f.original_name, 'type', ft.name))
                FILTER (WHERE f.id IS NOT NULL), '[]') AS files
         FROM messages m
         LEFT JOIN files f ON f.message_id = m.id
         LEFT JOIN file_types ft ON ft.id = f.file_type_id
        WHERE m.chat_id = $1 GROUP BY m.id ORDER BY m.created_at, m.id`,
      [chatId],
    );
    const results = await query(
      `SELECT r.id, r.status, r.error_message, r.created_at, r.llm_model,
              f.id AS file_id, f.original_name AS file_name
         FROM processing_results r LEFT JOIN files f ON f.id = r.output_file_id
        WHERE r.chat_id = $1 ORDER BY r.created_at DESC`,
      [chatId],
    );
    const normalizedMessages = messages.rows.map((message) => ({
      ...message,
      files: Array.isArray(message.files)
        ? (message.files as Array<{ id: number; name: string; type: string }>).map((file) => ({
          ...file,
          name: decodeMultipartFilename(file.name),
        }))
        : [],
    }));
    res.json({ ...chat.rows[0], messages: normalizedMessages, results: results.rows });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/chats/:chatId', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const chatId = Number(req.params.chatId);
    const storedFiles = await query(
      'SELECT path FROM files WHERE chat_id = $1 AND user_id = $2',
      [chatId, req.userId],
    );
    const deleted = await query('DELETE FROM chats WHERE id = $1 AND user_id = $2 RETURNING id', [
      chatId, req.userId,
    ]);
    if (!deleted.rowCount) {
      res.status(404).json({ error: 'Чат не найден' });
      return;
    }
    await Promise.all(storedFiles.rows.map((file) => removeStoredPath(String(file.path))));
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post('/api/chats/:chatId/messages', authenticate, upload.array('files', 20), normalizeUploadedNames, async (req: AuthRequest, res, next) => {
  const uploadedFiles = (req.files ?? []) as Express.Multer.File[];
  try {
    const chatId = Number(req.params.chatId);
    const chat = await query('SELECT id FROM chats WHERE id = $1 AND user_id = $2', [chatId, req.userId]);
    if (!chat.rowCount) {
      res.status(404).json({ error: 'Чат не найден' });
      return;
    }
    for (const file of uploadedFiles) {
      if (!isSupportedSource(file.originalname)) {
        await removeUploadedFiles(uploadedFiles);
        res.status(400).json({ error: `Формат файла «${file.originalname}» не поддерживается` });
        return;
      }
    }
    const content = String(req.body?.content ?? '').trim();
    if (!content && uploadedFiles.length === 0) {
      res.status(400).json({ error: 'Введите сообщение или прикрепите файл' });
      return;
    }
    const inserted = await query(
      'INSERT INTO messages(chat_id, content, is_answer, weight) VALUES ($1, $2, false, 10) RETURNING *',
      [chatId, content],
    );
    const message = inserted.rows[0];
    for (const file of uploadedFiles) {
      await query(
        `INSERT INTO files(user_id, chat_id, message_id, file_type_id, original_name, path)
         VALUES ($1, $2, $3, (SELECT id FROM file_types WHERE name = 'source'), $4, $5)`,
        [req.userId, chatId, message.id, file.originalname, file.path],
      );
    }
    const history = await query(
      'SELECT content, is_answer FROM messages WHERE chat_id = $1 AND id <> $2 ORDER BY created_at, id',
      [chatId, message.id],
    );
    try {
      const response = await answerChat(
        history.rows.map((item) => ({
          content: String(item.content),
          is_answer: Boolean(item.is_answer),
        })),
        content || uploadedFiles.map((file) => file.originalname).join(', '),
      );
      await query('UPDATE messages SET weight = $1 WHERE id = $2', [response.weight, message.id]);
      const answer = await query(
        'INSERT INTO messages(chat_id, content, is_answer, weight) VALUES ($1, $2, true, 0) RETURNING *',
        [chatId, response.answer],
      );
      const messageFiles = await query(
        `SELECT id, original_name FROM files WHERE message_id = $1 ORDER BY id`,
        [message.id],
      );
      res.status(201).json({ userMessage: { ...message, files: messageFiles.rows }, answer: answer.rows[0] });
    } catch (llmError) {
      console.error('Chat assistant request failed', llmError);
      res.status(201).json({
        userMessage: message,
        answer: null,
        warning: 'Сообщение сохранено, но ответ не получен. Попробуйте ещё раз позже.',
      });
    }
  } catch (error) {
    next(error);
  }
});

app.patch('/api/chats/:chatId/messages/:messageId', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const weight = Number(req.body?.weight);
    if (!Number.isInteger(weight) || weight < 0 || weight > 10) {
      res.status(400).json({ error: 'Вес сообщения должен быть целым числом от 0 до 10' });
      return;
    }
    const updated = await query(
      `UPDATE messages m SET weight = $1
        FROM chats c
       WHERE m.id = $2 AND m.chat_id = c.id AND c.id = $3 AND c.user_id = $4
       RETURNING m.id, m.weight`,
      [weight, Number(req.params.messageId), Number(req.params.chatId), req.userId],
    );
    if (!updated.rowCount) {
      res.status(404).json({ error: 'Сообщение не найдено' });
      return;
    }
    res.json(updated.rows[0]);
  } catch (error) {
    next(error);
  }
});

app.get('/api/voices', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const voices = await query(
      `SELECT id, name, transcription, tts_model, baked_model, created_at,
              (baked_model IS NOT NULL) AS is_baked
         FROM voices WHERE user_id = $1 ORDER BY created_at DESC`,
      [req.userId],
    );
    let currentModel: { model: string; model_size: string } | null = null;
    try { currentModel = await getTtsModel(); } catch { /* model status is not required to browse saved voices */ }
    res.json(voices.rows.map((voice) => ({
      ...voice,
      is_baked: currentModel
        ? voice.baked_model === `${currentModel.model}|${currentModel.model_size}`
        : Boolean(voice.baked_model),
    })));
  } catch (error) {
    next(error);
  }
});

app.get('/api/voices/:voiceId/sample', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const sample = await query(
      `SELECT f.path FROM voices v
       JOIN voice_files vf ON vf.voice_id = v.id AND vf.role = 'sample'
       JOIN files f ON f.id = vf.file_id
       WHERE v.id = $1 AND v.user_id = $2`,
      [Number(req.params.voiceId), req.userId],
    );
    if (!sample.rows[0] || !fs.existsSync(String(sample.rows[0].path))) {
      res.status(404).json({ error: 'Образец голоса не найден' });
      return;
    }
    res.sendFile(path.resolve(String(sample.rows[0].path)));
  } catch (error) {
    next(error);
  }
});

app.post('/api/voices', authenticate, upload.single('ref_audio'), normalizeUploadedNames, async (req: AuthRequest, res, next) => {
  const file = req.file;
  try {
    const name = String(req.body?.name ?? '').trim();
    const transcription = String(req.body?.transcription ?? '').trim();
    if (!file || !name || !transcription) {
      if (file) await removeUploadedFiles([file]);
      res.status(400).json({ error: 'Нужны название, транскрипция и аудиофайл' });
      return;
    }
    if (!allowedAudioExtensions.has(path.extname(file.originalname).toLowerCase())) {
      await removeUploadedFiles([file]);
      res.status(400).json({ error: 'Поддерживаются аудиофайлы WAV, MP3, FLAC, OGG, M4A и WEBM' });
      return;
    }
    const key = `u${req.userId}-${crypto.randomUUID()}`;
    const ttsModel = await getTtsModel();
    await registerTtsVoice(key, file.originalname, transcription, file.path);
    const created = await query(
      `INSERT INTO voices(user_id, name, transcription, tts_model, tts_key)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, name, transcription, tts_model, created_at`,
      [req.userId, name, transcription, ttsModel.model_size, key],
    );
    const voiceId = created.rows[0].id;
    const fileRow = await query(
      `INSERT INTO files(user_id, file_type_id, original_name, path)
       VALUES ($1, (SELECT id FROM file_types WHERE name = 'voice_sample'), $2, $3)
       RETURNING id`,
      [req.userId, file.originalname, file.path],
    );
    await query(
      "INSERT INTO voice_files(voice_id, file_id, role) VALUES ($1, $2, 'sample')",
      [voiceId, fileRow.rows[0].id],
    );
    res.status(201).json({ ...created.rows[0], is_baked: false });
  } catch (error) {
    next(error);
  }
});

app.post('/api/voices/:voiceId/bake', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const voice = await query('SELECT * FROM voices WHERE id = $1 AND user_id = $2', [
      Number(req.params.voiceId), req.userId,
    ]);
    if (!voice.rows[0]) {
      res.status(404).json({ error: 'Голос не найден' });
      return;
    }
    const result = await bakeVoice(String(voice.rows[0].tts_key));
    const bakedModel = `${result.model}|${result.model_size}`;
    await query(
      'UPDATE voices SET baked_model = $1, tts_model = $2 WHERE id = $3',
      [bakedModel, result.model_size, voice.rows[0].id],
    );
    const existingPrompt = await query(
      `SELECT f.id FROM voice_files vf JOIN files f ON f.id = vf.file_id
        WHERE vf.voice_id = $1 AND vf.role = 'prompt'`,
      [voice.rows[0].id],
    );
    const promptFile = existingPrompt.rows[0]
      ? await query(
        'UPDATE files SET original_name = $1, path = $2 WHERE id = $3 RETURNING id',
        [`${voice.rows[0].name}.prompt.pt`, result.prompt_path, existingPrompt.rows[0].id],
      )
      : await query(
        `INSERT INTO files(user_id, file_type_id, original_name, path)
         VALUES ($1, (SELECT id FROM file_types WHERE name = 'voice_prompt'), $2, $3)
         RETURNING id`,
        [req.userId, `${voice.rows[0].name}.prompt.pt`, result.prompt_path],
      );
    await query(
      `INSERT INTO voice_files(voice_id, file_id, role) VALUES ($1, $2, 'prompt')
       ON CONFLICT (voice_id, role) DO UPDATE SET file_id = EXCLUDED.file_id`,
      [voice.rows[0].id, promptFile.rows[0].id],
    );
    res.json({ id: voice.rows[0].id, is_baked: true, baked_model: bakedModel });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/voices/:voiceId', authenticate, upload.single('ref_audio'), normalizeUploadedNames, async (req: AuthRequest, res, next) => {
  try {
    const voiceId = Number(req.params.voiceId);
    const name = String(req.body?.name ?? '').trim();
    const transcription = String(req.body?.transcription ?? '').trim();
    if (!name || !transcription) {
      res.status(400).json({ error: 'Название и транскрипция обязательны' });
      return;
    }
    const voiceResult = await query('SELECT * FROM voices WHERE id = $1 AND user_id = $2', [voiceId, req.userId]);
    const voice = voiceResult.rows[0];
    if (!voice) {
      res.status(404).json({ error: 'Голос не найден' });
      return;
    }
    const sample = await query(
      `SELECT f.id, f.path FROM voice_files vf JOIN files f ON f.id = vf.file_id
        WHERE vf.voice_id = $1 AND vf.role = 'sample'`,
      [voiceId],
    );
    const uploaded = req.file as Express.Multer.File | undefined;
    if (uploaded && !allowedAudioExtensions.has(path.extname(uploaded.originalname).toLowerCase())) {
      await removeUploadedFiles([uploaded]);
      res.status(400).json({ error: 'Поддерживаются аудиофайлы WAV, MP3, FLAC, OGG, M4A и WEBM' });
      return;
    }
    await updateTtsVoice(
      String(voice.tts_key),
      transcription,
      uploaded?.path,
      uploaded?.originalname,
    );
    await query(
      'UPDATE voices SET name = $1, transcription = $2, baked_model = NULL WHERE id = $3',
      [name, transcription, voiceId],
    );
    if (uploaded && sample.rows[0]) {
      if (String(sample.rows[0].path) !== uploaded.path) {
        await removeStoredPath(String(sample.rows[0].path));
      }
      await query(
        'UPDATE files SET path = $1, original_name = $2 WHERE id = $3',
        [uploaded.path, uploaded.originalname, sample.rows[0].id],
      );
    }
    await query(
      `DELETE FROM files
        WHERE id IN (SELECT file_id FROM voice_files WHERE voice_id = $1 AND role = 'prompt')`,
      [voiceId],
    );
    res.json({ id: voiceId, name, transcription, tts_model: voice.tts_model, is_baked: false });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/voices/:voiceId', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const voice = await query('SELECT id, tts_key FROM voices WHERE id = $1 AND user_id = $2', [
      Number(req.params.voiceId), req.userId,
    ]);
    if (!voice.rows[0]) {
      res.status(404).json({ error: 'Голос не найден' });
      return;
    }
    await deleteTtsVoice(String(voice.rows[0].tts_key));
    const voiceFiles = await query(
      `SELECT f.path FROM files f JOIN voice_files vf ON vf.file_id = f.id
        WHERE vf.voice_id = $1`,
      [voice.rows[0].id],
    );
    await query(
      `DELETE FROM files
        WHERE id IN (SELECT file_id FROM voice_files WHERE voice_id = $1)`,
      [voice.rows[0].id],
    );
    await Promise.all(voiceFiles.rows.map(async (file) => {
      try { await fs.promises.unlink(String(file.path)); } catch { /* a missing upload is harmless */ }
    }));
    await query('DELETE FROM voices WHERE id = $1 AND user_id = $2', [voice.rows[0].id, req.userId]);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.patch('/api/chats/:chatId/default-voice', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const chatId = Number(req.params.chatId);
    const voiceId = req.body?.voiceId == null ? null : Number(req.body.voiceId);
    if (voiceId) {
      const voice = await query(
        'SELECT id FROM voices WHERE id = $1 AND user_id = $2 AND baked_model IS NOT NULL',
        [voiceId, req.userId],
      );
      if (!voice.rowCount) {
        res.status(400).json({ error: 'Выберите запечённый голос' });
        return;
      }
    }
    const updated = await query(
      `UPDATE chats SET default_voice_id = $1 WHERE id = $2 AND user_id = $3
       RETURNING id, default_voice_id`,
      [voiceId, chatId, req.userId],
    );
    if (!updated.rowCount) {
      res.status(404).json({ error: 'Чат не найден' });
      return;
    }
    res.json(updated.rows[0]);
  } catch (error) {
    next(error);
  }
});

app.post('/api/chats/:chatId/process', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const chatId = Number(req.params.chatId);
    const hasVoiceOverride = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'voiceId');
    const requestedVoiceId = req.body?.voiceId == null || req.body.voiceId === ''
      ? null
      : Number(req.body.voiceId);
    if (requestedVoiceId !== null && (!Number.isSafeInteger(requestedVoiceId) || requestedVoiceId < 1)) {
      res.status(400).json({ error: 'Некорректный идентификатор голоса' });
      return;
    }
    const chatResult = await query(
      'SELECT * FROM chats WHERE id = $1 AND user_id = $2',
      [chatId, req.userId],
    );
    const chat = chatResult.rows[0];
    if (!chat) {
      res.status(404).json({ error: 'Чат не найден' });
      return;
    }
    const voiceId = hasVoiceOverride ? requestedVoiceId : (chat.default_voice_id ? Number(chat.default_voice_id) : null);
    let voiceKey: string | null = null;
    if (voiceId !== null) {
      const selectedVoice = await query(
        'SELECT tts_key, baked_model FROM voices WHERE id = $1 AND user_id = $2',
        [voiceId, req.userId],
      );
      if (!selectedVoice.rows[0]) {
        res.status(400).json({ error: 'Выбранный голос не найден' });
        return;
      }
      if (!selectedVoice.rows[0].baked_model) {
        res.status(400).json({ error: 'Сначала запеките выбранный голос' });
        return;
      }
      try {
        const currentModel = await getTtsModel();
        if (selectedVoice.rows[0].baked_model !== `${currentModel.model}|${currentModel.model_size}`) {
          res.status(400).json({ error: 'Модель Qwen TTS изменилась. Запеките голос заново.' });
          return;
        }
      } catch (error) {
        console.error('Qwen TTS model check failed', error);
        res.status(503).json({ error: 'Не удалось проверить голос для озвучки. Попробуйте запечь его повторно.' });
        return;
      }
      voiceKey = String(selectedVoice.rows[0].tts_key);
    }
    const context = await collectChatContext(Number(req.userId), chatId);
    if (!context.trim()) {
      res.status(400).json({ error: 'В чате нет сообщений или файлов, относящихся к колоде' });
      return;
    }
    const inProgress = await query(
      "SELECT id FROM processing_results WHERE chat_id = $1 AND status = 'processing' LIMIT 1",
      [chatId],
    );
    if (inProgress.rowCount) {
      res.status(409).json({ error: 'Обработка этого чата уже выполняется' });
      return;
    }
    const created = await query(
      `INSERT INTO processing_results(chat_id, status, llm_model)
       VALUES ($1, 'processing', $2) RETURNING id`,
      [chatId, config.lmStudio.model],
    );
    const resultId = Number(created.rows[0].id);
    const jobId = crypto.randomUUID();
    res.status(202).json({ jobId, resultId });

    void runProcessing({
      userId: Number(req.userId),
      chatId,
      resultId,
      jobId,
      chatName: String(chat.name),
      context,
      voiceKey,
    });
  } catch (error) {
    next(error);
  }
});

async function runProcessing(job: {
  userId: number;
  chatId: number;
  resultId: number;
  jobId: string;
  chatName: string;
  context: string;
  voiceKey: string | null;
}) {
  const jobDirectory = path.join(config.outputDirectory, job.jobId);
  const mediaDirectory = path.join(jobDirectory, 'media');
  try {
    fs.mkdirSync(mediaDirectory, { recursive: true });
    sendToUser(job.userId, { type: 'log', level: 'info', jobId: job.jobId, message: 'Анализирую материалы и подготавливаю карточки…' });
    const deck = await createDeck(job.context, job.chatName);
    const audioPaths = new Map<string, string>();
    const total = deck.cards.length * (job.voiceKey ? 2 : 0);
    let current = 0;
    if (job.voiceKey) {
      for (const [index, card] of deck.cards.entries()) {
        for (const side of ['front', 'back'] as const) {
          current += 1;
          sendToUser(job.userId, {
            type: 'progress', jobId: job.jobId, current, total,
            message: `Озвучиваю карточку ${index + 1}/${deck.cards.length}`,
          });
          const audioPath = path.join(mediaDirectory, `card-${index + 1}-${side}.wav`);
          await synthesize(
            side === 'front' ? (card.frontAudioText ?? card.front) : (card.backAudioText ?? card.back),
            job.voiceKey,
            audioPath,
          );
          audioPaths.set(`${index}:${side}`, audioPath);
        }
      }
    }
    sendToUser(job.userId, { type: 'log', level: 'info', jobId: job.jobId, message: 'Создаю файл Anki…' });
    const artifact = await createApkg(deck, audioPaths, jobDirectory);
    const file = await query(
      `INSERT INTO files(user_id, chat_id, file_type_id, original_name, path)
       VALUES ($1, $2, (SELECT id FROM file_types WHERE name = 'apkg'), $3, $4)
       RETURNING id`,
      [job.userId, job.chatId, path.basename(artifact.apkgPath), artifact.apkgPath],
    );
    await query(
      `UPDATE processing_results
          SET status = 'ready', content = $1, output_file_id = $2
        WHERE id = $3`,
      [JSON.stringify(deck), file.rows[0].id, job.resultId],
    );
    sendToUser(job.userId, {
      type: 'done',
      jobId: job.jobId,
      resultId: job.resultId,
      chatId: job.chatId,
      downloadUrl: `/api/files/${file.rows[0].id}/download`,
      filename: path.basename(artifact.apkgPath),
    });
  } catch (error) {
    console.error(`Deck processing failed (job ${job.jobId})`, error);
    const message = 'Не удалось завершить обработку. Проверьте подключения и попробуйте ещё раз.';
    await query(
      `UPDATE processing_results SET status = 'error', error_message = $1 WHERE id = $2`,
      [message, job.resultId],
    ).catch(() => undefined);
    sendToUser(job.userId, { type: 'error', jobId: job.jobId, resultId: job.resultId, message });
  }
}

app.get('/api/files/:fileId/download', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const result = await query(
      `SELECT f.path, f.original_name FROM files f
       WHERE f.id = $1 AND f.user_id = $2`,
      [Number(req.params.fileId), req.userId],
    );
    const file = result.rows[0];
    if (!file || !fs.existsSync(String(file.path))) {
      res.status(404).json({ error: 'Файл не найден' });
      return;
    }
    res.download(String(file.path), decodeMultipartFilename(String(file.original_name)));
  } catch (error) {
    next(error);
  }
});

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(error);
  const status = (error as { status?: number }).status ?? 500;
  res.status(status).json({ error: status === 500 ? 'Внутренняя ошибка сервера' : (error as Error).message });
});

async function start() {
  await initializeDatabase();
  server.listen(config.port, () => {
    console.info(`Poznanie backend listening on http://localhost:${config.port}`);
  });
}

void start().catch((error) => {
  console.error('Failed to start backend:', error);
  process.exitCode = 1;
});
