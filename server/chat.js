import ChatMessage from './models/ChatMessage.js';
import Match from './models/Match.js';
import User from './models/User.js';
import { createModerationService } from './moderation.js';
import { createSlidingWindowLimiter } from './rateLimit.js';

export function createChatService({
  moderator = createModerationService(),
  limiter = createSlidingWindowLimiter(),
  publishMessage = () => {},
} = {}) {
  async function send(matchId, userId, text) {
    const match = await Match.exists({ matchId });
    if (!match) return { status: 404, body: { error: 'Match not found' } };

    const limit = limiter.consume(String(userId));
    if (!limit.allowed) {
      return {
        status: 429,
        headers: { 'Retry-After': String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))) },
        body: { error: 'Chat rate limit exceeded' },
      };
    }

    const user = await User.findById(userId).select({ name: 1 }).lean();
    if (!user) return { status: 401, body: { error: 'User account not found' } };
    if (await moderator.isAbusive(text)) return { status: 422, body: { error: 'Message was not accepted by moderation' } };

    const stored = await ChatMessage.create({ matchId, userId, name: user.name, text });
    const message = publicMessage(stored.toObject());
    publishMessage({ type: 'chat', matchId, message });
    return { status: 201, body: { message } };
  }

  async function history(matchId, limit = 50) {
    const match = await Match.exists({ matchId });
    if (!match) return null;
    const messages = await ChatMessage.find({ matchId }).sort({ createdAt: -1, _id: -1 }).limit(limit).lean();
    return messages.reverse().map(publicMessage);
  }

  return { send, history };
}

function publicMessage(message) {
  return {
    id: String(message._id),
    matchId: message.matchId,
    userId: String(message.userId),
    name: message.name,
    text: message.text,
    createdAt: message.createdAt,
  };
}