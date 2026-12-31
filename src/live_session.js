const { ChatFilter, sanitizeFilters } = require('./chat_filter');
const { isDeepStrictEqual } = require('node:util');

class LiveSession {
  constructor(filters) {
    this.paused = false;
    this.hidden = false;
    this.muted = false;
    this.filter = new ChatFilter(filters);
    this.reset(null, null);
  }

  reset(liveId, now) {
    this.recovering = false;
    this.liveId = liveId;
    this.started = now;
    this.ended = null;
    this.stats = { received: 0, displayed: 0, filtered: 0, superChats: 0, memberships: 0, reconnects: 0 };
    this.filter.recent.clear();
  }

  status(status, liveId, now = Date.now()) {
    if (status === 'connected') {
      if (this.started === null || this.ended !== null || liveId !== this.liveId) {
        this.reset(liveId, now);
      } else if (this.recovering) {
        this.stats.reconnects++;
      }
      this.recovering = false;
    } else if (status === 'reconnecting') {
      this.recovering = true;
    } else if (status === 'idle' || status === 'waiting' || (status === 'error' && !this.recovering)) {
      this.ended ??= now;
      this.recovering = false;
      this.filter.recent.clear();
    }
  }

  snapshot(now = Date.now()) {
    const elapsed = this.started === null ? 0 : Math.max(0, Math.floor(((this.ended ?? now) - this.started) / 1000));
    return { muted: this.muted, paused: this.paused, hidden: this.hidden, elapsed, ...this.stats };
  }

  updateFilters(raw) {
    if (!isDeepStrictEqual(this.filter.rules, sanitizeFilters(raw))) this.filter = new ChatFilter(raw);
  }

  test(body) {
    const badges = [];
    if (body.isOwner === true) badges.push({ type: 'owner' });
    if (body.isModerator === true) badges.push({ type: 'mod' });
    if (body.isMember === true) badges.push({ type: 'member' });
    const item = { rawText: body.text, author: { name: body.author, badges } };
    const filter = body.filters && !isDeepStrictEqual(this.filter.rules, sanitizeFilters(body.filters))
      ? new ChatFilter(body.filters) : this.filter;
    const reason = filter.check(item, Date.now(), true);
    return { filtered: reason !== null, reason };
  }

  receive(item) {
    this.stats.received++;
    if (item.type === 'superchat') this.stats.superChats++;
    if (item.type === 'membership') this.stats.memberships++;
    if (this.paused) return false;
    if (this.filter.check(item)) {
      this.stats.filtered++;
      return false;
    }
    this.stats.displayed++;
    return true;
  }
}

module.exports = { LiveSession };
