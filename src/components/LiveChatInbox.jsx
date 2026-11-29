import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Loader2, Mail, MessageCircle, Phone, RefreshCw, Send } from 'lucide-react';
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
  const messagesEndRef = useRef(null);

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
    if (!text || !selectedId || sending) return;
    setSending(true);
    setSendError('');
    try {
      const created = await liveChatService.reply(selectedId, text);
      setDraft('');
      setThread((prev) => (prev ? { ...prev, messages: [...prev.messages, created] } : prev));
      setConversations((list) =>
        list.map((c) =>
          c.id === selectedId ? { ...c, lastMessagePreview: text, lastMessageAt: created.createdAt, status: 'open' } : c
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
                        <p className="text-sm text-gray-900 whitespace-pre-wrap break-words">{m.message}</p>
                        <span className="block text-[10px] text-gray-400 text-right mt-1">{formatTime(m.createdAt)}</span>
                      </div>
                    </div>
                  ) : (
                    <div key={m.id} className="flex items-start gap-3 justify-end">
                      <div className="max-w-[75%] bg-[#E8F0FE] rounded-[20px] px-4 py-3 text-left">
                        {m.senderName && <p className="text-[11px] font-semibold text-[#263AAD] mb-0.5">{m.senderName}</p>}
                        <p className="text-sm text-gray-900 whitespace-pre-wrap break-words">{m.message}</p>
                        <span className="block text-[10px] text-gray-400 text-right mt-1">{formatTime(m.createdAt)}</span>
                      </div>
                    </div>
                  )
                )}
                <div ref={messagesEndRef} />
              </div>

              <div className="border-t border-gray-200 p-4">
                {sendError && <p className="text-xs text-red-600 mb-2 text-left">{sendError}</p>}
                <div className="flex items-end gap-3">
                  <textarea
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
                    disabled={!draft.trim() || sending}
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
