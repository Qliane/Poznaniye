import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config';

export async function getTtsModel() {
  const response = await fetch(`${config.tts.baseUrl}/model`);
  if (!response.ok) throw new Error(`TTS model info failed (${response.status})`);
  return response.json() as Promise<{ model: string; model_size: string }>;
}

export async function bakeVoice(key: string) {
  const response = await fetch(`${config.tts.baseUrl}/voices/${encodeURIComponent(key)}/bake`, { method: 'POST' });
  if (!response.ok) throw new Error(`TTS bake failed (${response.status}): ${await response.text()}`);
  return response.json() as Promise<{ model: string; model_size: string; prompt_path: string }>;
}

export async function synthesize(text: string, key: string, outputPath: string): Promise<void> {
  const response = await fetch(`${config.tts.baseUrl}/synthesize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key, text }),
  });
  if (!response.ok) throw new Error(`TTS synthesis failed (${response.status}): ${await response.text()}`);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, Buffer.from(await response.arrayBuffer()));
}

export async function registerTtsVoice(
  key: string,
  name: string,
  transcription: string,
  samplePath: string,
): Promise<void> {
  const body = new FormData();
  body.append('key', key);
  body.append('ref_text', transcription);
  body.append('x_vector_only_mode', 'false');
  const audio = await fs.readFile(samplePath);
  body.append('ref_audio', new Blob([audio]), name);
  const response = await fetch(`${config.tts.baseUrl}/voices`, { method: 'POST', body });
  if (!response.ok) throw new Error(`TTS voice registration failed (${response.status}): ${await response.text()}`);
}

export async function updateTtsVoice(key: string, transcription: string, samplePath?: string, filename?: string) {
  const body = new FormData();
  body.append('ref_text', transcription);
  if (samplePath) {
    const audio = await fs.readFile(samplePath);
    body.append('ref_audio', new Blob([audio]), filename ?? path.basename(samplePath));
  }
  const response = await fetch(`${config.tts.baseUrl}/voices/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body,
  });
  if (!response.ok) throw new Error(`TTS voice update failed (${response.status}): ${await response.text()}`);
}

export async function deleteTtsVoice(key: string) {
  const response = await fetch(`${config.tts.baseUrl}/voices/${encodeURIComponent(key)}`, { method: 'DELETE' });
  if (!response.ok) throw new Error(`TTS voice deletion failed (${response.status}): ${await response.text()}`);
}
