// Website live chat ("Talk to an agent") - team side, used by the Live Chat tab.
// Goes through the builder proxy (vps-deployment/server.js /api/livechat/*), which forwards
// to the Flossly API with the logged-in user's token for the selected environment.
const API_BASE_URL = import.meta.env.DEV
  ? 'http://localhost:3001/api'
  : 'https://builder.flossly.ai/api';

const getToken = () => {
  try {
    return sessionStorage.getItem('flossy_access_token') || localStorage.getItem('flossy_access_token');
  } catch {
    return null;
  }
};

const getEnvironment = () => {
  try {
    return sessionStorage.getItem('flossy_environment') || 'development';
  } catch {
    return 'development';
  }
};

const request = async (path, { method = 'GET', body, query } = {}) => {
  const token = getToken();
  if (!token) throw new Error('Not signed in');
  const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
  const response = await fetch(`${API_BASE_URL}/livechat/${path}${qs}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Flossy-Environment': getEnvironment(),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  // Flossly responses are { code: 0, data } on success.
  if (!response.ok || data.success === false || (data.code !== undefined && data.code !== 0)) {
    throw new Error(data.message || data.error || 'Live chat request failed');
  }
  return data.data;
};

// Reply with files or pictures (multipart). Flossly checks type and size (10 MB each, 5 max).
const replyWithFiles = async (conversationId, message, files) => {
  const token = getToken();
  if (!token) throw new Error('Not signed in');
  const form = new FormData();
  form.append('conversationId', String(conversationId));
  if (message) form.append('message', message);
  files.forEach((file) => form.append('file', file, file.name));
  const response = await fetch(`${API_BASE_URL}/livechat/reply-upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'X-Flossy-Environment': getEnvironment() },
    body: form,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false || (data.code !== undefined && data.code !== 0)) {
    throw new Error(data.message || data.error || 'Upload failed');
  }
  return data.data;
};

const liveChatService = {
  replyWithFiles,
  listConversations: () => request('conversations'),
  getConversation: (conversationId) => request('conversation', { query: { conversationId } }),
  reply: (conversationId, message) => request('reply', { method: 'POST', body: { conversationId, message } }),
  setStatus: (conversationId, status) => request('status', { method: 'POST', body: { conversationId, status } }),
};

export default liveChatService;
