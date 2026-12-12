import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

interface AppConfig {
  lmStudio: { baseUrl: string; model: string; apiKey: string };
  tts: { baseUrl: string };
  filesDirectory: string;
  outputDirectory: string;
}

const configPath = path.resolve(process.cwd(), 'config.json');
const fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as AppConfig;

export const config = {
  ...fileConfig,
  port: Number(process.env.PORT ?? 3001),
  jwtSecret: process.env.JWT_SECRET ?? 'local-development-secret-change-me',
  filesDirectory: path.resolve(process.cwd(), fileConfig.filesDirectory),
  outputDirectory: path.resolve(process.cwd(), fileConfig.outputDirectory),
  lmStudio: {
    ...fileConfig.lmStudio,
    baseUrl: process.env.LM_STUDIO_BASE_URL ?? fileConfig.lmStudio.baseUrl,
    model: process.env.LM_STUDIO_MODEL ?? fileConfig.lmStudio.model,
    apiKey: process.env.LM_STUDIO_API_KEY ?? fileConfig.lmStudio.apiKey,
  },
  tts: {
    ...fileConfig.tts,
    baseUrl: process.env.TTS_BASE_URL ?? fileConfig.tts.baseUrl,
  },
};

fs.mkdirSync(config.filesDirectory, { recursive: true });
fs.mkdirSync(config.outputDirectory, { recursive: true });
