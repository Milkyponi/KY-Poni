const { createHash } = require('node:crypto');

function normalize(text) {
  return typeof text === 'string' ? text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ') : '';
}

function sanitizeFilters(raw) {
  const value = raw || {};
  const list = entries => Array.isArray(entries)
    ? [...new Set(entries.map(normalize).filter(Boolean))].slice(0, 200).map(s => s.slice(0, 100))
    : [];
  const limit = (n, max) => Number.isFinite(n) ? Math.max(0, Math.min(max, Math.trunc(n))) : 0;
  return {
    blockedWords: list(value.blockedWords),
    blockedUsers: list(value.blockedUsers),
    duplicateSeconds: limit(value.duplicateSeconds, 300),
    blockLinks: value.blockLinks === true,
    emojiLimit: limit(value.emojiLimit, 100),
    exemptOwner: value.exemptOwner !== false,
    exemptModerator: value.exemptModerator !== false,
    exemptMember: value.exemptMember === true,
  };
}

const segmenter = new Intl.Segmenter('id', { granularity: 'grapheme' });
function tooManyEmoji(item, text, limit) {
  // Count each image once, then only text outside the generated tags.
  // rawText can also contain the same emoji as the image title.
  let count = 0;
  if (typeof item.message === 'string' && item.message.includes('<img class="chat-emote"')) {
    text = item.message.replace(/<img class="chat-emote"[^>]*>/g, () => {
      count++;
      return ' ';
    });
  }
  if (count > limit) return true;
  for (const { segment } of segmenter.segment(text)) {
    if (/[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(segment) && ++count > limit) return true;
  }
  return false;
}

class ChatFilter {
  constructor(raw) {
    this.rules = sanitizeFilters(raw);
    this.users = new Set(this.rules.blockedUsers.map(s => s.replace(/^@/, '')).filter(Boolean));
    this.recent = new Map();
  }

  check(item, now = Date.now(), dryRun = false) {
    const rules = this.rules;
    const author = item.author || {};
    if (author.badges?.some(b => (rules.exemptOwner && b?.type === 'owner') ||
        (rules.exemptModerator && b?.type === 'mod') ||
        (rules.exemptMember && b?.type === 'member'))) return null;
    const name = normalize(author.name).replace(/^@/, '');
    if (this.users.has(name) || this.users.has(normalize(author.channelId))) return 'user';
    const text = normalize(item.rawText);
    if (rules.blockedWords.some(word => text.includes(word))) return 'word';
    if (rules.blockLinks && /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.[a-z]{2,}\b)/i.test(text)) return 'link';
    if (rules.emojiLimit && tooManyEmoji(item, text, rules.emojiLimit)) return 'emoji';
    if (rules.duplicateSeconds && text) {
      const fingerprint = id => createHash('sha256').update(JSON.stringify([id, text])).digest('hex');
      const key = fingerprint(author.channelId || name);
      if (this.recent.get(key)?.expiry > now) return 'duplicate';
      // The tester has only the display name. Live filtering still distinguishes channel IDs.
      if (dryRun && name) {
        const alias = fingerprint(name);
        for (const entry of this.recent.values()) {
          if (entry.expiry > now && entry.alias === alias) return 'duplicate';
        }
      }
      if (!dryRun) {
        // Keep only bounded fingerprints, ordered by expiry, never chat bodies.
        for (const [id, {expiry}] of this.recent) {
          if (expiry > now && this.recent.size < 4096) break;
          this.recent.delete(id);
        }
        this.recent.set(key, { expiry: now + rules.duplicateSeconds * 1000, alias: fingerprint(name) });
      }
    }
    return null;
  }
}

module.exports = { ChatFilter, sanitizeFilters };
