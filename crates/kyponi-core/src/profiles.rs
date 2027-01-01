use super::*;
use std::collections::HashSet;

const LAYOUT: [&str; 6] = ["layout", "pos", "scale", "fade", "keep", "transition"];
const TEXT: [&str; 4] = ["fontFamily", "fontSize", "textColor", "nameVariant"];
const INVALID: &str = "Format atau isi berkas KY-Poni tidak valid.";

pub fn look(cfg: &Value) -> Value {
    let mut out = json!({});
    for k in LAYOUT
        .into_iter()
        .chain(TEXT)
        .chain(["theme", "appearance", "audio"])
    {
        out[k] = cfg[k].clone();
    }
    out
}
fn portable(cfg: &Value) -> Value {
    let mut out = look(cfg);
    for k in ["rememberThemePreferences", "themePreferences", "filters"] {
        out[k] = cfg[k].clone();
    }
    out
}
fn backup(cfg: &Value) -> Value {
    json!({"kind":"backup","version":2,"config":portable(cfg),"profiles":cfg["profiles"]})
}
fn name(v: &Value) -> Result<&str> {
    let s = string(v);
    if s.trim().is_empty()
        || s.encode_utf16().count() > 48
        || s.chars().any(|c| c.is_ascii_control())
    {
        return Err("Nama profil harus berisi 1–48 karakter.".into());
    }
    Ok(s.trim())
}
fn count(v: &Value) -> usize {
    v.as_object().map_or(0, |o| o.len())
}
fn validate_look(v: &Value, full: bool) -> Result<()> {
    let mut cfg = config::defaults();
    config::apply(&mut cfg, v);
    let clean = if full { portable(&cfg) } else { look(&cfg) };
    if clean != *v {
        return Err(INVALID.into());
    }
    Ok(())
}
fn valid_item(item: &Value) -> Result<()> {
    if count(item) != 2 || name(&item["name"])? != item["name"] {
        return Err(INVALID.into());
    }
    validate_look(&item["look"], false)
}
fn validate(profiles: &Value) -> Result<usize> {
    if count(profiles) != 2 {
        return Err(INVALID.into());
    }
    let items = profiles["items"].as_array().ok_or(INVALID)?;
    let mut names = HashSet::new();
    for item in items {
        valid_item(item)?;
        if !names.insert(string(&item["name"]).to_lowercase()) {
            return Err(INVALID.into());
        }
    }
    items
        .iter()
        .position(|item| item["name"] == profiles["active"])
        .ok_or_else(|| INVALID.into())
}
pub fn migrate(p: &mut Value) {
    for item in p
        .get_mut("items")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        if !item["look"].is_object() {
            continue;
        }
        let v = &mut item["look"];
        v["audio"] = config::audio(&v["audio"], &Value::Null);
        v["appearance"] = config::appearance(&v["appearance"], &Value::Null);
    }
}
fn upgrade(v: &mut Value) -> Result<()> {
    if !v.is_object() || v.get("audio").is_some() || v.get("appearance").is_some() {
        return Err(INVALID.into());
    }
    v["audio"] = config::audio(&Value::Null, &Value::Null);
    v["appearance"] = config::appearance(&Value::Null, &Value::Null);
    Ok(())
}
fn validate_import(data: &mut Value) -> Result<()> {
    let old = data["version"] == 1;
    let single = data["kind"] == "profile";
    let sounds = data.get("sounds").is_some();
    if (!old && data["version"] != 2)
        || (old && sounds)
        || count(data) != 3 + usize::from(!single) + usize::from(sounds)
    {
        return Err(INVALID.into());
    }
    if single {
        if old {
            upgrade(
                data.get_mut("profile")
                    .and_then(|p| p.get_mut("look"))
                    .ok_or(INVALID)?,
            )?;
        }
        valid_item(&data["profile"])
    } else {
        if data["kind"] != "backup" {
            return Err(INVALID.into());
        }
        if old {
            upgrade(data.get_mut("config").ok_or(INVALID)?)?;
            let items = data
                .get_mut("profiles")
                .and_then(|p| p.get_mut("items"))
                .and_then(Value::as_array_mut)
                .ok_or(INVALID)?;
            for item in items {
                upgrade(item.get_mut("look").ok_or(INVALID)?)?;
            }
        }
        validate_look(&data["config"], true)?;
        validate(&data["profiles"])?;
        Ok(())
    }
}

fn merge(cfg: &mut Value, v: &Value) {
    cfg.as_object_mut()
        .unwrap()
        .extend(v.as_object().unwrap().clone());
}
fn activate(cfg: &mut Value, index: usize) {
    let item = cfg["profiles"]["items"][index].clone();
    cfg["profiles"]["active"] = item["name"].clone();
    merge(cfg, &item["look"]);
}
fn add(cfg: &mut Value, item: Value) {
    let items = cfg["profiles"]["items"].as_array_mut().unwrap();
    items.push(item);
    let index = items.len() - 1;
    activate(cfg, index);
}
impl Store {
    fn profile_state(&self) -> Value {
        let p = &self.state["profiles"];
        let items = p["items"].as_array().unwrap();
        let names: Vec<_> = items.iter().map(|i| &i["name"]).collect();
        let selected = items.iter().find(|i| i["name"] == p["active"]).unwrap();
        json!({
            "profiles": names, "active": p["active"],
            "dirty": selected["look"] != look(&self.state),
            "canRestore": self.dir.join(ROLLBACK).is_file(),
            "config": self.studio()
        })
    }

    pub(super) fn profiles(&mut self, mut body: Value) -> Result<Value> {
        let p = &self.state["profiles"];
        let index = validate(p)?;
        let items = p["items"].as_array().unwrap();
        let active = &p["active"];
        if body.get("expectedActive").is_some_and(|a| a != active) {
            return Err(
                "Profil aktif berubah di Studio lain. Muat ulang sebelum melanjutkan.".into(),
            );
        }
        let taken = |n: &str| {
            items
                .iter()
                .any(|i| string(&i["name"]).to_lowercase() == n.to_lowercase())
        };
        let mut next = self.config();
        let mut before = None;
        let mut pending = Vec::new();
        let action = string(&body["action"]).to_owned();
        match action.as_str() {
            "list" => return Ok(self.profile_state()),
            "export" | "exportProfile" => {
                let mut data = if action == "export" {
                    backup(&next)
                } else {
                    json!({"version":2,"kind":"profile","profile":items[index]})
                };
                if body["includeSounds"] == true {
                    self.export_sounds(&mut data)?;
                }
                return Ok(json!({"data":data}));
            }
            "create" | "duplicate" | "rename" => {
                let n = name(&body["name"])?;
                if taken(n)
                    && !(action == "rename" && n.to_lowercase() == string(active).to_lowercase())
                {
                    return Err("Nama profil sudah digunakan.".into());
                }
                if action == "rename" {
                    next["profiles"]["active"] = json!(n);
                    next["profiles"]["items"][index]["name"] = json!(n);
                } else {
                    let style = if action == "create" {
                        look(&next)
                    } else {
                        items[index]["look"].clone()
                    };
                    add(&mut next, json!({"name":n,"look":style}));
                }
            }
            "activate" => activate(
                &mut next,
                items
                    .iter()
                    .position(|i| i["name"] == body["name"])
                    .ok_or("Profil tidak ditemukan.")?,
            ),
            "save" => next["profiles"]["items"][index]["look"] = look(&next),
            "delete" => {
                if items.len() == 1 {
                    return Err("Sisakan minimal satu profil.".into());
                }
                next["profiles"]["items"]
                    .as_array_mut()
                    .unwrap()
                    .remove(index);
                activate(&mut next, 0);
            }
            "resetText" | "resetLayout" => {
                let defaults = config::defaults();
                let keys = if action == "resetText" {
                    next["themePreferences"]
                        .as_object_mut()
                        .unwrap()
                        .remove(string(&self.state["theme"]));
                    &TEXT[..]
                } else {
                    &LAYOUT[..]
                };
                for k in keys {
                    next[*k] = defaults[*k].clone();
                }
            }
            "import" | "restore" => {
                let mut data = if action == "restore" {
                    let path = self.dir.join(ROLLBACK);
                    if !path.is_file() {
                        return Err("Belum ada cadangan sebelum impor.".into());
                    }
                    serde_json::from_slice(&bounded(&path, LIMIT)?).map_err(error)?
                } else {
                    before = Some(backup(&next));
                    body["data"].take()
                };
                validate_import(&mut data)?;
                if action == "import" {
                    pending = sounds::prepare(&data)?;
                }
                if data["kind"] == "profile" {
                    let mut item = data["profile"].take();
                    let original = string(&item["name"]);
                    let mut candidate = original.to_owned();
                    let mut n = 2;
                    while taken(&candidate) {
                        let suffix = format!(" ({n})");
                        candidate = shorten(original, 48 - suffix.len()) + &suffix;
                        n += 1;
                    }
                    item["name"] = json!(candidate);
                    add(&mut next, item);
                } else {
                    merge(&mut next, &data["config"]);
                    next["profiles"] = data["profiles"].take();
                }
            }
            _ => return Err("Aksi profil tidak dikenal.".into()),
        }
        let mut added = Vec::new();
        let result = (|| {
            for sound in pending {
                if self.save_sound(&sound)? {
                    added.push(sound.id);
                }
            }
            self.commit(next, before)
        })();
        if let Err(e) = result {
            for id in added {
                let _ = self.remove_sound(&id);
            }
            return Err(e);
        }
        Ok(self.profile_state())
    }
}
