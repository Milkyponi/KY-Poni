use axum::{
    body::Bytes,
    extract::{
        ws::{Message, WebSocket},
        DefaultBodyLimit, State, WebSocketUpgrade,
    },
    http::{header, HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use include_dir::{include_dir, Dir};
use kyponi_chat::Chat;
use kyponi_core::{Live, Store};
use parking_lot::Mutex;
use serde_json::{json, Value as V};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
};
use tokio::sync::{mpsc, watch};
#[cfg(test)]
mod contracts;
mod downloads;
const VERSION: &str = env!("CARGO_PKG_VERSION");
static PUBLIC: Dir = include_dir!("$CARGO_MANIFEST_DIR/../../dist/studio");
type Result<T> = std::result::Result<T, String>;
struct Client {
    tx: mpsc::Sender<String>,
    external: bool,
    audio: bool,
}
struct Data {
    store: Store,
    live: Live,
    filters: V,
    clients: BTreeMap<u64, Client>,
}
struct Inner {
    port: u16,
    dir: PathBuf,
    chat: Chat,
    data: Mutex<Data>,
    refresh: watch::Sender<u64>,
    stop: watch::Sender<bool>,
    downloads: downloads::Manager,
    seq: AtomicU64,
    runtime: tokio::runtime::Handle,
}
#[derive(Clone)]
pub struct Server(Arc<Inner>);
impl Data {
    fn count(&self) -> usize {
        self.clients.values().filter(|c| c.external).count()
    }
    fn send(&mut self, v: V) -> bool {
        let test = v["type"] == "AUDIO_TEST";
        let audio = (test || v["type"] == "CHAT_MESSAGE")
            && !self.live.muted
            && !self.live.paused
            && !self.live.hidden;
        let mut sent = false;
        let text = v.to_string();
        // Leave room for state changes when a chat burst outruns a browser.
        self.clients.retain(|_, c| {
            if v["type"] == "CHAT_MESSAGE" && c.tx.capacity() <= 16 {
                return true;
            }
            if audio && !sent && c.external && c.audio {
                let mut a = v.clone();
                if !test {
                    a["audible"] = json!(true);
                }
                sent = c.tx.try_send(a.to_string()).is_ok();
            } else if !test {
                return c.tx.try_send(text.clone()).is_ok();
            }
            true
        });
        sent
    }
    fn count_change(&mut self) {
        self.send(json!({"type":"OVERLAY_COUNT","count":self.count()}));
    }
    fn config_changed(&mut self) {
        self.filters = self.store.config()["filters"].clone();
        self.live.update_filters(&self.filters);
        self.send(json!({"type":"CONFIG_UPDATED","config":self.store.overlay_config()}));
    }
    fn live_action(&mut self, action: &str, toggle: bool) -> Result<V> {
        match action {
            "mute" | "unmute" => {
                self.live.muted = if toggle {
                    !self.live.muted
                } else {
                    action == "mute"
                }
            }
            "pause" | "resume" => {
                self.live.paused = if toggle {
                    !self.live.paused
                } else {
                    action == "pause"
                }
            }
            "hide" | "show" => {
                self.live.hidden = if toggle {
                    !self.live.hidden
                } else {
                    action == "hide"
                }
            }
            "clear" => {
                self.send(json!({"type":"OVERLAY_CLEAR"}));
            }
            _ => return Err("Aksi live tidak dikenal.".into()),
        }
        let v = self.live.snapshot();
        self.send(json!({"type":"LIVE_STATE","data":v}));
        Ok(v)
    }
}
pub fn config_dir() -> PathBuf {
    std::env::var_os("KY_PONI_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            dirs::config_dir()
                .expect("Direktori konfigurasi")
                .join(if cfg!(target_os = "linux") {
                    "ky-poni"
                } else {
                    "KY-Poni"
                })
        })
}
impl Server {
    pub async fn start(port: u16, dir: PathBuf) -> Result<Self> {
        let socket = tokio::net::TcpListener::bind(("127.0.0.1", port))
            .await
            .map_err(|e| format!("Port {port}: {e}"))?;
        let port = socket.local_addr().map_err(|e| e.to_string())?.port();
        let store = Store::open(&dir)?;
        let filters = store.config()["filters"].clone();
        let (tx, mut rx) = mpsc::channel::<V>(512);
        let server = Self(Arc::new(Inner {
            port,
            dir,
            chat: Chat::new(tx),
            data: Mutex::new(Data {
                store,
                filters,
                live: Live::default(),
                clients: BTreeMap::new(),
            }),
            refresh: watch::channel(0).0,
            stop: watch::channel(false).0,
            downloads: Default::default(),
            seq: AtomicU64::new(0),
            runtime: tokio::runtime::Handle::current(),
        }));
        let router = Router::new()
            .route("/ws", get(ws))
            .fallback(route)
            .layer(DefaultBodyLimit::max(42 * 1024 * 1024))
            .with_state(server.clone());
        let mut shutdown = server.shutdown_signal();
        tokio::spawn(async move {
            let _ = axum::serve(socket, router)
                .with_graceful_shutdown(async move {
                    let _ = shutdown.changed().await;
                })
                .await;
        });
        let weak = Arc::downgrade(&server.0);
        tokio::spawn(async move {
            while let Some(mut event) = rx.recv().await {
                let Some(inner) = weak.upgrade() else { break };
                if !inner.chat.accepts(&event) {
                    continue;
                }
                if let Some(object) = event.as_object_mut() {
                    object.remove("_generation");
                }
                let mut data = inner.data.lock();
                let Data { live, filters, .. } = &mut *data;
                if event["type"] == "CHAT_MESSAGE" {
                    if !live.receive(&event["data"], filters) {
                        continue;
                    }
                } else if event["type"] == "SYSTEM_STATUS" {
                    let v = &event["data"];
                    live.status(v["status"].as_str().unwrap_or("idle"), v["liveId"].as_str());
                    enrich(&mut event["data"], &data);
                    inner.refresh.send_modify(|n| *n += 1);
                }
                data.send(event);
            }
        });
        Ok(server)
    }
    pub fn port(&self) -> u16 {
        self.0.port
    }
    pub fn changes(&self) -> watch::Receiver<u64> {
        self.0.refresh.subscribe()
    }
    pub fn shutdown_signal(&self) -> watch::Receiver<bool> {
        self.0.stop.subscribe()
    }
    fn refresh(&self) {
        self.0.refresh.send_modify(|n| *n += 1)
    }
    fn status(&self) -> V {
        let mut v = self.0.chat.status();
        enrich(&mut v, &self.0.data.lock());
        v
    }
    pub fn auto_connect(&self) {
        let s = self.clone();
        self.0.runtime.spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
            if s.0.chat.status()["status"] == "idle" {
                s.host("action", json!({"name":"connect"}));
            }
        });
    }
    pub fn host(&self, op: &str, arg: V) -> V {
        let _guard = self.0.runtime.enter();
        let mut d = self.0.data.lock();
        match op {
            "dir" => return json!(self.0.dir),
            "state" => {
                let cfg = d.store.config();
                let profiles = &cfg["profiles"];
                let items = profiles["items"]
                    .as_array()
                    .map(|v| v.as_slice())
                    .unwrap_or_default();
                let names: Vec<_> = items.iter().map(|i| &i["name"]).collect();
                let missing: Vec<_> = items
                    .iter()
                    .filter(|i| !downloads::has_theme(&self.0.dir, string(&i["look"]["theme"])))
                    .map(|i| &i["name"])
                    .collect();
                let dirty = profile_dirty(&cfg);
                return json!({"profiles":names,"active":profiles["active"],"missingThemes":missing,"hidden":d.live.hidden,"paused":d.live.paused,"muted":d.live.muted,"youtube":self.0.chat.status()["status"],"dirty":dirty,"targetConfirmed":cfg["targetConfirmed"],"port":self.port()});
            }
            "action" => {}
            _ => return json!({"ok":false}),
        }
        let res = match string(&arg["name"]) {
            "profile" => {
                let cfg = d.store.config();
                if profile_dirty(&cfg) || arg["expectedActive"] != cfg["profiles"]["active"] {
                    Err("Profil telah berubah. Simpan dahulu.".into())
                } else {
                    d.store.request("POST","/api/profiles",json!({"action":"activate","name":arg["profile"],"expectedActive":arg["expectedActive"]})).map(|_|d.config_changed())
                }
            }
            "connect" => {
                let c = d.store.config();
                if c["targetConfirmed"] == true {
                    self.0.chat.connect(string(&c["target"]))
                } else {
                    Err("Konfirmasi kanal dahulu.".into())
                }
            }
            "disconnect" => {
                self.0.chat.disconnect();
                Ok(())
            }
            name => d.live_action(name, true).map(|_| ()),
        };
        drop(d);
        self.refresh();
        match res {
            Ok(()) => json!({"ok":true}),
            Err(e) => json!({"ok":false,"error":e}),
        }
    }
}
fn enrich(v: &mut V, d: &Data) {
    v["version"] = json!(VERSION);
    v["overlayCount"] = json!(d.count());
    v["paused"] = json!(d.live.paused);
    v["hidden"] = json!(d.live.hidden);
    v["muted"] = json!(d.live.muted);
}
fn string(v: &V) -> &str {
    v.as_str().unwrap_or_default()
}
fn trusted(host: &str, origin: Option<&str>, port: u16) -> bool {
    let local = |s: &str| s == format!("localhost:{port}") || s == format!("127.0.0.1:{port}");
    local(host) && origin.is_none_or(|o| o.strip_prefix("http://").is_some_and(local))
}
fn allowed(headers: &HeaderMap, s: &Server) -> bool {
    let get = |k| headers.get(k).map(|v| v.to_str().unwrap_or_default());
    trusted(
        get(header::HOST).unwrap_or_default(),
        get(header::ORIGIN),
        s.port(),
    )
}
async fn ws(State(s): State<Server>, headers: HeaderMap, upgrade: WebSocketUpgrade) -> Response {
    if !allowed(&headers, &s) {
        return StatusCode::FORBIDDEN.into_response();
    }
    upgrade
        .max_message_size(8192)
        .on_upgrade(move |socket| session(s, socket))
}
async fn session(s: Server, mut socket: WebSocket) {
    let (tx, mut rx) = mpsc::channel(128);
    let id = s.0.seq.fetch_add(1, Ordering::Relaxed);
    {
        let mut status = s.0.chat.status();
        let mut d = s.0.data.lock();
        enrich(&mut status, &d);
        let _ = tx.try_send(json!({"type":"SYSTEM_STATUS","data":status}).to_string());
        d.clients.insert(
            id,
            Client {
                tx,
                external: false,
                audio: false,
            },
        );
    }
    while !rx.is_closed() {
        tokio::select! {
         event=rx.recv()=>{
            let Some(msg)=event else{break};
            let send=socket.send(Message::Text(msg.into()));
            if !matches!(tokio::time::timeout(std::time::Duration::from_secs(3),send).await,Ok(Ok(()))){break}
         }
         frame=socket.recv()=>match frame{
           Some(Ok(Message::Text(text)))=>{
            let Ok(m)=serde_json::from_str::<V>(&text) else{continue};
            if m["type"]=="REGISTER_OVERLAY"{
             let mut d=s.0.data.lock();
             if let Some(c)=d.clients.get_mut(&id){c.external=m["preview"]==false;c.audio=m["audio"]==true;}
             d.count_change();
            }
           }
           Some(Ok(Message::Close(_)))|None|Some(Err(_))=>break,_=>{}
         }
        }
    }
    let mut d = s.0.data.lock();
    d.clients.remove(&id);
    d.count_change();
}
fn safe_path(p: &str) -> bool {
    !p.is_empty()
        && !p.contains(['\\', ':', '\0'])
        && p.split('/').all(|c| !matches!(c, "" | "." | ".."))
}
fn error(code: StatusCode, msg: &str) -> Response {
    (code, Json(json!({"error":msg}))).into_response()
}
fn file(mime: &str, bytes: impl Into<axum::body::Body>) -> Response {
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes.into(),
    )
        .into_response()
}
async fn route(
    State(s): State<Server>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if !allowed(&headers, &s) {
        return error(StatusCode::FORBIDDEN, "Origin tidak dikenal.");
    }
    let path = uri.path();
    if method == Method::GET {
        if let Some(id) = path.strip_prefix("/api/sounds/") {
            return match s.0.data.lock().store.sound(id) {
                Ok((mime, bytes)) => file(mime, bytes),
                Err(e) => error(StatusCode::NOT_FOUND, &e),
            };
        }
        if !path.starts_with("/api/") {
            let path = percent_encoding::percent_decode_str(path).decode_utf8_lossy();
            let rel = match path.as_ref() {
                "/" => "index.html",
                "/overlay" => "overlay.html",
                p => p.trim_start_matches('/'),
            };
            if !safe_path(rel) {
                return StatusCode::BAD_REQUEST.into_response();
            }
            let mime = mime_guess::from_path(rel).first_or_octet_stream();
            if let Some(p) = rel.strip_prefix("themes/") {
                if let Some((id, sub)) = p.split_once('/') {
                    if let Some(bytes) = downloads::theme_asset(&s.0.dir, id, sub) {
                        return file(mime.as_ref(), bytes);
                    }
                }
            }
            return PUBLIC
                .get_file(rel)
                .map(|f| file(mime.as_ref(), f.contents()))
                .unwrap_or_else(|| StatusCode::NOT_FOUND.into_response());
        }
    }
    let limit = match path {
        "/api/profiles" => 42,
        "/api/sounds" => 7,
        _ => 1,
    };
    if bytes.len() > limit * 1024 * 1024 {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    }
    let body = if bytes.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice::<V>(&bytes) {
            Ok(v) if v.is_object() => v,
            _ => return error(StatusCode::BAD_REQUEST, "JSON tidak valid."),
        }
    };
    let refresh = uri.query().is_some_and(|q| {
        q.split('&')
            .any(|kv| matches!(kv, "refresh=true" | "refresh=1"))
    });
    let mut reply = match api(&s, method.as_str(), path, body, refresh).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => error(
            if e.contains("dibatalkan") || e.starts_with("Hubungkan overlay") {
                StatusCode::CONFLICT
            } else if e == "404" {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            },
            &e,
        ),
    };
    reply.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    reply
}
async fn api(s: &Server, method: &str, path: &str, b: V, refresh: bool) -> Result<V> {
    let chat = &s.0.chat;
    match (method, path) {
        ("GET", "/api/version") => Ok(json!({"version":VERSION,"appName":"KY-Poni"})),
        ("GET", "/api/status") => Ok(s.status()),
        ("GET", "/api/live") => Ok(s.0.data.lock().live.snapshot()),
        ("POST", "/api/live") => {
            let mut d = s.0.data.lock();
            match string(&b["action"]) {
                "audioTest" => {
                    let role = string(&b["role"]);
                    if b["confirmed"] != true
                        || !matches!(
                            role,
                            "chat" | "mod" | "member" | "owner" | "superchat" | "membership"
                        )
                    {
                        return Err("Konfirmasi dan jenis suara diperlukan.".into());
                    }
                    let cfg = d.store.config();
                    if !d.send(json!({"type":"AUDIO_TEST","data":{"role":role,"audio":cfg["audio"],"theme":cfg["theme"]}})){return Err("Hubungkan overlay terbaru dan matikan jeda, sembunyikan, serta bisu.".into())}
                    Ok(json!({"success":true}))
                }
                "test" => {
                    if b["text"].as_str().is_none_or(|t| t.chars().count() > 4000) {
                        return Err("Teks uji maksimal 4000 karakter.".into());
                    }
                    let filters = b.get("filters").unwrap_or(&d.filters).clone();
                    Ok(d.live.test(&b, &filters))
                }
                action => {
                    let result = d.live_action(action, false);
                    s.refresh();
                    result
                }
            }
        }
        ("POST", "/api/channel/profile") => {
            Ok(json!({"success":true,"profile":chat.profile(string(&b["target"])).await?}))
        }
        ("POST", "/api/connect") => {
            let mut v = chat.connect_wait(string(&b["target"])).await?;
            v["success"] = json!(true);
            Ok(v)
        }
        ("POST", "/api/disconnect") => {
            chat.disconnect();
            Ok(json!({"success":true,"status":"idle"}))
        }
        ("POST", "/api/test-overlay") => {
            s.0.data.lock().send(json!({"type":"OVERLAY_TEST"}));
            Ok(json!({"success":true}))
        }
        ("POST", "/api/simulate") => {
            Ok(json!({"success":true,"item":chat.simulate_wait(&b).await?}))
        }
        ("POST", "/api/shutdown") => {
            s.0.stop.send_replace(true);
            Ok(json!({"success":true}))
        }
        (
            "GET" | "POST",
            "/api/config" | "/api/profiles" | "/api/sounds" | "/api/sounds/delete",
        ) => {
            let server = s.clone();
            let path = path.to_owned();
            let method = method.to_owned();
            tokio::task::spawn_blocking(move || {
                let mut d = server.0.data.lock();
                let removed = b["id"].clone();
                let result = d.store.request(&method, &path, b)?;
                if method == "POST" {
                    if path == "/api/sounds/delete" {
                        d.send(json!({"type":"SOUND_REMOVED","id":removed}));
                    }
                    if path == "/api/config"
                        || (path == "/api/profiles" && result.get("data").is_none())
                    {
                        d.config_changed();
                        server.refresh();
                    }
                }
                Ok(result)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        _ => s.0.downloads.request(s, method, path, b, refresh).await,
    }
}

fn profile_dirty(cfg: &V) -> bool {
    let profiles = &cfg["profiles"];
    profiles["items"]
        .as_array()
        .and_then(|items| items.iter().find(|i| i["name"] == profiles["active"]))
        .and_then(|p| p["look"].as_object())
        .is_none_or(|o| o.iter().any(|(k, v)| cfg[k] != *v))
}
