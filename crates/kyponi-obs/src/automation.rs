use super::*;

fn stream_edge(before: &Value, after: &Value) -> Option<bool> {
    if before["connected"] != true || after["connected"] != true {
        return None;
    }
    let (a, b) = (
        before["streaming"].as_bool()?,
        after["streaming"].as_bool()?,
    );
    (a != b).then_some(b)
}

impl Controller {
    pub(super) fn note(&self, message: &str) {
        let mut core = self.0.core.lock();
        core.history.insert(
            0,
            format!("{} · {message}", chrono::Local::now().format("%H.%M.%S")),
        );
        core.history.truncate(30);
    }
    fn invoke(&self, name: &str) -> bool {
        (self.0.host)("action", json!({"name":name}))["ok"] == true
    }
    fn activate(&self, name: &str, reason: &str) {
        let s = self.host_state();
        if name.is_empty() || s["active"] == name {
            return;
        }
        let contains = |key: &str| {
            s[key]
                .as_array()
                .is_some_and(|list| list.iter().any(|v| v == name))
        };
        if !contains("profiles") {
            self.note("Profil tidak ditemukan. Periksa pemetaan.")
        } else if contains("missingThemes") {
            self.note("Tema profil belum terpasang.")
        } else if s["dirty"] == true || self.0.core.lock().editing {
            self.note("Simpan perubahan profil sebelum beralih.")
        } else if (self.0.host)("action", profile_request(name, &s))["ok"] == true {
            self.note(&format!("{reason} → {name}"))
        } else {
            self.note("Gagal mengaktifkan profil. Periksa penyimpanan lokal.")
        }
    }
    pub(super) fn action(&self, name: &str) {
        if self.0.core.lock().recording {
            return;
        }
        if let Some(index) = name
            .strip_prefix("profile")
            .and_then(|v| v.parse::<usize>().ok())
            .and_then(|n| n.checked_sub(1))
        {
            if !self.0.core.lock().locked {
                if let Some(profile) = self.host_state()["profiles"][index].as_str() {
                    self.activate(profile, "Pintasan atau tray");
                }
            }
        } else if name == "studio" {
            self.toggle();
        } else if matches!(name, "hide" | "mute" | "clear" | "pause") {
            self.invoke(name);
        }
        self.refresh();
    }
    pub(super) fn publish(&self, generation: u64, status: Value) -> bool {
        let (edge, changed, suspended) = {
            let mut c = self.0.core.lock();
            if generation != c.generation {
                return false;
            }
            let changed = c.obs["scene"] != status["scene"];
            let edge = stream_edge(&c.obs, &status);
            c.obs = status;
            (edge, changed, c.suspended)
        };
        let s = self.settings();
        if !suspended {
            if edge == Some(true) {
                self.activate(
                    s["startProfile"].as_str().unwrap_or_default(),
                    "Siaran dimulai",
                );
                let host = self.host_state();
                if s["startChat"] == true
                    && !matches!(
                        host["youtube"].as_str(),
                        Some("connected" | "connecting" | "reconnecting")
                    )
                {
                    if host["targetConfirmed"] != true {
                        self.note("Konfirmasi kanal YouTube sebelum mengaktifkan chat.")
                    } else if self.invoke("connect") {
                        self.note("Menghubungkan chat saat siaran dimulai.")
                    } else {
                        self.note("Gagal menyambungkan chat.")
                    }
                }
            } else if edge == Some(false) {
                if s["stopChat"] == true && self.invoke("disconnect") {
                    self.note("Siaran selesai, chat diputus.")
                }
                if s["clearOnStop"] == true && self.invoke("clear") {
                    self.note("Siaran selesai, overlay dibersihkan.")
                }
            }
        }
        if changed {
            self.queue_scene();
        }
        self.refresh();
        true
    }
    pub(super) fn exit_obs(&self, generation: u64) {
        let should = {
            let c = self.0.core.lock();
            c.generation == generation && !c.suspended && c.store.settings["standbyOnClose"] == true
        };
        if should && self.invoke("disconnect") {
            self.note("OBS ditutup. Chat masuk mode siaga.")
        }
    }
    pub(super) fn queue_scene(&self) {
        let (rev, scene, sync) = {
            let mut c = self.0.core.lock();
            c.scene_revision += 1;
            if c.suspended {
                return;
            }
            (
                c.scene_revision,
                c.obs["scene"].clone(),
                c.store.settings["sceneSync"] == true,
            )
        };
        if !sync {
            self.overrides(&Value::Null);
            return;
        }
        if !scene.is_string() {
            return;
        }
        let ctl = self.clone();
        tauri::async_runtime::spawn(async move {
            sleep(Duration::from_millis(240)).await;
            if ctl.0.core.lock().scene_revision != rev {
                return;
            }
            let settings = ctl.settings();
            let rule = settings["mappings"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["scene"] == scene);
            ctl.overrides(rule.unwrap_or(&Value::Null));
            let profile = rule.map_or(&settings["fallback"], |v| &v["profile"]);
            ctl.activate(
                profile.as_str().unwrap_or(""),
                &format!("Scene {}", scene.as_str().unwrap_or("")),
            );
            ctl.refresh();
        });
    }
    fn overrides(&self, rule: &Value) {
        let state = self.host_state();
        for (i, (field, key)) in [("hidden", "hide"), ("muted", "mute")]
            .into_iter()
            .enumerate()
        {
            let actual = state[field] == true;
            let change = override_change(
                &mut self.0.core.lock().restore[i],
                actual,
                rule[key] == true,
            );
            if change && self.invoke(key) {
                self.note(match (key, actual) {
                    ("hide", false) => "Overlay tersembunyi",
                    ("hide", true) => "Overlay ditampilkan",
                    (_, false) => "Audio dibisukan",
                    _ => "Audio diaktifkan",
                });
            }
        }
    }
}
fn override_change(restore: &mut Option<bool>, actual: bool, enabled: bool) -> bool {
    if enabled {
        restore.get_or_insert(actual);
        !actual
    } else {
        restore.take() == Some(false) && actual
    }
}
#[test]
fn require_stream_edges() {
    let off = json!({"connected":true,"streaming":false});
    let on = json!({"connected":true,"streaming":true});
    assert_eq!(stream_edge(&on, &obs::empty()), None);
    assert_eq!(stream_edge(&obs::empty(), &on), None);
    assert_eq!(stream_edge(&off, &on), Some(true));
    assert_eq!(stream_edge(&on, &off), Some(false));
    assert_eq!(stream_edge(&on, &on), None);
}
#[test]
fn manual_override_wins() {
    let mut saved = None;
    assert!(override_change(&mut saved, false, true));
    assert!(!override_change(&mut saved, false, false));
    assert!(!override_change(&mut saved, true, true));
    assert!(!override_change(&mut saved, true, false));
}

fn profile_request(name: &str, state: &Value) -> Value {
    json!({"name":"profile","profile":name,"expectedActive":state["active"]})
}
#[test]
fn activation_checks_observed_profile() {
    assert_eq!(
        profile_request("Game", &json!({"active":"Utama"})),
        json!({"name":"profile","profile":"Game","expectedActive":"Utama"})
    );
}
