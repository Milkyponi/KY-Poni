use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::{
    net::TcpStream,
    time::{timeout, Duration, Instant},
};
use tokio_tungstenite::{
    client_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
    WebSocketStream,
};
pub const AUTH: &str = "Autentikasi OBS gagal. Periksa kata sandi.";
const CLOSED: &str = "Koneksi OBS terputus.";
const TIMEOUT: &str = "OBS tidak merespons.";
const INVALID: &str = "Respons OBS tidak valid.";
pub fn transport_error(error: &str) -> bool {
    matches!(error, AUTH | TIMEOUT | CLOSED | INVALID)
}
pub fn empty() -> Value {
    json!({"connected":false,"connecting":false,"error":"","scene":null,"scenes":[],"streaming":null,"recording":null,"source":null,"visible":null,"muted":null,"urlOk":null,"sizeOk":null})
}
pub fn transform(w: f64, h: f64, position: &str) -> Value {
    let scale = 1f64.min(w / 1000.).min(h / 1000.);
    let x = w - scale * 1000.;
    let y = h - scale * 1000.;
    json!({"alignment":5,"scaleX":scale,"scaleY":scale,
 "positionX":if position=="center"{x/2.}else if position.ends_with("right"){x}else{0.},
 "positionY":if position=="center"{y/2.}else if position.starts_with("bottom"){y}else{0.}})
}
pub struct Session {
    ws: WebSocketStream<TcpStream>,
    id: u64,
    pub refresh_at: Option<Instant>,
    pub exit: bool,
}
impl Session {
    pub async fn open(settings: &Value, password: &str) -> Result<Self, String> {
        let host = settings["host"]
            .as_str()
            .filter(|h| crate::settings::valid_host(h))
            .ok_or("Alamat OBS tidak valid.")?;
        let port = settings["port"]
            .as_u64()
            .and_then(|p| u16::try_from(p).ok())
            .filter(|&p| p != 0)
            .ok_or("Port OBS tidak valid.")?;
        let addr = format!(
            "{}:{port}",
            match host {
                "::1" => "[::1]",
                "localhost" => "127.0.0.1",
                h => h,
            }
        );
        timeout(Duration::from_secs(7), async {
            let tcp = TcpStream::connect(&addr)
                .await
                .map_err(|_| "Tidak dapat terhubung ke OBS. Periksa WebSocket dan port.")?;
            let config = WebSocketConfig::default()
                .max_message_size(Some(8 << 20))
                .max_frame_size(Some(8 << 20));
            let (ws, _) = client_async_with_config(format!("ws://{addr}/"), tcp, Some(config))
                .await
                .map_err(|_| CLOSED)?;
            let mut s = Self {
                ws,
                id: 0,
                refresh_at: None,
                exit: false,
            };
            let hello = s.read().await?;
            if hello["op"] != 0 {
                return Err(INVALID.to_string());
            }
            let mut data = json!({"rpcVersion":1,"eventSubscriptions":205});
            let auth = &hello["d"]["authentication"];
            if !auth.is_null() {
                let hash = |v: String| STANDARD.encode(Sha256::digest(v.as_bytes()));
                let secret = hash(password.to_string() + auth["salt"].as_str().ok_or(INVALID)?);
                data["authentication"] =
                    json!(hash(secret + auth["challenge"].as_str().ok_or(INVALID)?));
            }
            s.send(json!({"op":1,"d":data})).await?;
            if s.read().await?["op"] != 2 {
                return Err(INVALID.into());
            }
            Ok(s)
        })
        .await
        .map_err(|_| TIMEOUT)?
    }
    async fn send(&mut self, data: Value) -> Result<(), String> {
        self.ws
            .send(Message::text(data.to_string()))
            .await
            .map_err(|_| CLOSED.into())
    }
    pub async fn read(&mut self) -> Result<Value, String> {
        loop {
            let raw = match self.ws.next().await {
                Some(Ok(Message::Text(data))) => data,
                Some(Ok(Message::Close(Some(frame)))) if u16::from(frame.code) == 4009 => {
                    return Err(AUTH.into())
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                _ => return Err(CLOSED.into()),
            };
            let v: Value = serde_json::from_str(&raw).map_err(|_| INVALID)?;
            if v["op"] == 5 {
                let event = v["d"]["eventType"].as_str().unwrap_or("");
                if event == "ExitStarted" {
                    self.exit = true;
                } else if [
                    "CurrentProgramSceneChanged",
                    "Scene",
                    "Input",
                    "StreamStateChanged",
                    "RecordStateChanged",
                ]
                .iter()
                .any(|p| event.starts_with(p))
                {
                    self.refresh_at
                        .get_or_insert_with(|| Instant::now() + Duration::from_millis(100));
                }
            }
            return Ok(v);
        }
    }
    async fn request(&mut self, kind: &str, data: Value) -> Result<Value, String> {
        self.id += 1;
        let id = self.id.to_string();
        timeout(Duration::from_secs(6), async {
            self.send(json!({"op":6,"d":{"requestId":id,"requestType":kind,"requestData":data}}))
                .await?;
            loop {
                let response = self.read().await?;
                let d = &response["d"];
                if response["op"] == 7 && d["requestId"] == id {
                    if d["requestStatus"]["result"] != true {
                        return Err(format!("Permintaan OBS gagal ({kind})."));
                    }
                    return Ok(d["responseData"].clone());
                }
            }
        })
        .await
        .map_err(|_| TIMEOUT)?
    }
    async fn find(
        &mut self,
        scene: &str,
        name: &str,
        url: &str,
        global: bool,
    ) -> Result<Option<Value>, String> {
        let list = self
            .request("GetSceneItemList", json!({"sceneName":scene}))
            .await?;
        let items = list["sceneItems"].as_array().ok_or(INVALID)?;
        let list = self.request("GetInputList", json!({})).await?;
        let inputs = list["inputs"].as_array().ok_or(INVALID)?;
        let mut browsers = Vec::new();
        for input in inputs.iter().filter(|i| i["inputKind"] == "browser_source") {
            let input_name = input["inputName"].as_str().ok_or(INVALID)?;
            let matches: Vec<_> = items
                .iter()
                .filter(|item| item["sourceName"] == input_name)
                .collect();
            if global || !matches.is_empty() {
                browsers.push((input_name, matches));
            }
        }
        browsers.sort_by_key(|(_, items)| std::cmp::Reverse(items.len()));
        let mut named = None;
        for (input, matches) in browsers {
            let data = self
                .request("GetInputSettings", json!({"inputName":input}))
                .await?;
            let s = &data["inputSettings"];
            let correct = s["is_local_file"] != true
                && (s["url"] == url || s["url"] == url.replace("://localhost:", "://127.0.0.1:"));
            let found = json!({"source":input,"visible":matches.iter().any(|i|i["sceneItemEnabled"]==true),"present":!matches.is_empty(),"urlOk":correct,"sizeOk":s["width"]==1000&&s["height"]==1000});
            if correct {
                return Ok(Some(found));
            }
            if name == input {
                named = Some(found)
            }
        }
        if global && named.is_none() && inputs.iter().any(|i| i["inputName"] == name) {
            return Err("Nama sudah digunakan sumber lain. Pilih nama baru.".into());
        }
        Ok(named)
    }
    pub async fn refresh(&mut self, name: &str, url: &str) -> Result<Value, String> {
        self.refresh_at = None;
        let list = self.request("GetSceneList", json!({})).await?;
        let mut state = empty();
        state["connected"] = json!(true);
        state["scene"] = list["currentProgramSceneName"].clone();
        state["scenes"] = Value::Array(
            list["scenes"]
                .as_array()
                .ok_or(INVALID)?
                .iter()
                .map(|s| s["sceneName"].clone())
                .collect(),
        );
        for (key, request) in [
            ("streaming", "GetStreamStatus"),
            ("recording", "GetRecordStatus"),
        ] {
            state[key] = self.request(request, json!({})).await?["outputActive"].clone();
        }
        if let Some(scene) = list["currentProgramSceneName"].as_str() {
            if let Some(found) = self.find(scene, name, url, false).await? {
                for k in ["source", "visible", "urlOk", "sizeOk"] {
                    state[k] = found[k].clone();
                }
                match self
                    .request("GetInputMute", json!({"inputName":found["source"]}))
                    .await
                {
                    Ok(data) => state["muted"] = data["inputMuted"].clone(),
                    Err(e) if e.starts_with("Permintaan OBS") => {}
                    Err(e) => return Err(e),
                }
            }
        }
        Ok(state)
    }
    pub async fn setup(
        &mut self,
        scene: &str,
        name: &str,
        url: &str,
        data: &Value,
    ) -> Result<String, String> {
        let found = self.find(scene, name, url, true).await?;
        let source = found
            .as_ref()
            .and_then(|v| v["source"].as_str())
            .unwrap_or(name);
        let settings = json!({"url":url,"width":1000,"height":1000,"is_local_file":false});
        if found
            .as_ref()
            .is_some_and(|v| v["urlOk"] != true || v["sizeOk"] != true)
        {
            if data["repair"] != true {
                return Err(
                    "Konfirmasi perbaikan URL dan ukuran sumber OBS terlebih dahulu.".into(),
                );
            }
            self.request(
                "SetInputSettings",
                json!({"inputName":source,"inputSettings":settings,"overlay":true}),
            )
            .await?;
        }
        if !found.as_ref().is_some_and(|v| v["present"] == true) {
            let video = self.request("GetVideoSettings", json!({})).await?;
            let tr = transform(
                video["baseWidth"].as_f64().ok_or(INVALID)?,
                video["baseHeight"].as_f64().ok_or(INVALID)?,
                data["position"].as_str().unwrap_or("top-left"),
            );
            let item = if found.is_some() {
                self.request(
                    "CreateSceneItem",
                    json!({"sceneName":scene,"sourceName":source,"sceneItemEnabled":true}),
                )
                .await?
            } else {
                self.request("CreateInput",json!({"sceneName":scene,"inputName":source,"inputKind":"browser_source","inputSettings":settings,"sceneItemEnabled":true})).await?
            };
            self.request("SetSceneItemTransform",json!({"sceneName":scene,"sceneItemId":item["sceneItemId"],"sceneItemTransform":tr})).await?;
        }
        Ok(source.into())
    }
}
