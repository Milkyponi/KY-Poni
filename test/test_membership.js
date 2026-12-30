const assert = require('node:assert/strict');
const { YouTubeChatIngest } = require('../src/youtube_ingest');
const { parseChatData } = require('youtube-chat/dist/parser');

const ingest = new YouTubeChatIngest();
function action(type, id, fields) {
  const renderer = {
    id, authorName: { simpleText: 'Rin' }, authorPhoto: { thumbnails: [] },
    timestampUsec: '1234000', ...fields,
  };
  return { addChatItemAction: { item: { [type]: renderer } } };
}

const [items, token] = parseChatData({ continuationContents: { liveChatContinuation: {
  actions: [
    action('liveChatTextMessageRenderer', 'a', {
      authorBadges: [{ liveChatAuthorBadgeRenderer: { customThumbnail: { thumbnails: [] } } }],
      message: { runs: [{ text: 'Welcome to my stream!' }] },
    }),
    { unrelatedAction: {} },
    action('liveChatMembershipItemRenderer', 'b', {
      headerSubtext: { runs: [{ text: 'Selamat bergabung!' }] },
    }),
    action('liveChatMembershipItemRenderer', 'c', {
      message: { runs: [{ text: 'Enam bulan!' }] },
    }),
    action('liveChatPaidMessageRenderer', 'd', {
      purchaseAmountText: { simpleText: 'Rp 10.000' }, bodyBackgroundColor: 0xff000000,
    }),
  ],
  continuations: [{ timedContinuationData: { continuation: 'next' } }],
} } });
assert.equal(token, 'next');
const messages = items.map(item => ingest.standardizeChatItem(item));
assert.deepEqual(messages.map(m => m.type), ['chat', 'membership', 'membership', 'superchat']);
assert.equal(messages[1].rawText, 'Selamat bergabung!');
for (const msg of messages.slice(0, 3)) assert.ok(msg.author.badges.some(b => b.type === 'member'));
console.log('[PASS] YouTube membership events use renderer metadata independent of language and badges');
