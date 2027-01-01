//! Native YouTube chat ingest. All status changes and messages share one event stream.
mod api;
mod message;
mod target;
#[cfg(test)]
mod tests;

use api::Api;
use serde_json::{json, Value};
use std::{
    collections::{HashSet, VecDeque},
    sync::{Arc, Mutex},
    time::Duration,
};
pub use target::normalize;
use target::Target;
use tokio::{
    runtime::Handle,
    sync::{mpsc, oneshot},
    task::AbortHandle,
    time::sleep,
};

const CANCELLED: &str = "Koneksi dibatalkan atau digantikan sesi lain.";
type StartResult = Result<Value, String>;

#[derive(Clone)]
pub struct Chat {
    inner: Arc<Inner>,
    worker: Arc<Mutex<Worker>>,
}
#[derive(Default)]
struct Worker(Option<AbortHandle>);
impl Worker {
    fn stop(&mut self) {
        if let Some(handle) = self.0.take() {
            handle.abort()
        }
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.stop()
    }
}

struct Inner {
    api: Api,
    tx: mpsc::Sender<Value>,
    runtime: Option<Handle>,
    state: Mutex<State>,
}

struct State {
    generation: u64,
    status: Value,
    status_pending: bool,
    status_waiter: bool,
    seen_video: String,
    seen: HashSet<String>,
    order: VecDeque<String>,
}
impl State {
    fn duplicate(&mut self, id: &str) -> bool {
        let id = id.trim();
        if id.is_empty() {
            return false;
        }
        if !self.seen.insert(id.into()) {
            return true;
        }
        self.order.push_back(id.into());
        if self.order.len() > 2000 {
            if let Some(old) = self.order.pop_front() {
                self.seen.remove(&old);
            }
        }
        false
    }

    fn transition(&mut self, name: &str) {
        self.status["status"] = json!(name);
        if matches!(name, "waiting" | "idle") {
            self.status["liveId"] = Value::Null;
            self.status["lastMessageAt"] = Value::Null;
        }
    }
    fn connected(&mut self, video: &str) {
        if self.seen_video != video {
            self.seen_video = video.to_owned();
            self.seen.clear();
            self.order.clear();
            self.status["lastMessageAt"] = Value::Null;
        }
        self.status["liveId"] = json!(video);
        self.transition("connected");
    }

    fn event(&self, err: Option<&str>) -> Value {
        let mut data = self.status.clone();
        if let Some(error) = err {
            data["error"] = json!(error)
        }
        match data["status"].as_str() {
            Some("waiting") => {
                data["message"] = json!("Kanal dikenali. Menunggu siaran dimulai...")
            }
            Some("reconnecting") => {
                data["message"] = json!("Sinyal terputus sebentar, memulihkan koneksi stream...")
            }
            _ => {}
        }
        json!({"_generation": self.generation, "type":"SYSTEM_STATUS","data":data})
    }

    fn message(&mut self, item: &Value, real: bool) -> Value {
        self.status["messageCount"] = json!(self.status["messageCount"].as_u64().unwrap_or(0) + 1);
        if real {
            self.status["lastMessageAt"] = json!(chrono::Utc::now().timestamp_millis())
        }
        json!({"_generation": self.generation, "type":"CHAT_MESSAGE","data":item,"lastMessageAt":self.status["lastMessageAt"]})
    }
}

impl Chat {
    pub fn new(tx: mpsc::Sender<Value>) -> Self {
        Self::with_api(tx, Api::new())
    }
    fn with_api(tx: mpsc::Sender<Value>, api: Api) -> Self {
        Self {
            inner: Arc::new(Inner {
                api,
                tx,
                runtime: Handle::try_current().ok(),
                state: Mutex::new(State {
                    generation: 0,
                    status_pending: false,
                    status_waiter: false,
                    status: json!({"status":"idle","target":null,"liveId":null,"channelId":null,"profile":null,"messageCount":0,"lastMessageAt":null,"muted":false,"hidden":false,"paused":false}),
                    seen_video: String::new(),
                    seen: HashSet::new(),
                    order: VecDeque::new(),
                }),
            }),
            worker: Arc::default(),
        }
    }
    pub fn status(&self) -> Value {
        self.inner.state.lock().unwrap().status.clone()
    }

    pub async fn profile(&self, target: &str) -> Result<Value, String> {
        self.inner
            .api
            .profile(&Target::parse(target)?, target.trim())
            .await
    }
    /// Validate events at the receiver, including events queued before disconnect.
    pub fn accepts(&self, event: &Value) -> bool {
        event["_generation"].as_u64() == Some(self.inner.state.lock().unwrap().generation)
    }

    /// Await queue capacity before counting a simulation. Do not move a pending
    /// simulation to a different session if the target changes in the meantime.
    pub async fn simulate_wait(&self, body: &Value) -> Result<Value, String> {
        let generation = self.inner.state.lock().unwrap().generation;
        let permit = self
            .inner
            .tx
            .reserve()
            .await
            .map_err(|_| CANCELLED.to_string())?;
        let mut s = self.inner.state.lock().unwrap();
        if generation != s.generation {
            return Err(CANCELLED.into());
        }
        let item = message::simulate(body);
        permit.send(s.message(&item, false));
        Ok(item)
    }

    /// Best effort for synchronous callers. HTTP handlers should use simulate_wait.
    pub fn simulate(&self, body: &Value) -> Value {
        let item = message::simulate(body);
        let mut s = self.inner.state.lock().unwrap();
        if let Ok(permit) = self.inner.tx.try_reserve() {
            permit.send(s.message(&item, false));
        }
        item
    }

    fn runtime(&self) -> Option<Handle> {
        Handle::try_current()
            .ok()
            .or_else(|| self.inner.runtime.clone())
    }
    // Synchronous transitions share a single deferred notification. Read the
    // latest state under lock instead of storing a snapshot across an await.
    fn emit_status(&self, state: &mut State) {
        if let Ok(permit) = self.inner.tx.try_reserve() {
            state.status_pending = false;
            permit.send(state.event(None));
            return;
        }
        state.status_pending = true;
        if state.status_waiter {
            return;
        }
        if let Some(runtime) = self.runtime() {
            state.status_waiter = true;
            let inner = self.inner.clone();
            runtime.spawn(async move {
                let permit = inner.tx.reserve().await;
                let mut state = inner.state.lock().unwrap();
                state.status_waiter = false;
                if let Ok(permit) = permit {
                    if state.status_pending {
                        state.status_pending = false;
                        permit.send(state.event(None));
                    }
                }
            });
        }
    }

    /// Start immediately. The HTTP route can use connect_wait for its initial result.
    pub fn connect(&self, target: &str) -> Result<(), String> {
        self.begin(target).map(drop)
    }
    pub async fn connect_wait(&self, target: &str) -> Result<Value, String> {
        self.begin(target)?
            .await
            .map_err(|_| CANCELLED.to_string())?
    }

    fn begin(&self, raw: &str) -> Result<oneshot::Receiver<StartResult>, String> {
        let (ready, result) = oneshot::channel();
        let raw = raw.trim().to_owned();
        let target = Target::parse(&raw)?;
        let runtime = self.runtime().ok_or("Runtime Tokio tidak tersedia.")?;
        let mut worker = self.worker.lock().unwrap();
        let mut state = self.inner.state.lock().unwrap();
        worker.stop();
        state.generation += 1;
        if state.status["target"] != raw {
            state.transition("idle");
            state.status["profile"] = Value::Null;
            state.status["channelId"] = Value::Null;
        }
        state.status["target"] = json!(raw);
        state.transition("connecting");
        self.emit_status(&mut state);
        let session = Session {
            inner: self.inner.clone(),
            generation: state.generation,
        };
        let task = runtime.spawn(async move {
            tokio::select! {
                _ = session.inner.tx.closed() => {},
                _ = async {
                    tokio::join!(
                        session.profile(&target, &raw),
                        session.run(&target, ready)
                    );
                } => {}
            }
        });
        worker.0 = Some(task.abort_handle());
        Ok(result)
    }

    pub fn disconnect(&self) {
        let mut worker = self.worker.lock().unwrap();
        let mut state = self.inner.state.lock().unwrap();
        worker.stop();
        state.generation += 1;
        state.transition("idle");
        state.status["channelId"] = Value::Null;
        self.emit_status(&mut state);
    }
}

struct Session {
    inner: Arc<Inner>,
    generation: u64,
}
impl Session {
    // Reserve before locking so a slow consumer never blocks disconnect. Check
    // generation while committing each event, even if abort is still pending.
    async fn update(&self, change: impl FnOnce(&mut State) -> Option<Value>) -> Option<Value> {
        let permit = self.inner.tx.reserve().await.ok()?;
        let mut s = self.inner.state.lock().unwrap();
        if s.generation != self.generation {
            return None;
        }
        if let Some(event) = change(&mut s) {
            if event["type"] == "SYSTEM_STATUS" {
                s.status_pending = false;
            }
            permit.send(event)
        }
        Some(s.status.clone())
    }
    async fn profile(&self, target: &Target, raw: &str) {
        if let Ok(profile) = self.inner.api.profile(target, raw).await {
            self.update(|s| {
                if s.status["channelId"].is_null() {
                    s.status["channelId"] = profile["channelId"].clone()
                }
                s.status["profile"] = profile;
                Some(s.event(None))
            })
            .await;
        }
    }

    async fn status(
        &self,
        name: &str,
        error: Option<&str>,
        channel: Option<&str>,
    ) -> Option<Value> {
        self.update(|s| {
            if let Some(id) = channel {
                s.status["channelId"] = json!(id)
            }
            s.transition(name);
            Some(s.event(error))
        })
        .await
    }

    async fn run(&self, target: &Target, ready: oneshot::Sender<StartResult>) {
        let mut ready = Some(ready);
        let can_wait = !matches!(target, Target::Video(_));
        let mut retry = 0usize;
        let mut waiting = false;
        loop {
            let mut channel = None;
            let mut retry_error = None;
            let result = match self.inner.api.probe(target).await {
                Ok((video, id)) => {
                    channel = id;
                    if let Some(video) = video {
                        if waiting {
                            self.status("connecting", None, channel.as_deref()).await;
                        }
                        self.inner
                            .api
                            .start(&video)
                            .await
                            .map(|token| Some((video, token)))
                    } else {
                        Ok(None)
                    }
                }
                Err(e) => Err(e),
            };
            match result {
                Ok(Some((video, token))) => {
                    let status = self
                        .update(|s| {
                            if let Some(id) = channel.as_ref() {
                                s.status["channelId"] = json!(id)
                            }
                            s.connected(&video);
                            Some(s.event(None))
                        })
                        .await;
                    let Some(status) = status else { return };
                    if let Some(tx) = ready.take() {
                        let _ = tx.send(Ok(status));
                    }
                    retry = 0;
                    waiting = false;
                    let ended = self.poll(token).await;
                    if ended && can_wait {
                        waiting = true
                    }
                }
                Ok(None) => waiting = true,
                Err(e)
                    if e == api::NOT_FOUND
                        || (ready.is_some()
                            && (!can_wait
                                || (matches!(target, Target::Legacy(_))
                                    && channel.is_none()
                                    && e != api::DISABLED))) =>
                {
                    self.status("error", Some(&e), channel.as_deref()).await;
                    if let Some(tx) = ready.take() {
                        let _ = tx.send(Err(e));
                    }
                    return;
                }
                Err(e) if can_wait && (ready.is_some() || waiting || e == api::DISABLED) => {
                    waiting = true
                }
                Err(e) => {
                    retry_error = Some(e);
                }
            }
            if waiting {
                let Some(status) = self.status("waiting", None, channel.as_deref()).await else {
                    return;
                };
                if let Some(tx) = ready.take() {
                    let _ = tx.send(Ok(status));
                }
                sleep(Duration::from_secs(60)).await;
            } else {
                self.status("reconnecting", retry_error.as_deref(), channel.as_deref())
                    .await;
                sleep(Duration::from_millis(
                    [2000, 3000, 4500, 6750, 10125][retry],
                ))
                .await;
                retry = (retry + 1).min(4);
                self.status("connecting", None, None).await;
            }
        }
    }

    /// True means a normal end. Four consecutive transport failures reopen /next.
    async fn poll(&self, mut token: String) -> bool {
        let mut failures = 0;
        loop {
            sleep(Duration::from_secs(1)).await;
            match self.inner.api.poll(&token).await {
                Err(e) => {
                    failures += 1;
                    if failures == 1 {
                        self.status("reconnecting", Some(&e), None).await;
                    }
                    if failures >= 4 {
                        return false;
                    }
                }
                Ok((items, next)) => {
                    if failures > 0 {
                        self.status("connected", None, None).await;
                        failures = 0;
                    }
                    for item in items {
                        self.update(|s| {
                            if s.duplicate(item["id"].as_str().unwrap_or("")) {
                                return None;
                            }
                            Some(s.message(&item, true))
                        })
                        .await;
                    }
                    let Some(next) = next else { return true };
                    token = next;
                }
            }
        }
    }
}
