//! Local KY-Poni state. Share a single Store across Studio requests.
mod config;
mod live;
mod profiles;
mod sounds;
#[cfg(test)]
mod tests;
pub use live::Live;

use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

type Result<T> = std::result::Result<T, String>;
const LIMIT: usize = 2 * 1024 * 1024;
const TOO_LARGE: &str = "Ukuran konfigurasi melebihi 2 MB.";
const ROLLBACK: &str = "config.json.before-import";

fn string(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}
fn shorten(s: &str, mut len: usize) -> String {
    s.chars()
        .take_while(|c| {
            if c.len_utf16() <= len {
                len -= c.len_utf16();
                true
            } else {
                false
            }
        })
        .collect()
}
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn bounded(path: &Path, limit: usize) -> Result<Vec<u8>> {
    let info = fs::symlink_metadata(path).map_err(error)?;
    if !info.is_file() || info.len() > limit as u64 {
        return Err("Ukuran atau tipe berkas tidak valid.".into());
    }
    fs::read(path).map_err(error)
}
fn atomic(path: &Path, data: &[u8], replace: bool) -> Result<()> {
    let mut temp = NamedTempFile::new_in(path.parent().unwrap()).map_err(error)?;
    temp.write_all(data).map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    if replace {
        temp.persist(path).map_err(error)?;
    } else {
        temp.persist_noclobber(path).map_err(error)?;
    }
    Ok(())
}
fn serialize(v: &Value) -> Result<Vec<u8>> {
    let data = serde_json::to_vec_pretty(v).map_err(error)?;
    if data.len() > LIMIT {
        return Err(TOO_LARGE.into());
    }
    Ok(data)
}
pub struct Store {
    dir: PathBuf,
    state: Value,
}
impl Store {
    /// Open the caller-selected v1 data directory. Existing settings are backed up
    /// byte-for-byte before in-memory migration. Saving is deferred until an edit.
    pub fn open(dir: &Path) -> Result<Self> {
        fs::create_dir_all(dir).map_err(error)?;
        let path = dir.join("config.json");
        let mut state = if path.try_exists().map_err(error)? {
            let info = fs::symlink_metadata(&path).map_err(error)?;
            if !info.is_file() {
                return Err("Berkas konfigurasi tidak valid.".into());
            }
            let backup = dir.join("config.json.before-v2");
            if !backup.try_exists().map_err(error)? {
                let mut temp = NamedTempFile::new_in(dir).map_err(error)?;
                std::io::copy(&mut fs::File::open(&path).map_err(error)?, &mut temp)
                    .map_err(error)?;
                temp.as_file().sync_all().map_err(error)?;
                temp.persist_noclobber(backup).map_err(error)?;
            }
            let raw = if info.len() > LIMIT as u64 {
                Value::Null
            } else {
                serde_json::from_slice(&bounded(&path, LIMIT)?).unwrap_or(Value::Null)
            };
            let mut cfg = if raw.is_object() {
                config::migrate(&raw)
            } else {
                config::defaults()
            };
            if !raw["profiles"].is_null() {
                let mut profiles = raw["profiles"].clone();
                // Preserve malformed local collections so an unrelated settings
                // edit cannot replace the user's profiles. Profile actions validate them.
                profiles::migrate(&mut profiles);
                cfg["profiles"] = profiles;
            }
            cfg
        } else {
            config::defaults()
        };
        if state["profiles"].is_null() {
            state["profiles"] =
                json!({"active":"Utama","items":[{"name":"Utama","look":profiles::look(&state)}]});
        }
        Ok(Self {
            dir: dir.to_owned(),
            state,
        })
    }

    /// Full private state including profiles, target, and filters. Never broadcast.
    pub fn config(&self) -> Value {
        self.state.clone()
    }
    fn studio(&self) -> Value {
        let mut cfg = self.config();
        cfg.as_object_mut().unwrap().remove("profiles");
        cfg
    }
    /// Public appearance and audio fields for CONFIG_UPDATED.
    pub fn overlay_config(&self) -> Value {
        profiles::look(&self.state)
    }

    fn commit(&mut self, next: Value, rollback: Option<Value>) -> Result<()> {
        let data = serialize(&next)?;
        if let Some(old) = rollback {
            atomic(&self.dir.join(ROLLBACK), &serialize(&old)?, true)?;
        }
        atomic(&self.dir.join("config.json"), &data, true)?;
        self.state = next;
        Ok(())
    }
    /// Merge a partial Studio, target, or theme patch. Returns the saved Studio config.
    pub fn update(&mut self, patch: &Value) -> Result<Value> {
        let mut next = self.config();
        config::apply(&mut next, patch);
        self.commit(next, None)?;
        Ok(self.studio())
    }
    pub fn request(&mut self, method: &str, path: &str, body: Value) -> Result<Value> {
        match (method, path) {
            ("GET", "/api/config") => Ok(self.studio()),
            ("POST", "/api/config") => Ok(json!({"success":true,"config":self.update(&body)?})),
            ("GET", "/api/profiles") => self.profiles(json!({"action":"list"})),
            ("POST", "/api/profiles") => self.profiles(body),
            ("GET", "/api/sounds") => self.list_sounds(),
            ("POST", "/api/sounds") => self.upload_sound(&body),
            ("POST", "/api/sounds/delete") => {
                self.remove_sound(string(&body["id"]))?;
                Ok(json!({"success":true}))
            }
            _ => Err("Metode tidak didukung.".into()),
        }
    }
}
