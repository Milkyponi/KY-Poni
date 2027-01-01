use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};

fn new_id(prefix: &str) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    format!(
        "{prefix}_{}_{}",
        Utc::now().timestamp_millis(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    )
}
fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#039;")
}
fn string(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty())
}
fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn image(v: &Value) -> Option<&str> {
    string(v).filter(|s| {
        s.split_once("://").is_some_and(|(scheme, _)| {
            scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http")
        })
    })
}

fn text_parts(msg: &Value) -> (String, String) {
    if let Some(s) = string(&msg["simpleText"]) {
        return (s.into(), escape(s));
    }
    let (mut raw, mut html) = (String::new(), String::new());
    for run in array(&msg["runs"]) {
        if let Some(s) = run["text"].as_str() {
            raw.push_str(s);
            html.push_str(&escape(s));
        } else if let Some(emoji) = run.get("emoji") {
            let shortcut = string(&emoji["shortcuts"][0]);
            let code = if emoji["isCustomEmoji"] == true {
                shortcut
            } else {
                string(&emoji["emojiId"])
            }
            .unwrap_or("[emote]");
            raw.push_str(code);
            if let Some(url) = image(&emoji["image"]["thumbnails"][0]["url"]) {
                html.push_str(&format!(
                    r#"<img class="chat-emote" src="{}" alt="{}" title="{}" />"#,
                    escape(url),
                    escape(shortcut.unwrap_or(code)),
                    escape(code)
                ));
            } else {
                html.push_str(&escape(code));
            }
        }
    }
    (raw, html)
}

fn badges(renderer: &Value, membership: bool) -> Vec<Value> {
    let mut present = [false, false, membership, false];
    for b in array(&renderer["authorBadges"]) {
        let badge = &b["liveChatAuthorBadgeRenderer"];
        if badge["customThumbnail"].is_object() {
            present[2] = true
        }
        match badge["icon"]["iconType"].as_str() {
            Some("OWNER") => present[0] = true,
            Some("MODERATOR") => present[1] = true,
            Some("VERIFIED") => present[3] = true,
            _ => {}
        }
    }
    ["owner", "mod", "member", "verified"]
        .into_iter()
        .zip(present)
        .filter(|(_, yes)| *yes)
        .map(|(kind, _)| json!({"type":kind,"label":kind.to_uppercase()}))
        .collect()
}

fn render(action: &Value) -> Option<Value> {
    let item = action.pointer("/addChatItemAction/item")?;
    let (r, kind) = [
        ("liveChatTextMessageRenderer", "chat"),
        ("liveChatPaidMessageRenderer", "superchat"),
        ("liveChatPaidStickerRenderer", "superchat"),
        ("liveChatMembershipItemRenderer", "membership"),
    ]
    .into_iter()
    .find_map(|(key, kind)| item.get(key).filter(|v| v.is_object()).map(|r| (r, kind)))?;
    let (raw, html) = text_parts(r.get("message").unwrap_or(&r["headerSubtext"]));
    let name = string(&r["authorName"]["simpleText"]);
    let avatar = array(&r["authorPhoto"]["thumbnails"])
        .last()
        .and_then(|v| image(&v["url"]))
        .map(String::from)
        .unwrap_or_else(|| {
            let seed = name
                .unwrap_or("User")
                .bytes()
                .map(|b| {
                    if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
                        char::from(b).to_string()
                    } else {
                        format!("%{b:02X}")
                    }
                })
                .collect::<String>();
            format!("https://api.dicebear.com/7.x/bottts/svg?seed={seed}")
        });
    let paid = (kind == "superchat").then(|| {
        let color = r["bodyBackgroundColor"]
            .as_u64()
            .or_else(|| r["backgroundColor"].as_u64())
            .unwrap_or(0xe60012);
        json!({"amount":text_parts(&r["purchaseAmountText"]).0,"color":format!("#{:06X}",color & 0xffffff)})
    });
    let stamp = &r["timestampUsec"];
    let time = stamp
        .as_i64()
        .or_else(|| stamp.as_str()?.parse().ok())
        .and_then(DateTime::from_timestamp_micros)
        .unwrap_or_else(Utc::now);
    Some(json!({
        "id":string(&r["id"]).map(str::to_owned).unwrap_or_else(||new_id("msg")),
        "type": kind,
        "author": {
            "name": name.unwrap_or("Anonymous"),
            "channelId": string(&r["authorExternalChannelId"]).unwrap_or(""),
            "avatar": avatar,
            "badges": badges(r,kind=="membership")
        },
        "message":html,"rawText":raw,"superchat":paid,"timestamp":time.to_rfc3339_opts(SecondsFormat::Millis,true)
    }))
}

pub fn parse(page: &Value) -> Result<(Vec<Value>, Option<String>), String> {
    let chat = &page["continuationContents"]["liveChatContinuation"];
    if !chat.is_object() {
        return Err("Respons live chat tidak valid.".into());
    }
    let items = array(&chat["actions"]).iter().filter_map(render).collect();
    let next = array(&chat["continuations"]).iter().find_map(|entry| {
        [
            "invalidationContinuationData",
            "timedContinuationData",
            "reloadContinuationData",
        ]
        .into_iter()
        .find_map(|k| string(&entry[k]["continuation"]))
    });
    Ok((items, next.map(str::to_owned)))
}

pub fn simulate(body: &Value) -> Value {
    let mut badges = array(&body["badges"]).to_vec();
    let (kind, default, paid) = match string(&body["type"]) {
        Some("superchat") => {
            let color = string(&body["color"])
                .filter(|s| {
                    s.strip_prefix('#').is_some_and(|hex| {
                        (3..=8).contains(&hex.len()) && hex.bytes().all(|b| b.is_ascii_hexdigit())
                    })
                })
                .unwrap_or("#E60012");
            (
                "superchat",
                "Semangat live streamnya Bos! Lookin cool!",
                json!({"amount":string(&body["amount"]).unwrap_or("Rp 50.000"),"color":color}),
            )
        }
        Some("membership") => {
            badges.push(json!({"type":"member","label":"MEMBER"}));
            (
                "membership",
                "Baru saja bergabung menjadi anggota!",
                Value::Null,
            )
        }
        _ => ("chat", "For real?! Ini beneran keren banget!", Value::Null),
    };
    let now = Utc::now();
    let avatar = image(&body["avatar"]).map(String::from).unwrap_or_else(|| {
        let seed = ["Ryuji", "Morgana", "Ann", "Joker"][now.timestamp_subsec_nanos() as usize % 4];
        format!("https://api.dicebear.com/7.x/bottts/svg?seed={seed}")
    });
    let msg = string(&body["message"]);
    json!({
        "id": new_id("sim"),
        "type": kind,
        "author": {
            "name": string(&body["author"]).unwrap_or("PhantomViewer"),
            "channelId": "UC_mock_user",
            "avatar": avatar,
            "badges": badges
        },
        "message": escape(msg.unwrap_or(default)),
        "rawText": string(&body["rawText"]).or(msg).unwrap_or("For real?!"),
        "superchat": paid,
        "timestamp": now.to_rfc3339_opts(SecondsFormat::Millis,true)
    })
}
