import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  api, Chat, ChatDetail, ChatMessage, connectSocket, getToken, ProcessingResult,
  setToken, User, Voice,
} from './api';

type Screen = 'chats' | 'chat' | 'voices';
type Log = { id: number; text: string; level: string; time: string };
type ChatTimelineEntry =
  | { type: 'message'; id: number; createdAt: string; message: ChatMessage }
  | { type: 'result'; id: number; createdAt: string; result: ProcessingResult };

const relevanceOptions = [
  { value: 'excluded', weight: 0, label: 'Не учитывать' },
  { value: 'low', weight: 2, label: 'Низкая' },
  { value: 'medium', weight: 5, label: 'Средняя' },
  { value: 'high', weight: 8, label: 'Высокая' },
  { value: 'critical', weight: 10, label: 'Очень высокая' },
];

function relevanceLevel(weight: number) {
  if (weight === 0) return 'excluded';
  if (weight <= 3) return 'low';
  if (weight <= 7) return 'medium';
  if (weight <= 9) return 'high';
  return 'critical';
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [screen, setScreen] = useState<Screen>('chats');
  const [chats, setChats] = useState<Chat[]>([]);
  const [voices, setVoices] = useState<Voice[]>([]);
  const [chat, setChat] = useState<ChatDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [jobCollapsed, setJobCollapsed] = useState(false);
  const [socketConnected, setSocketConnected] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0, message: '' });
  const [logs, setLogs] = useState<Log[]>([]);
  const [error, setError] = useState('');
  const [modal, setModal] = useState<'new' | 'process' | null>(null);
  const [voiceForProcess, setVoiceForProcess] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [draft, setDraft] = useState('');
  const logId = useRef(0);
  const logEnd = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const activeAudio = useRef<{ voiceId: number; audio: HTMLAudioElement; dispose: () => void } | null>(null);
  const playbackRequest = useRef(0);
  const [newChatName, setNewChatName] = useState('');
  const [newChatDescription, setNewChatDescription] = useState('');
  const [newChatVoice, setNewChatVoice] = useState('');
  const [voiceName, setVoiceName] = useState('');
  const [voiceText, setVoiceText] = useState('');
  const [voiceSample, setVoiceSample] = useState<File | null>(null);
  const [addingVoice, setAddingVoice] = useState(false);
  const [bakingVoice, setBakingVoice] = useState<number | null>(null);
  const [playingVoice, setPlayingVoice] = useState<number | null>(null);
  const [editingVoice, setEditingVoice] = useState<Voice | null>(null);
  const [editedVoiceName, setEditedVoiceName] = useState('');
  const [editedVoiceText, setEditedVoiceText] = useState('');
  const [editedVoiceSample, setEditedVoiceSample] = useState<File | null>(null);

  const addLog = useCallback((text: string, level = 'info') => {
    setLogs((items) => [...items.slice(-99), {
      id: ++logId.current, text, level, time: new Date().toLocaleTimeString(),
    }]);
  }, []);

  const refreshLists = useCallback(async () => {
    const [nextChats, nextVoices] = await Promise.all([api.chats(), api.voices()]);
    setChats(nextChats);
    setVoices(nextVoices);
  }, []);

  const refreshChat = useCallback(async (id: number) => {
    const next = await api.chat(id);
    setChat(next);
    return next;
  }, []);

  useEffect(() => {
    if (!getToken()) {
      setAuthReady(true);
      return;
    }
    api.me()
      .then((current) => setUser({ ...current, token: getToken() ?? '' }))
      .catch(() => setToken(null))
      .finally(() => setAuthReady(true));
  }, []);

  useEffect(() => {
    if (!user) return;
    refreshLists().catch((e) => setError(e.message));
    const socket = connectSocket((event) => {
      const type = String(event.type ?? '');
      if (type === 'log') addLog(String(event.message ?? ''), String(event.level ?? 'info'));
      if (type === 'progress') {
        setProgress({
          current: Number(event.current ?? 0),
          total: Number(event.total ?? 0),
          message: String(event.message ?? 'Обработка…'),
        });
      }
      if (type === 'done') {
        setProcessing(false);
        addLog(`Колода готова: ${String(event.filename ?? '')}`);
        if (chat) void refreshChat(chat.id).catch(() => undefined);
        void refreshLists();
      }
      if (type === 'error') {
        setProcessing(false);
        addLog(String(event.message ?? 'Ошибка обработки'), 'error');
        if (chat) void refreshChat(chat.id).catch(() => undefined);
      }
    });
    socket.onopen = () => { setSocketConnected(true); addLog('Соединение для журнала установлено'); };
    socket.onclose = () => { setSocketConnected(false); addLog('Соединение журнала закрыто', 'warn'); };
    return () => socket.close();
  }, [user, chat?.id, refreshLists, refreshChat, addLog]);

  useEffect(() => {
    logEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  useEffect(() => () => {
    activeAudio.current?.audio.pause();
    activeAudio.current?.dispose();
    activeAudio.current = null;
  }, []);

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError('');
    try {
      const result = authMode === 'login'
        ? await api.login(String(form.get('login')), String(form.get('password')))
        : await api.register(String(form.get('name')), String(form.get('login')), String(form.get('password')));
      setToken(result.token);
      setUser(result);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function signOut() {
    setToken(null);
    setUser(null);
    setChat(null);
    setScreen('chats');
    setChats([]);
    setVoices([]);
  }

  async function openChat(id: number) {
    setError('');
    try {
      await refreshChat(id);
      setScreen('chat');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function createChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const created = await api.createChat(
        newChatName.trim(),
        newChatDescription.trim(),
        newChatVoice ? Number(newChatVoice) : null,
      );
      setModal(null);
      setNewChatName('');
      setNewChatDescription('');
      await refreshLists();
      await openChat(created.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!chat || (!draft.trim() && !selectedFiles.length) || busy || processing) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.sendMessage(chat.id, draft, selectedFiles);
      setDraft('');
      setSelectedFiles([]);
      if (fileInput.current) fileInput.current.value = '';
      await refreshChat(chat.id);
      if (result.warning) addLog(result.warning, 'warn');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function beginProcessing(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!chat || processing) return;
    setModal(null);
    setProcessing(true);
    setJobCollapsed(false);
    setProgress({ current: 0, total: 0, message: 'Подготавливаю материалы…' });
    addLog('Запущена обработка чата');
    try {
      await api.processChat(chat.id, voiceForProcess ? Number(voiceForProcess) : null);
    } catch (e) {
      setProcessing(false);
      setError((e as Error).message);
      addLog((e as Error).message, 'error');
    }
  }

  async function changeDefaultVoice(value: string) {
    if (!chat) return;
    try {
      await api.setDefaultVoice(chat.id, value ? Number(value) : null);
      await refreshChat(chat.id);
      await refreshLists();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function addVoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!voiceSample) return;
    const form = event.currentTarget;
    setAddingVoice(true);
    setError('');
    try {
      await api.createVoice(voiceName, voiceText, voiceSample);
      setVoiceName('');
      setVoiceText('');
      setVoiceSample(null);
      form.reset();
      await refreshLists();
      addLog('Голос добавлен. Запеките его, чтобы использовать в колоде.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAddingVoice(false);
    }
  }

  async function bakeVoice(id: number) {
    setBakingVoice(id);
    setError('');
    addLog('Начинаю запекание голоса…');
    try {
      await api.bakeVoice(id);
      await refreshLists();
      addLog('Голос запечён и сохранён для повторного использования');
    } catch (e) {
      setError((e as Error).message);
      addLog((e as Error).message, 'error');
    } finally {
      setBakingVoice(null);
    }
  }

  function openVoiceEditor(voice: Voice) {
    setEditingVoice(voice);
    setEditedVoiceName(voice.name);
    setEditedVoiceText(voice.transcription);
    setEditedVoiceSample(null);
  }

  async function saveVoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingVoice) return;
    try {
      await api.updateVoice(editingVoice.id, editedVoiceName, editedVoiceText, editedVoiceSample);
      setEditingVoice(null);
      await refreshLists();
      addLog('Голос изменён. Запеките его заново для использования.');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function deleteVoice(voice: Voice) {
    if (!confirm(`Удалить голос «${voice.name}»?`)) return;
    try {
      await api.deleteVoice(voice.id);
      await refreshLists();
      if (chat) await refreshChat(chat.id);
      addLog(`Голос «${voice.name}» удалён`);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function playVoice(voice: Voice) {
    if (activeAudio.current?.voiceId === voice.id) {
      stopVoiceSample();
      return;
    }
    stopVoiceSample();
    const requestId = playbackRequest.current;
    setPlayingVoice(voice.id);
    let sample: Awaited<ReturnType<typeof api.loadVoiceSample>> | null = null;
    try {
      sample = await api.loadVoiceSample(voice.id);
      if (requestId !== playbackRequest.current) {
        sample.dispose();
        return;
      }
      activeAudio.current = { voiceId: voice.id, ...sample };
      const finish = () => {
        if (activeAudio.current?.audio === sample?.audio) {
          activeAudio.current = null;
          setPlayingVoice(null);
        }
        sample?.dispose();
      };
      sample.audio.onended = finish;
      sample.audio.onerror = () => {
        finish();
        setError('Не удалось воспроизвести образец голоса');
      };
      await sample.audio.play();
    } catch (e) {
      sample?.dispose();
      if (requestId === playbackRequest.current) {
        activeAudio.current = null;
        setPlayingVoice(null);
        setError((e as Error).message);
      }
    }
  }

  function stopVoiceSample() {
    playbackRequest.current += 1;
    const sample = activeAudio.current;
    activeAudio.current = null;
    if (sample) {
      sample.audio.pause();
      sample.audio.currentTime = 0;
      sample.dispose();
    }
    setPlayingVoice(null);
  }

  async function removeChat(id: number) {
    if (!confirm('Удалить чат вместе с сообщениями и файлами?')) return;
    try {
      await api.deleteChat(id);
      if (chat?.id === id) {
        setChat(null);
        setScreen('chats');
      }
      await refreshLists();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function download(fileId: number, filename: string) {
    try { await api.download(fileId, filename); } catch (e) { setError((e as Error).message); }
  }

  const chatTimeline: ChatTimelineEntry[] = chat
    ? [
      ...chat.messages.map((message) => ({
        type: 'message' as const,
        id: message.id,
        createdAt: message.created_at,
        message,
      })),
      ...chat.results.map((result) => ({
        type: 'result' as const,
        id: result.id,
        createdAt: result.created_at,
        result,
      })),
    ].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      || (a.type === b.type ? a.id - b.id : a.type === 'message' ? -1 : 1))
    : [];

  if (!authReady) return <div className="loading">Загрузка…</div>;
  if (!user) {
    return (
      <main className="auth-page">
        <section className="auth-intro">
          <div className="brand-mark">П</div>
          <h1>Из ваших слов — колода Anki с озвучкой</h1>
          <p>Добавьте сообщения и материалы, а «Познание» соберёт готовый файл .apkg.</p>
        </section>
        <form className="auth-card" onSubmit={authenticate}>
          <h2>{authMode === 'login' ? 'Вход' : 'Регистрация'}</h2>
          {authMode === 'register' && <label>Имя<input name="name" autoComplete="name" required /></label>}
          <label>Логин<input name="login" autoComplete="username" required /></label>
          <label>Пароль<input name="password" type="password" minLength={8} autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} required /></label>
          {error && <p className="error">{error}</p>}
          <button className="button primary">{authMode === 'login' ? 'Войти' : 'Создать аккаунт'}</button>
          <button className="text-button" type="button" onClick={() => { setAuthMode(authMode === 'login' ? 'register' : 'login'); setError(''); }}>
            {authMode === 'login' ? 'Нет аккаунта? Зарегистрироваться' : 'Уже есть аккаунт? Войти'}
          </button>
        </form>
      </main>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <button className="brand" onClick={() => { setScreen('chats'); setChat(null); }}>Познание</button>
        <nav>
          <button className={screen !== 'voices' ? 'active' : ''} onClick={() => { setScreen('chats'); setChat(null); }}>Чаты</button>
          <button className={screen === 'voices' ? 'active' : ''} onClick={() => setScreen('voices')}>Голоса</button>
        </nav>
        <div className="user-menu"><span className={`connection ${socketConnected ? 'online' : ''}`}>{socketConnected ? '● подключено' : '○ нет соединения'}</span><span>{user.name}</span><button className="text-button" onClick={signOut}>Выйти</button></div>
      </header>

      {error && <div className="toast-error" role="alert"><span>{error}</span><button onClick={() => setError('')}>×</button></div>}

      {screen === 'chats' && (
        <main className="page">
          <div className="page-heading">
            <div><h1>Чаты</h1><p>Один чат — одна колода</p></div>
            <button className="button primary" onClick={() => setModal('new')}>Новый чат</button>
          </div>
          <div className="table">
            <div className="table-row table-head"><span>Название</span><span>Описание</span><span>Голос</span><span>Дата</span><span /></div>
            {chats.map((item) => (
              <div className="table-row" key={item.id}>
                <strong>{item.name}</strong><span>{item.description || 'Без описания'}</span>
                <span>{item.voice_name ?? 'Без озвучки'}</span><span>{new Date(item.created_at).toLocaleDateString()}</span>
                <span className="row-actions"><button className="text-button" onClick={() => void openChat(item.id)}>Открыть</button><button className="icon-button" aria-label="Удалить чат" onClick={() => void removeChat(item.id)}>×</button></span>
              </div>
            ))}
            {!chats.length && <div className="empty-state">Чатов пока нет. Создайте первый чат, чтобы начать.</div>}
          </div>
        </main>
      )}

      {screen === 'chat' && chat && (
        <main className="chat-page">
          <button className="text-button back-button" onClick={() => { setScreen('chats'); setChat(null); }}>‹ Чаты</button>
          <div className="chat-heading">
            <div><h1>{chat.name}</h1><p>{chat.description}</p></div>
            <label className="inline-select">Голос по умолчанию
              <select value={chat.default_voice_id && voices.some((voice) => voice.id === chat.default_voice_id && voice.is_baked) ? chat.default_voice_id : ''} onChange={(e) => void changeDefaultVoice(e.target.value)}>
                <option value="">Без озвучки</option>
                {voices.filter((voice) => voice.is_baked).map((voice) => <option value={voice.id} key={voice.id}>{voice.name}</option>)}
              </select>
            </label>
            <button className="button primary" disabled={processing || !socketConnected || !chat.messages.some((message) => !message.is_answer && message.weight > 0)} onClick={() => { setVoiceForProcess(chat.default_voice_id && voices.some((voice) => voice.id === chat.default_voice_id && voice.is_baked) ? String(chat.default_voice_id) : ''); setModal('process'); }}>Обработать</button>
          </div>

          <section className="message-log" aria-label="История сообщений">
            {!chat.messages.length && <div className="empty-state">Сообщений пока нет. Напишите сообщение или прикрепите PDF, TXT, MD или HTML.</div>}
            {chatTimeline.map((entry) => {
              if (entry.type === 'result') {
                const result = entry.result;
                return (
                  <div className={`result-card status-${result.status}`} key={`result-${result.id}`}>
                    <strong>{result.status === 'ready' ? 'Колода готова' : result.status === 'processing' ? 'Идёт обработка…' : 'Ошибка обработки'}</strong>
                    {result.error_message && <span>{result.error_message}</span>}
                    {result.file_id && result.file_name && <button className="button primary" onClick={() => void download(result.file_id!, result.file_name!)}>Скачать .apkg</button>}
                  </div>
                );
              }
              const message = entry.message;
              return (
                <article className={`message ${message.is_answer ? 'assistant' : 'user'} ${!message.is_answer && message.weight === 0 ? 'muted' : ''}`} key={`message-${message.id}`}>
                  {message.content && <div className="message-content">{message.content}</div>}
                  {message.files?.map((file) => <button className="attachment" key={file.id} onClick={() => void download(file.id, file.name)}>▤ {file.name} <span>Скачать</span></button>)}
                  {!message.is_answer && <label className="message-weight">Важность для колоды
                    <select
                      value={relevanceLevel(message.weight)}
                      onChange={(e) => {
                        const selected = relevanceOptions.find((option) => option.value === e.target.value);
                        if (selected) {
                          void api.setMessageWeight(chat.id, message.id, selected.weight)
                            .then(() => refreshChat(chat.id))
                            .catch((err) => setError(err.message));
                        }
                      }}
                    >
                      {relevanceOptions.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
                    </select>
                  </label>}
                </article>
              );
            })}
            <div ref={logEnd} />
          </section>
          <form className="composer" onSubmit={sendMessage}>
            {selectedFiles.length > 0 && <div className="selected-files">{selectedFiles.map((file) => <span key={file.name}>{file.name}<button type="button" onClick={() => setSelectedFiles((files) => files.filter((item) => item !== file))}>×</button></span>)}</div>}
            <div className="composer-row">
              <button className="button outline" type="button" title="Прикрепить файлы" disabled={busy || processing} onClick={() => fileInput.current?.click()}>＋</button>
              <input ref={fileInput} hidden type="file" multiple accept=".pdf,.txt,.md,.markdown,.html,.htm" onChange={(event) => setSelectedFiles(Array.from(event.target.files ?? []))} />
              <textarea
                rows={2}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder="Напишите сообщение или список слов"
                disabled={busy || processing}
              />
              <button className="button primary" disabled={busy || processing || (!draft.trim() && !selectedFiles.length)}>{busy ? 'Отправка…' : 'Отправить'}</button>
            </div>
            <small>{processing ? 'Ввод временно ограничен до окончания обработки.' : 'Можно прикрепить PDF, TXT, MD или HTML.'}</small>
          </form>
        </main>
      )}

      {screen === 'voices' && (
        <main className="page">
          <div className="page-heading"><div><h1>Голоса</h1><p>Образцы записей, из которых получается голос озвучки</p></div></div>
          <div className="voices-layout">
            <section className="table">
              <div className="table-row voice-row table-head"><span>Название и расшифровка</span><span>Модель</span><span>Статус</span><span>Дата</span><span /></div>
              {voices.map((voice) => {
                const isBaking = bakingVoice === voice.id;
                const isPlaying = playingVoice === voice.id;
                return (
                  <div className="table-row voice-row" key={voice.id}>
                    <span className="voice-name"><button className={`play-button ${isPlaying ? 'playing' : ''}`} aria-label={isPlaying ? `Остановить образец ${voice.name}` : `Воспроизвести образец ${voice.name}`} onClick={() => void playVoice(voice)}>{isPlaying ? '■' : '▶'}</button><span><strong>{voice.name}</strong><small>«{voice.transcription}»</small></span></span>
                    <span>Qwen {voice.tts_model}</span>
                    <span><span className={`badge ${voice.is_baked ? '' : 'warning'}`}>{isBaking ? 'Запекается…' : voice.is_baked ? 'Запечён' : 'Не запечён'}</span></span>
                    <span>{new Date(voice.created_at).toLocaleDateString()}</span>
                    <span className="row-actions">
                      {!voice.is_baked && <button className="text-button" disabled={isBaking} onClick={() => void bakeVoice(voice.id)}>Запечь</button>}
                      <button className="text-button" onClick={() => openVoiceEditor(voice)}>Изменить</button>
                      <button className="icon-button" aria-label="Удалить голос" onClick={() => void deleteVoice(voice)}>×</button>
                    </span>
                  </div>
                );
              })}
              {!voices.length && <div className="empty-state">Добавьте образец голоса, чтобы использовать озвучку в колодах.</div>}
            </section>
            <form className="side-card" onSubmit={addVoice}>
              <h2>Добавить голос</h2>
              <label>Название<input value={voiceName} onChange={(e) => setVoiceName(e.target.value)} required /></label>
              <label>Файл с образцом голоса<input type="file" accept="audio/*" onChange={(e) => setVoiceSample(e.target.files?.[0] ?? null)} required /></label>
              <label>Что сказано в записи<textarea value={voiceText} onChange={(e) => setVoiceText(e.target.value)} required /></label>
              <button className="button primary" disabled={addingVoice}>{addingVoice ? 'Добавляю…' : 'Добавить'}</button>
            </form>
          </div>
        </main>
      )}

      {processing && (
        <aside className={`job-panel ${jobCollapsed ? 'collapsed' : ''}`}>
          <div className="job-title">
            <strong>{progress.message || 'Идёт обработка…'}</strong>
            <span>{progress.total ? `${progress.current}/${progress.total}` : '…'}</span>
            <button className="text-button" type="button" aria-expanded={!jobCollapsed} onClick={() => setJobCollapsed((collapsed) => !collapsed)}>
              {jobCollapsed ? 'Развернуть' : 'Свернуть'}
            </button>
          </div>
          <progress max={Math.max(progress.total, 1)} value={progress.current} />
          {!jobCollapsed && <div className="job-log">{logs.slice(-5).map((item) => <p className={`log-${item.level}`} key={item.id}><time>{item.time}</time> {item.text}</p>)}</div>}
        </aside>
      )}

      {modal && <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setModal(null); }}>
        {modal === 'new' && <form className="modal-card" onSubmit={createChat}>
          <h2>Новый чат</h2>
          <label>Название<input value={newChatName} onChange={(e) => setNewChatName(e.target.value)} autoFocus required placeholder="Например, Немецкий — урок 4" /></label>
          <label>Описание<textarea value={newChatDescription} onChange={(e) => setNewChatDescription(e.target.value)} placeholder="О чём этот набор слов" /></label>
          <label>Голос по умолчанию<select value={newChatVoice} onChange={(e) => setNewChatVoice(e.target.value)}><option value="">Без озвучки</option>{voices.filter((voice) => voice.is_baked).map((voice) => <option key={voice.id} value={voice.id}>{voice.name}</option>)}</select></label>
          <div className="modal-actions"><button className="button outline" type="button" onClick={() => setModal(null)}>Отмена</button><button className="button primary">Создать чат</button></div>
        </form>}
        {modal === 'process' && <form className="modal-card" onSubmit={beginProcessing}>
          <h2>Приступить к обработке?</h2>
          <p>Сообщения и прикреплённые файлы будут проанализированы для создания колоды. Добавлять новые данные во время обработки нельзя.</p>
          <label>Голос озвучки<select value={voiceForProcess} onChange={(e) => setVoiceForProcess(e.target.value)}><option value="">Без озвучки</option>{voices.filter((voice) => voice.is_baked).map((voice) => <option key={voice.id} value={voice.id}>{voice.name}</option>)}</select></label>
          <div className="modal-actions"><button className="button outline" type="button" onClick={() => setModal(null)}>Отмена</button><button className="button primary">Да, обработать</button></div>
        </form>}
      </div>}

      {editingVoice && <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditingVoice(null); }}>
        <form className="modal-card" onSubmit={saveVoice}>
          <h2>Редактирование голоса</h2>
          <label>Название<input value={editedVoiceName} onChange={(e) => setEditedVoiceName(e.target.value)} required /></label>
          <label>Файл с образцом голоса (необязательно)<input type="file" accept="audio/*" onChange={(e) => setEditedVoiceSample(e.target.files?.[0] ?? null)} /></label>
          <label>Что сказано в записи<textarea value={editedVoiceText} onChange={(e) => setEditedVoiceText(e.target.value)} required /></label>
          <p>После изменения записи или транскрипции голос нужно будет запечь заново.</p>
          <div className="modal-actions"><button className="button outline" type="button" onClick={() => setEditingVoice(null)}>Отмена</button><button className="button primary">Сохранить</button></div>
        </form>
      </div>}
    </div>
  );
}
