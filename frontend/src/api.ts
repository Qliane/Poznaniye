export interface User {
  id: number;
  name: string;
  login: string;
  token: string;
}

export interface Voice {
  id: number;
  name: string;
  transcription: string;
  tts_model: string;
  is_baked: boolean;
  created_at: string;
}

export interface Chat {
  id: number;
  name: string;
  description: string;
  created_at: string;
  default_voice_id: number | null;
  voice_name: string | null;
  message_count: number;
}

export interface ChatMessage {
  id: number;
  content: string;
  is_answer: boolean;
  weight: number;
  created_at: string;
  files: Array<{ id: number; name: string; type?: string }>;
}

export interface ProcessingResult {
  id: number;
  status: 'processing' | 'ready' | 'error';
  error_message: string | null;
  file_id: number | null;
  file_name: string | null;
  created_at: string;
}

export interface ChatDetail extends Chat {
  messages: ChatMessage[];
  results: ProcessingResult[];
}

const tokenKey = 'poznanie.token';
export const getToken = () => localStorage.getItem(tokenKey);
export const setToken = (token: string | null) => {
  if (token) localStorage.setItem(tokenKey, token);
  else localStorage.removeItem(tokenKey);
};

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData) && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const response = await fetch(url, { ...init, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error ?? body.detail ?? `Ошибка HTTP ${response.status}`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const api = {
  login: (login: string, password: string) =>
    request<User>('/api/auth/login', { method: 'POST', body: JSON.stringify({ login, password }) }),
  register: (name: string, login: string, password: string) =>
    request<User>('/api/auth/register', { method: 'POST', body: JSON.stringify({ name, login, password }) }),
  me: () => request<Omit<User, 'token'>>('/api/me'),
  chats: () => request<Chat[]>('/api/chats'),
  createChat: (name: string, description: string, defaultVoiceId: number | null) =>
    request<Chat>('/api/chats', {
      method: 'POST',
      body: JSON.stringify({ name, description, defaultVoiceId }),
    }),
  chat: (id: number) => request<ChatDetail>(`/api/chats/${id}`),
  deleteChat: (id: number) => request<void>(`/api/chats/${id}`, { method: 'DELETE' }),
  setDefaultVoice: (chatId: number, voiceId: number | null) =>
    request(`/api/chats/${chatId}/default-voice`, {
      method: 'PATCH',
      body: JSON.stringify({ voiceId }),
    }),
  sendMessage: (chatId: number, content: string, files: File[]) => {
    const form = new FormData();
    form.append('content', content);
    files.forEach((file) => form.append('files', file));
    return request<{ userMessage: ChatMessage; answer: ChatMessage | null; warning?: string }>(
      `/api/chats/${chatId}/messages`,
      { method: 'POST', body: form },
    );
  },
  setMessageWeight: (chatId: number, messageId: number, weight: number) =>
    request(`/api/chats/${chatId}/messages/${messageId}`, {
      method: 'PATCH',
      body: JSON.stringify({ weight }),
    }),
  processChat: (chatId: number, voiceId: number | null) =>
    request<{ jobId: string; resultId: number }>(`/api/chats/${chatId}/process`, {
      method: 'POST',
      body: JSON.stringify({ voiceId }),
    }),
  voices: () => request<Voice[]>('/api/voices'),
  createVoice: (name: string, transcription: string, sample: File) => {
    const form = new FormData();
    form.append('name', name);
    form.append('transcription', transcription);
    form.append('ref_audio', sample);
    return request<Voice>('/api/voices', { method: 'POST', body: form });
  },
  bakeVoice: (id: number) => request(`/api/voices/${id}/bake`, { method: 'POST' }),
  updateVoice: (id: number, name: string, transcription: string, sample: File | null) => {
    const form = new FormData();
    form.append('name', name);
    form.append('transcription', transcription);
    if (sample) form.append('ref_audio', sample);
    return request(`/api/voices/${id}`, { method: 'PATCH', body: form });
  },
  deleteVoice: (id: number) => request<void>(`/api/voices/${id}`, { method: 'DELETE' }),
  loadVoiceSample: async (id: number) => {
    const headers = new Headers();
    const token = getToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const response = await fetch(`/api/voices/${id}/sample`, { headers });
    if (!response.ok) throw new Error('Не удалось загрузить образец голоса');
    const url = URL.createObjectURL(await response.blob());
    const audio = new Audio(url);
    return {
      audio,
      dispose: () => URL.revokeObjectURL(url),
    };
  },
  download: async (fileId: number, filename: string) => {
    const headers = new Headers();
    const token = getToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const response = await fetch(`/api/files/${fileId}/download`, { headers });
    if (!response.ok) throw new Error('Не удалось скачать файл');
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  },
};

export function connectSocket(onEvent: (event: Record<string, unknown>) => void) {
  const token = getToken();
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${scheme}//${location.host}/ws?token=${encodeURIComponent(token ?? '')}`);
  socket.onmessage = (event) => {
    try { onEvent(JSON.parse(event.data)); } catch { /* ignore malformed event */ }
  };
  return socket;
}
