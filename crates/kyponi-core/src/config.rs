use super::{live, sounds, string};
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) const ROLES: [&str; 6] = ["owner", "mod", "member", "chat", "superchat", "membership"];

pub fn defaults() -> Value {
    json!({
        "audio": audio(&Value::Null, &Value::Null),
        "appearance": appearance(&Value::Null, &Value::Null),
        "filters": live::sanitize(&Value::Null),
        "target": "", "targetConfirmed": false, "channelProfile": null,
        "theme": "persona5", "rememberThemePreferences": true, "themePreferences": {},
        "layout": "vertical", "pos": "bottom-left", "scale": 100,
        "fontSize": 16, "fontFamily": "OptimaNova", "textColor": "#FFFFFF",
        "fade": 8, "keep": 1, "transition": "pop", "nameVariant": "cyan"
    })
}

fn integer(v: &Value, base: &Value, key: &str, min: u64, max: u64, default: u64) -> u64 {
    v[key]
        .as_f64()
        .filter(|n| n.fract() == 0.0 && *n >= min as f64 && *n <= max as f64)
        .map(|n| n as u64)
        .or_else(|| base[key].as_u64())
        .unwrap_or(default)
}
fn boolean(v: &Value, base: &Value, key: &str, default: bool) -> bool {
    v[key]
        .as_bool()
        .or_else(|| base[key].as_bool())
        .unwrap_or(default)
}

pub fn audio(v: &Value, base: &Value) -> Value {
    let mut events = json!({});
    for role in ROLES {
        let e = &v["events"][role];
        let b = &base["events"][role];
        let sound = string(&e["sound"]);
        let sound = if matches!(
            sound,
            "theme"
                | "classic"
                | "persona5"
                | "persona3reload"
                | "persona4golden"
                | "cyberpunk2077"
                | "amongus"
                | "aceattorney"
                | "undertale"
                | "hades"
        ) || sounds::valid_id(sound)
        {
            sound
        } else {
            b["sound"].as_str().unwrap_or("theme")
        };
        events[role] = json!({
            "sound": sound, "enabled": boolean(e, b, "enabled", true),
            "volume": integer(e, b, "volume", 0, 100, 50)
        });
    }
    json!({
        "events": events, "enabled": boolean(v, base, "enabled", false),
        "volume": integer(v, base, "volume", 0, 100, 40),
        "cooldown": integer(v, base, "cooldown", 0, 10000, 1000)
    })
}

fn color(s: &str) -> bool {
    s.starts_with('#') && s[1..].bytes().all(|c| c.is_ascii_hexdigit())
}

pub fn appearance(v: &Value, base: &Value) -> Value {
    let mut colors = json!({});
    for role in &ROLES[..5] {
        let c = v["colors"][*role]
            .as_str()
            .filter(|s| s.is_empty() || s.len() == 7 && color(s))
            .unwrap_or_else(|| string(&base["colors"][*role]));
        colors[*role] = json!(c);
    }
    json!({
        "colors": colors,
        "opacity": integer(v, base, "opacity", 0, 100, 100),
        "avatar": boolean(v, base, "avatar", true),
        "badges": boolean(v, base, "badges", true),
        "spacing": integer(v, base, "spacing", 0, 40, 0),
        "speed": integer(v, base, "speed", 25, 300, 100),
        "maxMessages": integer(v, base, "maxMessages", 0, 100, 0),
        "shadow": boolean(v, base, "shadow", false)
    })
}

fn valid_text(v: &Value, n: usize) -> Option<&str> {
    v.as_str().filter(|s| s.encode_utf16().count() <= n)
}
fn clean(v: &Value, n: usize) -> String {
    valid_text(v, n)
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_ascii_control())
        .collect()
}
fn canonical(id: &str) -> &str {
    match id {
        "cyberpunk-2077" => "cyberpunk2077",
        "undertale-box" => "undertale",
        _ => id,
    }
}
fn theme_id(s: &str) -> bool {
    !s.trim().is_empty()
        && s.encode_utf16().count() <= 64
        && !s.contains("..")
        && !s.contains(['/', '\\'])
        && !s.chars().any(|c| c.is_ascii_control())
        && !matches!(
            s,
            "constructor"
                | "hasOwnProperty"
                | "isPrototypeOf"
                | "propertyIsEnumerable"
                | "toLocaleString"
                | "toString"
                | "valueOf"
                | "__proto__"
                | "__defineGetter__"
                | "__defineSetter__"
                | "__lookupGetter__"
                | "__lookupSetter__"
        )
}

fn text(dest: &mut Value, v: &Value) {
    if let Some(font) = valid_text(&v["fontFamily"], 64) {
        dest["fontFamily"] = json!(font);
    }
    if v["fontSize"]
        .as_f64()
        .is_some_and(|n| (6.0..=96.0).contains(&n))
    {
        dest["fontSize"] = v["fontSize"].clone();
    }
    let c = string(&v["textColor"]);
    if (4..=9).contains(&c.len()) && color(c) {
        dest["textColor"] = json!(c);
    }
    let variant = string(&v["nameVariant"]).trim().to_ascii_lowercase();
    if matches!(variant.as_str(), "white" | "cyan") {
        dest["nameVariant"] = json!(variant);
    }
}

pub fn apply(dest: &mut Value, v: &Value) {
    text(dest, v);
    if v.get("audio").is_some() {
        dest["audio"] = audio(&v["audio"], &dest["audio"]);
    }
    if v.get("appearance").is_some() {
        dest["appearance"] = appearance(&v["appearance"], &dest["appearance"]);
    }
    if v.get("filters").is_some() {
        dest["filters"] = live::sanitize(&v["filters"]);
    }
    if valid_text(&v["target"], 256).is_some() {
        dest["target"] = json!(clean(&v["target"], 256).trim());
    }
    for key in ["targetConfirmed", "rememberThemePreferences"] {
        if v[key].is_boolean() {
            dest[key] = v[key].clone();
        }
    }
    if dest["target"] == "" {
        dest["targetConfirmed"] = json!(false);
    }
    if let Some(p) = v.get("channelProfile") {
        if p.is_null() {
            dest["channelProfile"] = Value::Null;
        } else if p.is_object() {
            let mut avatar = clean(&p["avatar"], 1024);
            if !["http://", "https://"]
                .iter()
                .any(|prefix| avatar.to_ascii_lowercase().starts_with(prefix))
            {
                avatar.clear();
            }
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            let updated = if p["updatedAt"].is_number() {
                p["updatedAt"].clone()
            } else {
                json!(now)
            };
            dest["channelProfile"] = json!({
                "title": clean(&p["title"], 128),
                "handle": clean(&p["handle"], 128),
                "channelId": clean(&p["channelId"], 64),
                "avatar": avatar, "updatedAt": updated
            });
        }
    }
    let theme = string(&v["theme"]);
    if theme_id(theme) {
        dest["theme"] = json!(canonical(theme));
    }
    if let Some(layout) = v["layout"].as_str() {
        dest["layout"] = json!(if layout.starts_with("horizontal") {
            "horizontal"
        } else {
            "vertical"
        });
    }
    if matches!(
        string(&v["pos"]),
        "top-left" | "top-right" | "bottom-left" | "bottom-right" | "center"
    ) {
        dest["pos"] = v["pos"].clone();
    }
    for (key, min, max) in [("scale", 10., 400.), ("fade", 0., 600.), ("keep", 0., 200.)] {
        if v[key].as_f64().is_some_and(|n| (min..=max).contains(&n)) {
            dest[key] = v[key].clone();
        }
    }
    let transition = string(&v["transition"]).trim().to_ascii_lowercase();
    if matches!(
        transition.as_str(),
        "pop" | "slide-x" | "slide-y" | "zoom" | "fade"
    ) {
        dest["transition"] = json!(transition);
    }
    if v["clearThemePreferences"] == true {
        dest["themePreferences"] = json!({});
    }
    if let Some(prefs) = v["themePreferences"].as_object() {
        for (id, entry) in prefs {
            if !theme_id(id)
                || !id.as_bytes()[0].is_ascii_alphanumeric()
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            {
                continue;
            }
            let id = canonical(id);
            if entry.is_null() {
                dest["themePreferences"].as_object_mut().unwrap().remove(id);
                continue;
            }
            let mut look = json!({});
            text(&mut look, entry);
            if look != json!({}) {
                dest["themePreferences"][id] = look;
            }
        }
    }
}

pub fn migrate(v: &Value) -> Value {
    let mut cfg = defaults();
    apply(&mut cfg, v);
    if v.get("targetConfirmed").is_none() {
        cfg["targetConfirmed"] = json!(
            cfg["target"] != ""
                && (cfg["target"] != "@MilkyPoni"
                    || string(&cfg["channelProfile"]["handle"]).eq_ignore_ascii_case("@MilkyPoni"))
        );
    }
    if v["themePreferences"].is_null() {
        let mut look = json!({});
        text(&mut look, &cfg);
        let theme = string(&cfg["theme"]).to_owned();
        apply(&mut cfg, &json!({"themePreferences":{(theme):look}}));
    }
    cfg
}
