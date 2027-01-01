use super::*;
use serde_json::{json, Value};
use tempfile::tempdir;

fn profiles(store: &mut Store, body: Value) -> Value {
    store.request("POST", "/api/profiles", body).unwrap()
}

#[test]
fn migration_and_privacy() {
    let dir = tempdir().unwrap();
    let raw =
        br#"{"theme":"undertale-box","target":"@MilkyPoni","layout":"horizontal-old","noise":12}"#;
    std::fs::write(dir.path().join("config.json"), raw).unwrap();
    let mut s = Store::open(dir.path()).unwrap();
    assert_eq!(
        std::fs::read(dir.path().join("config.json.before-v2")).unwrap(),
        raw
    );
    let cfg = s.request("GET", "/api/config", Value::Null).unwrap();
    assert_eq!(cfg["theme"], "undertale");
    assert_eq!(cfg["layout"], "horizontal");
    assert_eq!(cfg["targetConfirmed"], false);
    assert!(cfg.get("noise").is_none() && cfg.get("profiles").is_none());
    s.update(&json!({"target":"@A","targetConfirmed":true,"scale":999,"theme":"../bad","appearance":{"colors":{"owner":"#ff0055"}}})).unwrap();
    s.update(&json!({"appearance":{"colors":{"owner":"bad"}}}))
        .unwrap();
    assert_eq!(s.config()["scale"], 100);
    assert_eq!(
        s.overlay_config()["appearance"]["colors"]["owner"],
        "#ff0055"
    );
    assert!(s.overlay_config().get("target").is_none());
    assert!(s.overlay_config().get("filters").is_none());
    assert_eq!(Store::open(dir.path()).unwrap().config(), s.config());
}

#[test]
fn profiles_and_rollback() {
    let dir = tempdir().unwrap();
    let mut s = Store::open(dir.path()).unwrap();
    s.update(&json!({"target":"@Private","scale":120})).unwrap();
    assert_eq!(profiles(&mut s, json!({"action":"list"}))["dirty"], true);
    profiles(&mut s, json!({"action":"create","name":"A"}));
    let mut data = profiles(&mut s, json!({"action":"exportProfile"}))["data"].clone();
    assert!(!data.to_string().contains("Private"));
    data["profile"]["look"]["audio"]["volume"] = json!(111);
    assert!(s
        .request(
            "POST",
            "/api/profiles",
            json!({"action":"import","data":data})
        )
        .is_err());
    data["version"] = json!(1);
    for k in ["audio", "appearance"] {
        data["profile"]["look"].as_object_mut().unwrap().remove(k);
    }
    s.update(&json!({"scale":140})).unwrap();
    assert_eq!(
        profiles(&mut s, json!({"action":"import","data":data}))["active"],
        "A (2)"
    );
    assert_eq!(s.config()["scale"], 120);
    let mut s = Store::open(dir.path()).unwrap();
    assert_eq!(
        profiles(&mut s, json!({"action":"restore"}))["config"]["scale"],
        140
    );
    assert!(s
        .request(
            "POST",
            "/api/profiles",
            json!({"action":"delete","expectedActive":"Other"})
        )
        .is_err());
}

#[test]
fn filters_and_stats() {
    let mut l = Live::default();
    let filters = json!({"blockedWords":[" spam ","SPAM"],"emojiLimit":1,"duplicateSeconds":5,"blockLinks":true});
    l.status("connected", Some("a"));
    for (text, reason) in [("ＳＰＡＭ", "word"), ("😂😂", "emoji"), ("abc.com", "link")] {
        assert_eq!(l.test(&json!({"text":text}), &filters)["reason"], reason);
    }
    let item = json!({"type":"superchat","author":{"name":"@Rin","channelId":"UC"},"rawText":"👨‍👩‍👧‍👦"});
    assert!(l.receive(&item, &filters));
    assert_eq!(
        l.test(&json!({"author":"Rin","text":item["rawText"]}), &filters)["reason"],
        "duplicate"
    );
    assert!(!l.receive(&item, &filters));
    l.status("reconnecting", None);
    l.status("error", None);
    l.status("connected", Some("a"));
    assert_eq!(l.snapshot()["reconnects"], 1);
    assert_eq!(l.snapshot()["filtered"], 1);
    l.status("connected", Some("b"));
    assert_eq!(l.snapshot()["received"], 0);
}

fn wav(seconds: u32) -> Vec<u8> {
    let n = seconds * 8000;
    let mut b = b"RIFF".to_vec();
    b.extend((36 + n).to_le_bytes());
    b.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    b.extend(8000u32.to_le_bytes().repeat(2));
    b.extend(b"\x01\0\x08\0data");
    b.extend(n.to_le_bytes());
    b.resize(44 + n as usize, 0);
    b
}

#[test]
fn sound_validation_and_export() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let d = tempdir().unwrap();
    let mut s = Store::open(d.path()).unwrap();
    let upload = |name: &str, b: &[u8]| json!({"name":name,"base64":STANDARD.encode(b)});
    for bad in [
        upload("../x.wav", &wav(1)),
        upload("x.wav", &wav(11)),
        upload("x.mp3", &wav(1)),
        upload("x.wav", &wav(1)[..80]),
    ] {
        assert!(s.request("POST", "/api/sounds", bad).is_err());
    }
    let sound = s
        .request("POST", "/api/sounds", upload("x.wav", &wav(1)))
        .unwrap();
    let id = sound["id"].as_str().unwrap();
    s.update(&json!({"audio":{"events":{"chat":{"sound":id}}}}))
        .unwrap();
    let data = profiles(&mut s, json!({"action":"export","includeSounds":true}))["data"].clone();
    s.request("POST", "/api/sounds/delete", sound.clone())
        .unwrap();
    assert!(s.sound(id).is_err());
    let mut corrupt = data.clone();
    corrupt["sounds"][0]["base64"] = json!(STANDARD.encode(wav(2)));
    assert!(s
        .request(
            "POST",
            "/api/profiles",
            json!({"action":"import","data":corrupt})
        )
        .is_err());
    assert_eq!(
        s.request("GET", "/api/sounds", Value::Null).unwrap(),
        json!({"sounds":[]})
    );
    profiles(&mut s, json!({"action":"import","data":data}));
    assert_eq!(s.sound(id).unwrap(), ("audio/wav", wav(1)));
}

#[test]
fn round_trip_original_js_export() {
    // Fixture generated with src/profiles.js profileAction at 1071f51 in a temporary directory.
    let mut data: Value = serde_json::from_str(include_str!("fixtures/export-v1.9.json")).unwrap();
    let d = tempdir().unwrap();
    let mut s = Store::open(d.path()).unwrap();
    s.update(&json!({"target":"@Private","targetConfirmed":true}))
        .unwrap();
    let result = profiles(&mut s, json!({"action":"import","data":data}));
    assert_eq!(result["active"], "Kedua 🌙");
    assert_eq!(result["config"]["target"], "@Private");
    assert_eq!(profiles(&mut s, json!({"action":"export"}))["data"], data);
    data["version"] = json!(1);
    for key in ["appearance", "audio"] {
        data["config"].as_object_mut().unwrap().remove(key);
        for p in data["profiles"]["items"].as_array_mut().unwrap() {
            p["look"].as_object_mut().unwrap().remove(key);
        }
    }
    let state = profiles(&mut s, json!({"action":"import","data":data}));
    assert_eq!(state["dirty"], false);
    assert_eq!(state["config"]["audio"]["enabled"], false);
    assert_eq!(state["config"]["appearance"]["opacity"], 100);
}

#[test]
fn invalid_import_does_not_change_state_or_rollback() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path()).unwrap();
    let data = profiles(&mut store, json!({"action":"export"}))["data"].clone();
    store.update(&json!({"scale":145})).unwrap();
    profiles(&mut store, json!({"action":"import","data":data}));
    let before = store.config();
    let mut bad = data.clone();
    bad["config"]["target"] = json!("@Test");
    for invalid in [
        Value::Null,
        json!({"kind":"profile","version":1,"profile":false}),
        bad,
    ] {
        assert!(store
            .request(
                "POST",
                "/api/profiles",
                json!({"action":"import","data":invalid})
            )
            .is_err());
    }
    let mut huge = data.clone();
    let items: Vec<_> = (0..1800)
        .map(|i| json!({"name":format!("Live {i}"),"look":data["profiles"]["items"][0]["look"]}))
        .collect();
    huge["profiles"] = json!({"active":"Live 0","items":items});
    let error = store
        .request(
            "POST",
            "/api/profiles",
            json!({"action":"import","data":huge}),
        )
        .unwrap_err();
    assert!(error.contains("2 MB"));
    assert_eq!(store.config(), before);
    assert_eq!(
        profiles(&mut store, json!({"action":"restore"}))["config"]["scale"],
        145
    );
}

#[test]
#[ignore = "Requires ffmpeg with MP3, Vorbis and Opus encoders to generate temporary silence"]
fn compressed_audio() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let d = tempdir().unwrap();
    let mut s = Store::open(d.path()).unwrap();
    for (codec, ext) in [
        ("libmp3lame", "mp3"),
        ("libvorbis", "ogg"),
        ("libopus", "ogg"),
    ] {
        for secs in [1, 10, 11] {
            let name = format!("{codec}-{secs}.{ext}");
            let file = d.path().join(&name);
            assert!(std::process::Command::new("ffmpeg")
                .args([
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "anullsrc=r=48000:cl=mono",
                    "-t",
                    &secs.to_string(),
                    "-c:a",
                    codec
                ])
                .arg(&file)
                .status()
                .unwrap()
                .success());
            let b = std::fs::read(file).unwrap();
            let result = s.request(
                "POST",
                "/api/sounds",
                json!({"name":name,"base64":STANDARD.encode(b)}),
            );
            assert_eq!(result.is_ok(), secs <= 10, "{name} {result:?}");
        }
    }
}

#[test]
fn profile_actions_keep_global_fields() {
    let dir = tempdir().unwrap();
    let mut s = Store::open(dir.path()).unwrap();
    s.update(&json!({"theme":"classic","scale":175,"fontSize":22,"themePreferences":{"classic":{"fontSize":22},"persona5":{"fontSize":20}}})).unwrap();
    profiles(&mut s, json!({"action":"create","name":"Game"}));
    profiles(&mut s, json!({"action":"rename","name":"Live"}));
    assert!(s
        .request(
            "POST",
            "/api/profiles",
            json!({"action":"duplicate","name":"LIVE"})
        )
        .is_err());
    profiles(&mut s, json!({"action":"duplicate","name":"Talk"}));
    profiles(&mut s, json!({"action":"resetText"}));
    assert_eq!(
        s.config()["themePreferences"],
        json!({"persona5":{"fontSize":20}})
    );
    profiles(&mut s, json!({"action":"resetLayout"}));
    assert_eq!(s.config()["scale"], 100);
    profiles(&mut s, json!({"action":"save"}));
    s.update(&json!({"filters":{"blockLinks":true},"target":"@New"}))
        .unwrap();
    profiles(&mut s, json!({"action":"activate","name":"Live"}));
    assert_eq!(s.config()["scale"], 175);
    assert_eq!(s.config()["fontSize"], 22);
    assert_eq!(s.config()["target"], "@New");
    assert_eq!(s.config()["filters"]["blockLinks"], true);
    assert_eq!(
        profiles(&mut s, json!({"action":"delete"}))["profiles"],
        json!(["Utama", "Talk"])
    );
}

#[test]
fn emotes_and_exemptions() {
    let mut l = Live::default();
    let f = json!({"blockedUsers":["@Bot"],"emojiLimit":1});
    let emote = r#"<img class="chat-emote" title="😊">"#;
    assert!(l.receive(&json!({"rawText":"😊","message":emote}), &f));
    assert!(!l.receive(&json!({"rawText":"😊😊","message":emote.repeat(2)}), &f));
    assert_eq!(l.test(&json!({"author":"BOT"}), &f)["reason"], "user");
    assert_eq!(
        l.test(&json!({"author":"Bot","isModerator":true}), &f)["filtered"],
        false
    );
    l.paused = true;
    assert!(!l.receive(&json!({"type":"membership"}), &f));
    assert_eq!(l.snapshot()["memberships"], 1);
    assert_eq!(l.snapshot()["received"], 3);
    assert_eq!(l.snapshot()["displayed"], 1);
    assert_eq!(l.snapshot()["filtered"], 1);
}
