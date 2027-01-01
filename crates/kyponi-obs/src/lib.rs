mod automation;
mod desktop;
mod obs;
mod settings;
#[cfg(test)]
mod tests;

use parking_lot::Mutex;
use serde_json::{json, Value};
use settings::{normalize, same, Store};
use std::sync::Arc;
use tauri::{Emitter, Manager};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{sleep, Duration, Instant};

pub type Host = Arc<dyn Fn(&str, Value) -> Value + Send + Sync>;
type Reply = oneshot::Sender<Result<(), String>>;
type Setup = (Value, Reply);
fn should_start(enabled: bool, locked: bool, generation: u64) -> bool {
    enabled && !locked && generation == 0
}
fn should_retry(enabled: bool, error: &str) -> bool {
    enabled && error != obs::AUTH
}

struct Core {
    store: Store,
    obs: Value,
    desktop: Value,
    secure: Option<bool>,
    locked: bool,
    closed: bool,
    editing: bool,
    suspended: bool,
    recording: bool,
    restore: [Option<bool>; 2],
    history: Vec<String>,
    scene_revision: u64,
    generation: u64,
    session: Option<mpsc::Sender<Setup>>,
    last_profile: Value,
}
impl Core {
    fn disconnect(&mut self) {
        self.generation += 1;
        self.session = None;
        self.scene_revision += 1;
        self.obs = obs::empty();
    }
}

async fn wait_for_retry(
    delay: Duration,
    rx: &mut mpsc::Receiver<Setup>,
    enabled: impl FnOnce() -> bool,
) -> bool {
    tokio::select! {
        _ = sleep(delay) => enabled(),
        _ = rx.recv() => false,
    }
}

struct Inner {
    app: tauri::AppHandle,
    host: Host,
    core: Mutex<Core>,
    shortcuts: bool,
    tray_key: Mutex<Value>,
    command: tokio::sync::Mutex<()>,
}
#[derive(Clone)]
pub struct Controller(Arc<Inner>);
pub fn attach(app: &tauri::AppHandle, host: Host) -> Result<Controller, String> {
    let dir = host("dir", Value::Null);
    let store = Store::load(
        dir.as_str()
            .filter(|s| !s.is_empty())
            .ok_or("Lokasi pengaturan tidak valid.")?
            .into(),
    );
    let shortcuts = app
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .is_ok();
    let core = Core {
        store,
        obs: obs::empty(),
        desktop: json!({"tray":false,"registered":[],"failed":[],"loginError":""}),
        secure: None,
        locked: false,
        closed: false,
        editing: false,
        suspended: false,
        recording: false,
        restore: [None; 2],
        history: vec![],
        scene_revision: 0,
        generation: 0,
        session: None,
        last_profile: Value::Null,
    };
    let c = Controller(Arc::new(Inner {
        app: app.clone(),
        host,
        core: Mutex::new(core),
        shortcuts,
        tray_key: Mutex::new(Value::Null),
        command: Default::default(),
    }));
    c.install()?;
    if c.0.core.lock().store.read_error {
        c.note("Periksa pengaturan desktop dan masukkan ulang sandi OBS.")
    }
    c.refresh();
    let ctl = c.clone();
    tauri::async_runtime::spawn(async move {
        let available = tauri::async_runtime::spawn_blocking(settings::secure)
            .await
            .unwrap_or(false);
        ctl.0.core.lock().secure = Some(available);
        ctl.refresh();
        let _guard = ctl.0.command.lock().await;
        if ctl.can_autoconnect() {
            let credentials = ctl.password(ctl.settings(), Value::Null).await;
            if let Ok(password) = credentials {
                if ctl.can_autoconnect() {
                    let _ = ctl.start(password).await;
                }
            } else {
                ctl.note("Periksa koneksi dan kata sandi OBS.");
                ctl.refresh();
            }
        }
    });
    Ok(c)
}
impl Controller {
    fn window(&self) -> Option<tauri::WebviewWindow> {
        self.0.app.get_webview_window("main")
    }
    fn host_state(&self) -> Value {
        (self.0.host)("state", Value::Null)
    }
    fn settings(&self) -> Value {
        self.0.core.lock().store.settings.clone()
    }
    async fn password(&self, settings: Value, data: Value) -> Result<String, String> {
        // Unlock prompts can block. Never hold the Studio state lock while waiting for the OS.
        let store = self.0.core.lock().store.clone();
        tauri::async_runtime::spawn_blocking(move || store.password(&settings, &data))
            .await
            .map_err(|_| "Kunci sistem tidak tersedia.")?
    }
    fn can_autoconnect(&self) -> bool {
        let c = self.0.core.lock();
        should_start(
            c.store.settings["autoConnect"] == true,
            c.locked,
            c.generation,
        )
    }
    async fn save(
        &self,
        patch: Value,
        name: Option<String>,
        password: Option<String>,
    ) -> Result<(), String> {
        let (store, generation) = {
            let c = self.0.core.lock();
            if c.locked {
                return Err("Studio dikunci.".into());
            }
            (c.store.clone(), c.generation)
        };
        let ctl = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            store.save_with(
                &patch,
                name.as_deref(),
                password.as_deref(),
                |next, file| {
                    let mut c = ctl.0.core.lock();
                    if c.closed || c.locked || generation != c.generation {
                        return Err("Studio ditutup atau dikunci.".into());
                    }
                    next.persist(file)?;
                    // Stop retries against the previous endpoint before keyring cleanup.
                    if password.is_some() || !same(&c.store.settings, &next.settings) {
                        c.disconnect();
                    }
                    c.store = next;
                    Ok(())
                },
            )
        })
        .await
        .map_err(|_| "Gagal menyimpan pengaturan desktop.")?
    }
    pub fn wait_for_stream(&self) -> bool {
        self.settings()["startChat"] == true
    }
    fn snapshot(&self) -> Value {
        let state = self.host_state();
        let c = self.0.core.lock();
        let mut v = json!({
            "settings": c.store.settings, "sourceName": c.store.name,
            "hasPassword": c.store.has_password() && c.secure.is_some(),
            "secure": c.secure.unwrap_or(false),
            "obs": c.obs, "desktop": c.desktop, "locked": c.locked,
            "suspended": c.suspended,"history": c.history
        });
        for k in [
            "youtube",
            "active",
            "profiles",
            "missingThemes",
            "hidden",
            "paused",
            "muted",
        ] {
            v[k] = state[k].clone();
        }
        v
    }
    pub fn refresh(&self) {
        let v = self.snapshot();
        let prev = std::mem::replace(&mut self.0.core.lock().last_profile, v["active"].clone());
        if !prev.is_null() && prev != v["active"] {
            let _ = self.0.app.emit("ky:profile", &v["active"]);
        }
        let _ = self.0.app.emit("ky:state", &v);
        self.update_tray(v);
    }
    fn disconnect(&self) {
        self.0.core.lock().disconnect();
    }
    async fn start(&self, password: String) -> Result<(), String> {
        let (tx, rx) = mpsc::channel(1);
        let (ready, wait) = oneshot::channel();
        let generation = {
            let mut c = self.0.core.lock();
            if c.closed || c.locked {
                return Err("Studio ditutup atau dikunci.".into());
            }
            c.disconnect();
            c.session = Some(tx);
            c.generation
        };
        let ctl = self.clone();
        tauri::async_runtime::spawn(async move {
            ctl.run(generation, password, rx, ready).await;
        });
        wait.await.map_err(|_| "Koneksi OBS dibatalkan.")?
    }
    async fn run(
        &self,
        generation: u64,
        password: String,
        mut rx: mpsc::Receiver<Setup>,
        ready: Reply,
    ) {
        let mut ready = Some(ready);
        let mut delay = 1;
        let settings = self.settings();
        let url = format!("http://localhost:{}/overlay", self.host_state()["port"]);
        loop {
            {
                let mut c = self.0.core.lock();
                if c.generation != generation {
                    return;
                }
                c.obs["connecting"] = json!(true);
                c.obs["error"] = json!("");
            }
            self.refresh();
            // Only one task reads this socket. Setup requests and status reads share its request IDs.
            let result = async {
                let mut session = obs::Session::open(&settings,&password).await?;
                let mut first = true;
                loop {
                    if session.exit {
                        self.exit_obs(generation);
                        return Err("OBS ditutup.".to_string());
                    }
                    if first || session.refresh_at.is_some_and(|t| t <= Instant::now()) {
                        let name = self.0.core.lock().store.name.clone();
                        let status = session.refresh(&name, &url).await;
                        if session.exit { continue; }
                        if !self.publish(generation, status?) {return Ok(())}
                        delay = 1;
                        first = false;
                        if let Some(r) = ready.take() {let _ = r.send(Ok(()));}
                        continue;
                    }
                    let deadline = session.refresh_at.unwrap_or_else(|| Instant::now()+Duration::from_secs(86400));
                    tokio::select! {
                        msg = session.read() => { msg?; }
                        _ = tokio::time::sleep_until(deadline) => {}
                        msg = rx.recv() => {
                            let Some((data, reply)) = msg else {return Ok(())};
                            let result = self.setup(&mut session, generation, &url, data).await;
                            let fatal = result.as_ref().err().filter(|e| obs::transport_error(e)).cloned();
                            let _ = reply.send(result);
                            if let Some(error) = fatal {return Err(error)}
                        }
                    }
                }
            }.await;
            let Err(error) = result else { return };
            {
                let mut c = self.0.core.lock();
                if c.generation != generation {
                    return;
                }
                c.scene_revision += 1;
                c.obs = obs::empty();
                c.obs["error"] = json!(error);
            }
            self.refresh();
            if let Some(r) = ready.take() {
                let _ = r.send(Err(error.clone()));
            }
            if !should_retry(self.settings()["reconnect"] == true, &error) {
                return;
            }
            if !wait_for_retry(Duration::from_secs(delay), &mut rx, || {
                self.settings()["reconnect"] == true
            })
            .await
            {
                return;
            }
            delay = (delay * 2).min(30);
        }
    }
    async fn setup(
        &self,
        session: &mut obs::Session,
        generation: u64,
        url: &str,
        data: Value,
    ) -> Result<(), String> {
        let scene = data["scene"].as_str().ok_or("Scene tidak valid.")?;
        let name = self.0.core.lock().store.name.clone();
        let input = session
            .setup(scene, data["name"].as_str().unwrap_or(&name), url, &data)
            .await?;
        let status = session.refresh(&input, url).await?;
        if !self.publish(generation, status) {
            return Err("Koneksi OBS berubah.".into());
        }
        self.save(json!({}), Some(input), None).await?;
        self.note("Sumber OBS siap.");
        Ok(())
    }
    pub async fn command(&self, op: String, data: Value) -> Result<Value, String> {
        if op == "get" {
            return Ok(self.snapshot());
        }
        if op == "editing" {
            self.0.core.lock().editing = data["pending"] == true;
            return Ok(Value::Null);
        }
        if op == "lock" {
            let mut c = self.0.core.lock();
            c.locked = !c.locked;
            drop(c);
            self.refresh();
            return Ok(self.snapshot());
        }
        let _guard = if op == "setup" {
            self.0
                .command
                .try_lock()
                .map_err(|_| "Perintah Studio sedang berjalan.")?
        } else {
            self.0.command.lock().await
        };
        if self.0.core.lock().locked && !matches!(op.as_str(), "recording" | "shortcut") {
            return Err("Buka kunci Studio dahulu.".into());
        }
        match op.as_str() {
            "recording" => {
                self.0.core.lock().recording = data["enabled"] == true;
                self.bind();
            }
            "shortcut" => {
                if let Some(key) = data["name"].as_str() {
                    if self.0.core.lock().desktop["failed"]
                        .as_array()
                        .unwrap()
                        .contains(&data["name"])
                    {
                        self.action(key);
                    }
                }
            }
            "save" => {
                let prev = self.settings();
                self.save(data, None, None).await?;
                let next = self.settings();
                self.apply(&prev);
                if ["sceneSync", "fallback", "mappings"]
                    .iter()
                    .any(|k| prev[*k] != next[*k])
                {
                    self.queue_scene();
                }
            }
            "connect" | "test" => {
                let settings = normalize(&self.settings(), &data)?;
                let password = self.password(settings.clone(), data.clone()).await?;
                if self.0.core.lock().locked {
                    return Err("Studio dikunci.".into());
                }
                let remember = data["remember"] == true;
                if op == "test"
                    || remember && data["password"].as_str().is_some_and(|p| !p.is_empty())
                {
                    obs::Session::open(&settings, &password).await?;
                }
                if op == "connect" {
                    let endpoint = json!({
                       "host":settings["host"],"port":settings["port"],
                       "reconnect":settings["reconnect"]
                    });
                    self.save(
                        endpoint,
                        None,
                        Some(if remember {
                            password.clone()
                        } else {
                            String::new()
                        }),
                    )
                    .await?;
                    if self.0.core.lock().locked {
                        self.disconnect();
                        self.refresh();
                        return Err("Studio dikunci.".into());
                    }
                    self.start(password).await?;
                }
            }
            "disconnect" => self.disconnect(),
            "forget" => {
                self.save(json!({}), None, Some(String::new())).await?;
            }
            "setup" => {
                let (tx, rx) = oneshot::channel();
                {
                    let c = self.0.core.lock();
                    if !matches!(
                        c.store.settings["host"].as_str(),
                        Some("localhost" | "127.0.0.1" | "::1")
                    ) {
                        return Err(
                            "Tambahkan Browser Source dari PC yang menjalankan KY-Poni.".into()
                        );
                    }
                    if c.obs["connected"] != true {
                        return Err("OBS belum terhubung.".into());
                    }
                    let empty_name =
                        settings::text(data.get("name").unwrap_or(&json!(c.store.name)), 256)?
                            .trim()
                            .is_empty();
                    if empty_name || !c.obs["scenes"].as_array().unwrap().contains(&data["scene"]) {
                        return Err("Periksa scene dan nama sumber.".into());
                    }
                    c.session
                        .as_ref()
                        .ok_or("OBS belum terhubung.")?
                        .try_send((data, tx))
                        .map_err(|_| "Pemasangan sedang berjalan.")?;
                }
                rx.await.map_err(|_| "Koneksi OBS terputus.")??;
            }
            "suspend" => {
                let paused = {
                    let mut c = self.0.core.lock();
                    c.suspended = !c.suspended;
                    c.suspended
                };
                self.queue_scene();
                self.note(if paused {
                    "Otomatisasi dijeda."
                } else {
                    "Otomatisasi dilanjutkan."
                });
            }
            _ => return Err("Perintah Studio tidak dikenal.".into()),
        }
        self.refresh();
        Ok(self.snapshot())
    }
}
