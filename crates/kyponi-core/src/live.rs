use super::{shorten, string};
use regex::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashSet, VecDeque},
    sync::LazyLock,
    time::{Duration, Instant},
};
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

fn normalize(v: &Value) -> String {
    string(v)
        .nfkc()
        .collect::<String>()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn sanitize(v: &Value) -> Value {
    let list = |key: &str| {
        let mut seen = HashSet::new();
        v[key]
            .as_array()
            .into_iter()
            .flatten()
            .map(normalize)
            .filter(|s| !s.is_empty() && seen.insert(s.clone()))
            .take(200)
            .map(|s| shorten(&s, 100))
            .collect::<Vec<_>>()
    };
    let limit = |key: &str, max: u64| (v[key].as_f64().unwrap_or_default() as u64).min(max);
    json!({
        "blockedWords": list("blockedWords"), "blockedUsers": list("blockedUsers"),
        "blockLinks": v["blockLinks"] == true,
        "duplicateSeconds": limit("duplicateSeconds", 300),
        "emojiLimit": limit("emojiLimit", 100),
        "exemptOwner": v["exemptOwner"] != false,
        "exemptModerator": v["exemptModerator"] != false,
        "exemptMember": v["exemptMember"] == true
    })
}

static LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?-u:https?://|www\.|\b[a-z0-9-]+\.[a-z]{2,}\b)").unwrap());
static IMAGE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"<img class="chat-emote"[^>]*>"#).unwrap());
static EMOJI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\p{Extended_Pictographic}\p{Regional_Indicator}\x{20e3}]").unwrap()
});

fn too_many(item: &Value, text: &str, limit: usize) -> bool {
    let message = string(&item["message"]);
    let count = IMAGE.find_iter(message).count();
    let plain;
    let text = if count > 0 {
        plain = IMAGE.replace_all(message, " ");
        plain.as_ref()
    } else {
        text
    };
    count > limit
        || text
            .graphemes(true)
            .filter(|g| EMOJI.is_match(g))
            .nth(limit - count)
            .is_some()
}

struct Entry {
    key: [u8; 32],
    alias: [u8; 32],
    expiry: Instant,
}
#[derive(Default)]
struct Session {
    id: Option<String>,
    started: Option<Instant>,
    ended: Option<Instant>,
    recovering: bool,
    received: u64,
    displayed: u64,
    filtered: u64,
    super_chats: u64,
    memberships: u64,
    reconnects: u64,
    recent: VecDeque<Entry>,
}

#[derive(Default)]
pub struct Live {
    pub paused: bool,
    pub muted: bool,
    pub hidden: bool,
    rules: Value,
    raw: Value,
    session: Session,
}

impl Live {
    pub fn status(&mut self, status: &str, live_id: Option<&str>) {
        let s = &mut self.session;
        match status {
            "connected" => {
                if s.started.is_none() || s.ended.is_some() || s.id.as_deref() != live_id {
                    *s = Session {
                        id: live_id.map(str::to_owned),
                        started: Some(Instant::now()),
                        ..Default::default()
                    };
                } else if s.recovering {
                    s.reconnects += 1;
                }
                s.recovering = false;
            }
            "reconnecting" => s.recovering = true,
            "idle" | "waiting" | "error" if status != "error" || !s.recovering => {
                s.ended.get_or_insert_with(Instant::now);
                s.recovering = false;
                s.recent.clear();
            }
            _ => {}
        }
    }

    pub fn snapshot(&self) -> Value {
        let s = &self.session;
        let elapsed = s
            .started
            .map(|start| {
                s.ended
                    .unwrap_or_else(Instant::now)
                    .saturating_duration_since(start)
                    .as_secs()
            })
            .unwrap_or(0);
        json!({
            "paused": self.paused, "muted": self.muted, "hidden": self.hidden,
            "elapsed": elapsed, "received": s.received, "displayed": s.displayed,
            "filtered": s.filtered, "superChats": s.super_chats,
            "memberships": s.memberships, "reconnects": s.reconnects
        })
    }

    pub fn update_filters(&mut self, filters: &Value) {
        if self.raw != *filters || self.rules.is_null() {
            let rules = sanitize(filters);
            if self.rules != rules {
                self.session.recent.clear();
            }
            self.raw = filters.clone();
            self.rules = rules;
        }
    }

    pub fn receive(&mut self, item: &Value, filters: &Value) -> bool {
        self.update_filters(filters);
        let s = &mut self.session;
        s.received += 1;
        s.super_chats += u64::from(item["type"] == "superchat");
        s.memberships += u64::from(item["type"] == "membership");
        if self.paused {
            return false;
        }
        if check(&self.rules, &mut s.recent, item, false).is_some() {
            s.filtered += 1;
            false
        } else {
            s.displayed += 1;
            true
        }
    }

    pub fn test(&mut self, body: &Value, filters: &Value) -> Value {
        self.update_filters(filters);
        let badges: Vec<_> = [
            ("isOwner", "owner"),
            ("isModerator", "mod"),
            ("isMember", "member"),
        ]
        .into_iter()
        .filter(|(key, _)| body[*key] == true)
        .map(|(_, role)| json!({"type":role}))
        .collect();
        let item = json!({"rawText":body["text"],"author":{"name":body["author"],"badges":badges}});
        let custom = sanitize(&body["filters"]);
        let reason = if body["filters"].is_object() && custom != self.rules {
            check(&custom, &mut VecDeque::new(), &item, true)
        } else {
            check(&self.rules, &mut self.session.recent, &item, true)
        };
        json!({"filtered":reason.is_some(),"reason":reason})
    }
}

fn check(r: &Value, recent: &mut VecDeque<Entry>, item: &Value, dry: bool) -> Option<&'static str> {
    let author = &item["author"];
    for badge in author["badges"].as_array().into_iter().flatten() {
        let key = match string(&badge["type"]) {
            "owner" => "exemptOwner",
            "mod" => "exemptModerator",
            "member" => "exemptMember",
            _ => continue,
        };
        if r[key] == true {
            return None;
        }
    }
    let name = normalize(&author["name"]);
    let name = name.strip_prefix('@').unwrap_or(&name);
    let channel = normalize(&author["channelId"]);
    for user in r["blockedUsers"].as_array().into_iter().flatten() {
        let user = string(user);
        let user = user.strip_prefix('@').unwrap_or(user);
        if !user.is_empty() && (user == name || user == channel) {
            return Some("user");
        }
    }
    let text = normalize(&item["rawText"]);
    if r["blockedWords"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|word| text.contains(string(word)))
    {
        return Some("word");
    }
    if r["blockLinks"] == true && LINK.is_match(&text) {
        return Some("link");
    }
    let limit = r["emojiLimit"].as_u64().unwrap_or_default() as usize;
    if limit > 0 && too_many(item, &text, limit) {
        return Some("emoji");
    }
    let seconds = r["duplicateSeconds"].as_u64().unwrap_or_default();
    if seconds > 0 && !text.is_empty() {
        let hash = |key: &str| -> [u8; 32] {
            Sha256::new()
                .chain_update(key.len().to_le_bytes())
                .chain_update(key)
                .chain_update(&text)
                .finalize()
                .into()
        };
        let id = string(&author["channelId"]);
        let key = hash(if id.is_empty() { name } else { id });
        let alias = hash(name);
        let now = Instant::now();
        if recent.iter().any(|e| {
            e.expiry > now && (e.key == key || dry && !name.is_empty() && e.alias == alias)
        }) {
            return Some("duplicate");
        }
        if !dry {
            while recent.len() >= 4096 || recent.front().is_some_and(|e| e.expiry <= now) {
                recent.pop_front();
            }
            recent.push_back(Entry {
                key,
                alias,
                expiry: now + Duration::from_secs(seconds),
            });
        }
    }
    None
}
