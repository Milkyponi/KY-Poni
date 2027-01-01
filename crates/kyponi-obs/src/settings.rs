use serde_json::{json, Value};
use std::{fs, io::Write, net::Ipv4Addr, path::PathBuf};
pub const KEYS: [&str; 8] = [
    "hide", "pause", "mute", "clear", "studio", "profile1", "profile2", "profile3",
];
pub fn valid_host(host: &str) -> bool {
    matches!(host, "localhost" | "::1")
        || host
            .parse::<Ipv4Addr>()
            .is_ok_and(|a| a.is_loopback() || a.is_private())
}
fn defaults() -> Value {
    let mut s = json!({
        "host":"127.0.0.1","port":4455,"autoConnect":false,"reconnect":true,
        "sceneSync":false,"mappings":[],"fallback":"","startChat":false,
        "startProfile":"","stopChat":false,"clearOnStop":false,"standbyOnClose":false,
        "minimizeToTray":false,"closeToTray":false,"startMinimized":false,"login":false,
        "rememberBounds":false,"alwaysOnTop":false,"confirmExit":true,
        "hotkeysEnabled":false,"hotkeys":{}
    });
    for key in KEYS {
        s["hotkeys"][key] = json!("");
    }
    s
}
pub fn text(v: &Value, len: usize) -> Result<&str, String> {
    v.as_str()
        .filter(|s| s.encode_utf16().count() <= len && !s.chars().any(|c| c < ' '))
        .ok_or("Nilai pengaturan tidak valid.".into())
}
pub fn normalize(base: &Value, patch: &Value) -> Result<Value, String> {
    let mut s = base.clone();
    for (k, old) in base.as_object().unwrap() {
        let Some(v) = patch.get(k) else { continue };
        s[k] = match k.as_str() {
            "host" => {
                if !valid_host(v.as_str().unwrap_or_default()) {
                    return Err("Gunakan localhost atau alamat IP jaringan lokal.".into());
                }
                v.clone()
            }
            "port" => {
                let port = if let Some(value) = v.as_str() {
                    value.trim().parse::<u16>().ok()
                } else {
                    v.as_u64().and_then(|number| u16::try_from(number).ok())
                };
                json!(port.filter(|&n| n > 0).ok_or("Port OBS tidak valid.")?)
            }
            "hotkeys" => {
                let mut seen = std::collections::HashSet::new();
                let mut keys = old.clone();
                for key in KEYS {
                    let combo = text(v.get(key).unwrap_or(&old[key]), 80)?.trim();
                    if !combo.is_empty() && !seen.insert(combo.to_lowercase()) {
                        return Err("Kombinasi pintasan sudah dipakai.".into());
                    }
                    keys[key] = json!(combo);
                }
                keys
            }
            "mappings" => {
                let mut seen = std::collections::HashSet::new();
                let mut rules = vec![];
                for r in v
                    .as_array()
                    .filter(|a| a.len() <= 500)
                    .ok_or("Daftar scene tidak valid.")?
                {
                    let scene = text(&r["scene"], 256)?;
                    if scene.is_empty() || !seen.insert(scene) {
                        return Err("Pilih scene yang berbeda untuk tiap aturan.".into());
                    }
                    let profile = if r["profile"].is_null() {
                        ""
                    } else {
                        text(&r["profile"], 48)?
                    };
                    rules.push(json!({"scene":scene,"profile":profile,"hide":r["hide"]==true,"mute":r["mute"]==true}));
                }
                Value::Array(rules)
            }
            _ if old.is_boolean() => json!(v == true),
            _ => json!(text(v, 48)?),
        };
    }
    Ok(s)
}
pub fn same(a: &Value, b: &Value) -> bool {
    a["host"] == b["host"] && a["port"] == b["port"]
}
#[derive(Clone)]
pub struct Store {
    pub dir: PathBuf,
    pub settings: Value,
    pub name: String,
    pub read_error: bool,
    id: Option<uuid::Uuid>,
}
const SECURE_ERR: &str =
    "Penyimpanan terenkripsi tidak tersedia. Hubungkan tanpa menyimpan kata sandi.";
fn entry(s: &Value, id: uuid::Uuid) -> Result<keyring::Entry, String> {
    keyring::Entry::new(
        "KY-Poni OBS",
        &format!("{}:{}:{id}", s["host"].as_str().unwrap(), s["port"]),
    )
    .map_err(|_| SECURE_ERR.into())
}
pub fn secure() -> bool {
    matches!(
        keyring::Entry::new("KY-Poni OBS", "availability").and_then(|e| e.get_password()),
        Ok(_) | Err(keyring::Error::NoEntry)
    )
}
impl Store {
    pub fn load(dir: PathBuf) -> Self {
        let mut store = Self {
            dir,
            settings: defaults(),
            name: "KY-Poni".into(),
            id: None,
            read_error: false,
        };
        let file = store.dir.join("desktop.json");
        if !file.exists() {
            return store;
        }
        store.read_error = true;
        let Some(obj) = fs::read(file)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        else {
            return store;
        };
        if !obj["settings"].is_object() {
            return store;
        }
        if let Ok(s) = normalize(&store.settings, &obj["settings"]) {
            store.settings = s;
            store.name = text(&obj["name"], 256).unwrap_or("KY-Poni").into();
            store.id = obj["keyring"].as_str().and_then(|x| x.parse().ok());
            store.read_error = obj["secret"].as_str().is_some_and(|x| !x.is_empty());
        }
        store
    }
    pub fn has_password(&self) -> bool {
        self.id.is_some()
    }
    pub fn password(&self, s: &Value, input: &Value) -> Result<String, String> {
        let supplied = if input["password"].is_null() {
            ""
        } else {
            text(&input["password"], 2048)?
        };
        if supplied.is_empty() && same(&self.settings, s) {
            if let Some(id) = self.id {
                return entry(s, id)?.get_password().map_err(|_| {
                    "Kunci sistem tidak tersedia. Masukkan ulang kata sandi OBS.".into()
                });
            }
        }
        Ok(supplied.into())
    }
    // Write the credential under a fresh reference so a failed rename cannot replace the old password.
    pub fn save(
        &mut self,
        patch: &Value,
        name: Option<&str>,
        password: Option<&str>,
    ) -> Result<(), String> {
        let s = normalize(&self.settings, patch)?;
        let unchanged = same(&s, &self.settings);
        let name = name
            .unwrap_or(if unchanged { &self.name } else { "KY-Poni" })
            .to_string();
        let old = self.id;
        let id = match password {
            Some("") => None,
            Some(p) => {
                let id = uuid::Uuid::new_v4();
                entry(&s, id)?.set_password(p).map_err(|_| SECURE_ERR)?;
                Some(id)
            }
            None if unchanged => old,
            None => None,
        };
        let result = (|| -> std::io::Result<()> {
            fs::create_dir_all(&self.dir)?;
            let mut f = tempfile::NamedTempFile::new_in(&self.dir)?;
            f.write_all(
                json!({"settings":s,"name":name,"keyring":id.map(|i|i.to_string())})
                    .to_string()
                    .as_bytes(),
            )?;
            f.as_file().sync_all()?;
            f.persist(self.dir.join("desktop.json"))?;
            Ok(())
        })();
        let remove = |settings: &Value, reference: Option<uuid::Uuid>| {
            if let Some(i) = reference {
                if let Ok(e) = entry(settings, i) {
                    let _ = e.delete_credential();
                }
            }
        };
        if result.is_err() {
            if old != id {
                remove(&s, id)
            }
            return Err("Gagal menyimpan pengaturan desktop.".into());
        }
        if old != id {
            remove(&self.settings, old)
        }
        self.settings = s;
        self.name = name;
        self.id = id;
        Ok(())
    }
}
