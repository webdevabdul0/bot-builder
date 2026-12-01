import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, FileText, Loader2, Mail, MessageCircle, Paperclip, Phone, RefreshCw, Send, Smile, X } from 'lucide-react';
import liveChatService from '../services/liveChatService';

// Live Chat tab: conversations started from the website widget's "Talk to an agent".
// Laid out like Flossly's Support Chat page: conversation list on the left, the open chat
// on the right (visitor on the left in white, team replies on the right in light blue).
// New messages arrive by polling; Flossly notifications link here with ?conversationId=.

const LIST_POLL_VISIBLE_MS = 6000;
const LIST_POLL_HIDDEN_MS = 20000;
const THREAD_POLL_MS = 4000;

const initials = (name) =>
  String(name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('') || '?';

const formatTime = (value) => {
  if (!value) return '';
  const date = new Date(value);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString([], { day: 'numeric', month: 'short' });
};

// Same limits Flossly enforces (server/controllers/chatbotLiveChat.js).
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 5;
const FILE_ACCEPT =
  'image/png,image/jpeg,image/gif,image/webp,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.mp4,.mov,.webm,.mp3,.m4a';

const formatFileSize = (bytes) => {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

// Pictures show as a preview, other files as a card; both open in a new tab.
const Attachments = ({ attachments }) => {
  if (!Array.isArray(attachments) || attachments.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5 mb-1">
      {attachments
        .filter((a) => /^https?:\/\//i.test(a?.url || ''))
        .map((a, i) =>
          a.category === 'image' ? (
            <a key={i} href={a.url} target="_blank" rel="noopener noreferrer" className="block">
              <img src={a.url} alt={a.name} className="max-w-[240px] max-h-[240px] rounded-xl border border-gray-200 object-cover" />
            </a>
          ) : (
            <a
              key={i}
              href={a.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2.5 max-w-[260px] bg-white border border-gray-200 rounded-xl px-3 py-2 hover:bg-gray-50"
            >
              <FileText className="w-5 h-5 text-[#0061FB] flex-shrink-0" />
              <span className="min-w-0 text-left">
                <span className="block text-[13px] font-medium text-gray-800 truncate">{a.name}</span>
                <span className="block text-[11px] text-gray-400">{formatFileSize(a.size)}</span>
              </span>
            </a>
          )
        )}
    </div>
  );
};

// Emoji picker: the same emoji-picker-element Flossly's Support Chat uses, loaded on first open.
const EmojiPicker = ({ onPick, onClose }) => {
  const hostRef = useRef(null);
  useEffect(() => {
    let picker;
    let cancelled = false;
    const handle = (e) => onPick(e.detail.unicode);
    import('emoji-picker-element').then(() => {
      if (cancelled || !hostRef.current) return;
      picker = document.createElement('emoji-picker');
      picker.classList.add('light');
      picker.addEventListener('emoji-click', handle);
      hostRef.current.appendChild(picker);
    });
    const onDocClick = (e) => {
      if (hostRef.current && !hostRef.current.contains(e.target)) onClose();
    };
    document.addEventListener('mousedown', onDocClick);
    return () => {
      cancelled = true;
      document.removeEventListener('mousedown', onDocClick);
      if (picker) {
        picker.removeEventListener('emoji-click', handle);
        picker.remove();
      }
    };
  }, [onPick, onClose]);
  return (
    <div ref={hostRef} className="absolute bottom-full left-0 mb-2 z-20 rounded-xl shadow-xl border border-gray-200 bg-white overflow-hidden min-w-[320px] min-h-[100px]" />
  );
};

const LiveChatInbox = ({ visible, initialConversationId, onUnreadChange, liveChatEnabled }) => {
  const [conversations, setConversations] = useState([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [selectedId, setSelectedId] = useState(initialConversationId ? Number(initialConversationId) : null);
  const [thread, setThread] = useState(null); // { conversation, messages }
  const [threadLoading, setThreadLoading] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [files, setFiles] = useState([]);
  const [showEmoji, setShowEmoji] = useState(false);
  const messagesEndRef = useRef(null);
  const fileInputRef = useRef(null);
  const textareaRef = useRef(null);

  const addFiles = (list) => {
    const picked = Array.from(list || []);
    if (!picked.length) return;
    const tooBig = picked.find((f) => f.size > MAX_FILE_BYTES);
    if (tooBig) {
      setSendError(`${tooBig.name} is larger than 10 MB.`);
      return;
    }
    setFiles((prev) => {
      const next = [...prev, ...picked];
      if (next.length > MAX_FILES) {
        setSendError(`You can send up to ${MAX_FILES} files at a time.`);
        return prev;
      }
      setSendError('');
      return next;
    });
  };

  const insertEmoji = useCallback((emoji) => {
    const el = textareaRef.current;
    setDraft((prev) => {
      const start = el?.selectionStart ?? prev.length;
      const end = el?.selectionEnd ?? prev.length;
      const caret = start + emoji.length;
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(caret, caret);
      });
      return prev.slice(0, start) + emoji + prev.slice(end);
    });
    setShowEmoji(false);
  }, []);
  const closeEmoji = useCallback(() => setShowEmoji(false), []);

  // Switching conversation drops files picked for the previous one.
  useEffect(() => {
    setFiles([]);
    setShowEmoji(false);
  }, [selectedId]);

  const loadConversations = useCallback(async () => {
    try {
      const list = await liveChatService.listConversations();
      setConversations(list || []);
      setListError('');
      onUnreadChange?.((list || []).reduce((sum, c) => sum + (c.unreadCount || 0), 0));
    } catch (err) {
      setListError(err.message || 'Could not load conversations');
    } finally {
      setListLoading(false);
    }
  }, [onUnreadChange]);

  const loadThread = useCallback(async (conversationId, { quiet = false } = {}) => {
    if (!conversationId) return;
    if (!quiet) setThreadLoading(true);
    try {
      const data = await liveChatService.getConversation(conversationId);
      setThread((prev) => {
        // Avoid re-rendering (and re-scrolling) when nothing changed during a poll.
        const same =
          prev &&
          prev.conversation.id === data.conversation.id &&
          prev.messages.length === data.messages.length &&
          prev.conversation.status === data.conversation.status;
        return same ? prev : data;
      });
      // Opening a conversation clears its unread count.
      setConversations((list) => list.map((c) => (c.id === conversationId ? { ...c, unreadCount: 0 } : c)));
    } catch (err) {
      if (!quiet) setThread(null);
      console.warn('Live chat thread load failed:', err.message);
    } finally {
      if (!quiet) setThreadLoading(false);
    }
  }, []);

  // Conversation list: poll faster while the tab is open.
  useEffect(() => {
    loadConversations();
    const timer = setInterval(loadConversations, visible ? LIST_POLL_VISIBLE_MS : LIST_POLL_HIDDEN_MS);
    return () => clearInterval(timer);
  }, [loadConversations, visible]);

  // Open conversation: load, then poll while the tab is visible.
  useEffect(() => {
    if (!selectedId) {
      setThread(null);
      return undefined;
    }
    loadThread(selectedId);
    if (!visible) return undefined;
    const timer = setInterval(() => loadThread(selectedId, { quiet: true }), THREAD_POLL_MS);
    return () => clearInterval(timer);
  }, [selectedId, visible, loadThread]);

  useEffect(() => {
    if (initialConversationId) setSelectedId(Number(initialConversationId));
  }, [initialConversationId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [thread?.messages?.length, thread?.conversation?.id]);

  const sendReply = async () => {
    const text = draft.trim();
    if ((!text && !files.length) || !selectedId || sending) return;
    setSending(true);
    setSendError('');
    try {
      const created = files.length
        ? await liveChatService.replyWithFiles(selectedId, text, files)
        : await liveChatService.reply(selectedId, text);
      setDraft('');
      setFiles([]);
      setThread((prev) => (prev ? { ...prev, messages: [...prev.messages, created] } : prev));
      setConversations((list) =>
        list.map((c) =>
          c.id === selectedId ? { ...c, lastMessagePreview: text || (files.length === 1 ? `File: ${files[0].name}` : `${files.length} files`), lastMessageAt: created.createdAt, status: 'open' } : c
        )
      );
    } catch (err) {
      setSendError(err.message || "Your reply didn't send. Please try again.");
    } finally {
      setSending(false);
    }
  };

  const toggleStatus = async () => {
    if (!thread) return;
    const next = thread.conversation.status === 'closed' ? 'open' : 'closed';
    try {
      const updated = await liveChatService.setStatus(thread.conversation.id, next);
      setThread((prev) => ({ ...prev, conversation: { ...prev.conversation, status: updated.status } }));
      setConversations((list) => list.map((c) => (c.id === updated.id ? { ...c, status: updated.status } : c)));
    } catch (err) {
      setSendError(err.message || 'Could not update the conversation');
    }
  };

  const selected = thread?.conversation;

  return (
    <div className="max-w-7xl mx-auto">
      {!liveChatEnabled && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 text-left">
          "Talk to an agent" is turned off, so website visitors can't start new chats. Turn it on in Builder → Bot Settings, then Save.
        </div>
      )}
      <div
        className="bg-white border border-gray-200 rounded-2xl overflow-hidden grid grid-cols-1 md:grid-cols-[350px_1fr]"
        style={{ height: 'calc(100vh - 220px)', minHeight: 480 }}
      >
        {/* Conversations */}
        <div className={`border-r border-gray-100 flex-col min-h-0 ${selectedId ? 'hidden md:flex' : 'flex'}`}>
          <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between">
            <h3 className="text-base font-semibold text-gray-800">Conversations</h3>
            <button
              type="button"
              onClick={loadConversations}
              className="p-1.5 rounded-md text-gray-500 hover:bg-gray-100"
              title="Refresh"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto">
            {listLoading && (
              <div className="flex justify-center py-10">
                <Loader2 className="w-6 h-6 animate-spin text-[#0061FB]" />
              </div>
            )}
            {!listLoading && listError && (
              <p className="px-5 py-6 text-sm text-red-600 text-left">{listError}</p>
            )}
            {!listLoading && !listError && conversations.length === 0 && (
              <div className="px-6 py-12 text-center text-gray-500">
                <MessageCircle className="w-10 h-10 mx-auto mb-3 text-gray-300" />
                <p className="text-sm font-medium text-gray-700">No conversations yet</p>
                <p className="text-xs mt-1">When a website visitor picks "Talk to an agent", their chat appears here.</p>
              </div>
            )}
            {conversations.map((c) => (
              <button
                type="button"
                key={c.id}
                onClick={() => setSelectedId(c.id)}
                className={`w-full text-left px-5 py-4 flex gap-3 border-b border-gray-50 transition-colors ${
                  selectedId === c.id ? 'bg-[#f0f4ff] border-l-[3px] border-l-[#263AAD]' : 'hover:bg-gray-50'
                }`}
              >
                <div className="w-10 h-10 rounded-full bg-[#0061FB] text-white flex items-center justify-center text-sm font-semibold flex-shrink-0">
                  {initials(c.visitorName)}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between items-center gap-2">
                    <span className="font-semibold text-sm text-gray-900 truncate">{c.visitorName}</span>
                    <span className="text-xs text-gray-400 flex-shrink-0">{formatTime(c.lastMessageAt)}</span>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {c.status === 'closed' ? 'Closed' : 'Live chat'}
                  </p>
                  <p className="text-[13px] text-gray-500 truncate mt-0.5">{c.lastMessagePreview || 'No messages yet'}</p>
                </div>
                {c.unreadCount > 0 && (
                  <span className="self-center min-w-[20px] h-5 px-1.5 rounded-full bg-red-500 text-white text-xs font-semibold flex items-center justify-center">
                    {c.unreadCount}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Open conversation */}
        <div className={`flex-col min-h-0 ${selectedId ? 'flex' : 'hidden md:flex'}`}>
          {!selectedId && (
            <div className="flex-1 flex items-center justify-center text-gray-400 text-sm">
              Select a conversation to view messages
            </div>
          )}
          {selectedId && threadLoading && !thread && (
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-[#0061FB]" />
            </div>
          )}
          {selectedId && selected && (
            <>
              <div className="px-5 py-4 border-b border-gray-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    className="md:hidden p-1 -ml-1 text-gray-500"
                    aria-label="Back to conversations"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                  <div className="w-10 h-10 rounded-full bg-[#0061FB] text-white flex items-center justify-center text-sm font-semibold flex-shrink-0">
                    {initials(selected.visitorName)}
                  </div>
                  <div className="min-w-0 text-left">
                    <h3 className="font-semibold text-gray-900 truncate">{selected.visitorName}</h3>
                    <div className="flex flex-wrap gap-x-3 text-xs text-gray-500">
                      {selected.visitorEmail && (
                        <a href={`mailto:${selected.visitorEmail}`} className="inline-flex items-center gap-1 hover:text-[#0061FB]">
                          <Mail className="w-3 h-3" /> {selected.visitorEmail}
                        </a>
                      )}
                      {selected.visitorPhone && (
                        <a href={`tel:${selected.visitorPhone}`} className="inline-flex items-center gap-1 hover:text-[#0061FB]">
                          <Phone className="w-3 h-3" /> {selected.visitorPhone}
                        </a>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span
                    className={`px-2.5 py-1 rounded-full text-xs font-medium ${
                      selected.status === 'closed' ? 'bg-gray-100 text-gray-600' : 'bg-green-100 text-green-700'
                    }`}
                  >
                    {selected.status === 'closed' ? 'Closed' : 'Open'}
                  </span>
                  <button
                    type="button"
                    onClick={toggleStatus}
                    className="px-3 py-1.5 rounded-lg border border-gray-300 text-xs font-medium text-gray-700 hover:bg-gray-50"
                  >
                    {selected.status === 'closed' ? 'Reopen' : 'Close chat'}
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-4 bg-white">
                {thread.messages.length === 0 && (
                  <p className="text-center text-sm text-gray-400">No messages yet.</p>
                )}
                {thread.messages.map((m) =>
                  m.senderType === 'system' ? (
                    <div key={m.id} className="flex justify-center">
                      <span className="px-3 py-1 rounded-full bg-gray-100 text-xs text-gray-500">
                        {m.message} · {formatTime(m.createdAt)}
                      </span>
                    </div>
                  ) : m.senderType === 'visitor' ? (
                    <div key={m.id} className="flex items-start gap-3 justify-start">
                      <div className="w-8 h-8 rounded-full bg-[#0061FB] text-white flex items-center justify-center text-xs font-semibold flex-shrink-0">
                        {initials(selected.visitorName)}
                      </div>
                      <div className="max-w-[75%] bg-white border border-gray-200 rounded-[20px] px-4 py-3 text-left">
                        <Attachments attachments={m.attachments} />
                        {m.message && <p className="text-sm text-gray-900 whitespace-pre-wrap break-words">{m.message}</p>}
                        <span className="block text-[10px] text-gray-400 text-right mt-1">{formatTime(m.createdAt)}</span>
                      </div>
                    </div>
                  ) : (
                    <div key={m.id} className="flex items-start gap-3 justify-end">
                      <div className="max-w-[75%] bg-[#E8F0FE] rounded-[20px] px-4 py-3 text-left">
                        {m.senderName && <p className="text-[11px] font-semibold text-[#263AAD] mb-0.5">{m.senderName}</p>}
                        <Attachments attachments={m.attachments} />
                        {m.message && <p className="text-sm text-gray-900 whitespace-pre-wrap break-words">{m.message}</p>}
                        <span className="block text-[10px] text-gray-400 text-right mt-1">{formatTime(m.createdAt)}</span>
                      </div>
                    </div>
                  )
                )}
                <div ref={messagesEndRef} />
              </div>

              <div className="border-t border-gray-200 p-4">
                {sendError && <p className="text-xs text-red-600 mb-2 text-left">{sendError}</p>}
                {files.length > 0 && (
                  <div className="flex flex-wrap gap-2 mb-2">
                    {files.map((f, i) => (
                      <span key={`${f.name}-${i}`} className="inline-flex items-center gap-1.5 max-w-[220px] bg-gray-100 rounded-lg pl-2.5 pr-1 py-1 text-xs text-gray-700">
                        <Paperclip className="w-3 h-3 flex-shrink-0" />
                        <span className="truncate">{f.name}</span>
                        <span className="text-gray-400 flex-shrink-0">{formatFileSize(f.size)}</span>
                        <button
                          type="button"
                          onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                          className="p-0.5 rounded hover:bg-gray-200"
                          aria-label={`Remove ${f.name}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={FILE_ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    addFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <div className="flex items-end gap-2">
                  <div className="relative flex items-center gap-1 pb-1">
                    {showEmoji && <EmojiPicker onPick={insertEmoji} onClose={closeEmoji} />}
                    <button
                      type="button"
                      onClick={() => setShowEmoji((v) => !v)}
                      className="p-2 rounded-lg text-gray-500 hover:bg-gray-100 hover:text-[#0061FB]"
                      title="Emoji"
                      aria-label="Add emoji"
                    >
                      <Smile className="w-5 h-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="p-2 rounded-lg text-gray-500 hover:bg-gray-100 hover:text-[#0061FB]"
                      title="Attach a file or picture"
                      aria-label="Attach a file or picture"
                    >
                      <Paperclip className="w-5 h-5" />
                    </button>
                  </div>
                  <textarea
                    ref={textareaRef}
                    onPaste={(e) => {
                      if (e.clipboardData?.files?.length) {
                        e.preventDefault();
                        addFiles(e.clipboardData.files);
                      }
                    }}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        sendReply();
                      }
                    }}
                    rows={2}
                    placeholder={`Reply to ${selected.visitorName}…`}
                    className="flex-1 px-3 py-2 text-sm border border-gray-300 rounded-lg resize-none focus:outline-none focus:ring-2 focus:ring-[#0061FB] focus:border-[#0061FB]"
                  />
                  <button
                    type="button"
                    onClick={sendReply}
                    disabled={(!draft.trim() && !files.length) || sending}
                    className="h-10 px-4 rounded-lg bg-[#0061FB] text-white text-sm font-medium inline-flex items-center gap-2 hover:bg-[#0052E6] disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    Send
                  </button>
                </div>
                <p className="text-[11px] text-gray-400 mt-1.5 text-left">Enter to send, Shift+Enter for a new line. Replies appear in the visitor's chat on your website.</p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default LiveChatInbox;
