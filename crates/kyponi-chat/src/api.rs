use crate::target::Target;
use reqwest::Client;
use serde_json::{json, Value};
use std::time::Duration;

const BASE: &str = "https://www.youtube.com/youtubei/v1";
// Public YouTube web player identifier used by the v1 compatibility shim.
const WEB_KEY: &str = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
pub const NOT_FOUND: &str = "Kanal atau video tidak ditemukan di YouTube.";
pub const DISABLED: &str =
    "Live chat tidak tersedia untuk siaran ini (fitur chat mungkin dinonaktifkan).";

#[cfg(test)]
pub type Request = (
    &'static str,
    Value,
    tokio::sync::oneshot::Sender<Result<Value, String>>,
);
pub struct Api {
    client: Result<Client, String>,
    #[cfg(test)]
    pub mock: Option<tokio::sync::mpsc::UnboundedSender<Request>>,
}
impl Api {
    pub fn new() -> Self {
        Self {
            client: Client::builder()
                .timeout(Duration::from_secs(10))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| "Klien YouTube gagal disiapkan.".into()),
            #[cfg(test)]
            mock: None,
        }
    }

    async fn post(&self, path: &'static str, mut body: Value) -> Result<Value, String> {
        body["context"] = json!({"client":{"clientName":"WEB","clientVersion":"2.20240101.00.00","hl":"en","gl":"US"}});
        #[cfg(test)]
        if let Some(mock) = &self.mock {
            let (tx, rx) = tokio::sync::oneshot::channel();
            mock.send((path, body, tx)).unwrap();
            return rx.await.unwrap();
        }
        let mut req = self
            .client
            .as_ref()
            .map_err(Clone::clone)?
            .post(format!("{BASE}/{path}"));
        if matches!(path, "next" | "live_chat/get_live_chat") {
            req = req.query(&[("key", WEB_KEY)])
        }
        if path == "next" {
            req = req.timeout(Duration::from_secs(15))
        }
        let res = req.json(&body).send().await.map_err(|err| {
            if err.is_timeout() {
                "Waktu koneksi YouTube habis."
            } else {
                "Tidak dapat menghubungi YouTube."
            }
        })?;
        match res.status().as_u16() {
            200 => res
                .json()
                .await
                .map_err(|_| "Respons YouTube tidak valid.".into()),
            404 => Err(NOT_FOUND.into()),
            status => Err(format!("YouTube membalas HTTP {status}.")),
        }
    }

    async fn resolve(&self, target: &Target) -> Result<Target, String> {
        let res = self
            .post("navigation/resolve_url", json!({"url":target.probe()}))
            .await?;
        let endpoint = &res["endpoint"];
        if let Some(id) = endpoint["watchEndpoint"]["videoId"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            return Ok(Target::Video(id.into()));
        }
        if let Some(id) = endpoint["browseEndpoint"]["browseId"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            return Ok(Target::Channel(id.into()));
        }
        Err("YouTube tidak memberi informasi kanal maupun live.".into())
    }

    // A legacy URL identifies a channel, even while that channel is live.
    pub async fn probe(&self, target: &Target) -> Result<(Option<String>, Option<String>), String> {
        let resolved = match target {
            Target::Legacy(_) => self.resolve(target).await?,
            other => other.clone(),
        };
        if let Target::Video(id) = resolved {
            return Ok((Some(id), None));
        }
        let channel = match &resolved {
            Target::Channel(id) => Some(id.clone()),
            _ => None,
        };
        match self.resolve(&resolved).await {
            Ok(Target::Video(id)) => Ok((Some(id), channel)),
            Ok(Target::Channel(id)) => Ok((None, Some(id))),
            // Legacy identity was confirmed before this separate live probe.
            Err(_) if matches!(target, Target::Legacy(_)) => Ok((None, channel)),
            Err(error) => Err(error),
            _ => unreachable!(),
        }
    }

    pub async fn profile(&self, target: &Target, raw: &str) -> Result<Value, String> {
        let id = match target {
            Target::Channel(id) => id.clone(),
            Target::Video(id) => return Ok(video_profile("Video", id, raw)),
            _ => match self.resolve(target).await? {
                Target::Video(id) => return Ok(video_profile("Live", &id, raw)),
                Target::Channel(id) => id,
                _ => unreachable!(),
            },
        };
        let data = self.post("browse", json!({"browseId":id})).await?;
        let meta = &data["metadata"]["channelMetadataRenderer"];
        let header = data["header"]
            .get("c4TabbedHeaderRenderer")
            .unwrap_or(&data["header"]["pageHeaderRenderer"]);
        let fallback = match target {
            Target::Handle(h) => h.as_str(),
            _ => raw,
        };
        let title = [
            &meta["title"],
            &header["title"]["simpleText"],
            &header["title"]["runs"][0]["text"],
        ]
        .into_iter()
        .filter_map(Value::as_str)
        .find(|s| !s.is_empty())
        .unwrap_or(fallback);
        let avatar = [meta, header]
            .into_iter()
            .find_map(|v| v["avatar"]["thumbnails"][0]["url"].as_str())
            .unwrap_or("")
            .trim();
        let avatar = if avatar.starts_with("//") {
            format!("https:{avatar}")
        } else {
            avatar.into()
        };
        let handle = meta["vanityChannelUrl"]
            .as_str()
            .and_then(|s| s.trim_end_matches('/').rsplit('/').next())
            .filter(|s| !s.is_empty())
            .map(|s| format!("@{}", s.trim_start_matches('@')))
            .unwrap_or_else(|| fallback.to_owned());
        Ok(
            json!({"title":title.trim(),"avatar":avatar,"channelId":meta["externalId"].as_str().unwrap_or(&id),"handle":handle,"raw":raw}),
        )
    }

    pub async fn start(&self, video: &str) -> Result<String, String> {
        let data = self.post("next", json!({"videoId":video})).await?;
        let chat = data
            .pointer("/contents/twoColumnWatchNextResults/conversationBar/liveChatRenderer")
            .or_else(|| find_key(&data, "liveChatRenderer"))
            .ok_or(DISABLED)?;
        if chat["isReplay"] == true {
            return Err(DISABLED.into());
        }
        find_key(&chat["continuations"], "continuation")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .ok_or_else(|| DISABLED.into())
    }

    pub async fn poll(&self, token: &str) -> Result<(Vec<Value>, Option<String>), String> {
        let data = self
            .post("live_chat/get_live_chat", json!({"continuation":token}))
            .await?;
        crate::message::parse(&data)
    }
}

fn video_profile(kind: &str, id: &str, raw: &str) -> Value {
    json!({"title":format!("{kind} Stream ({id})"),"avatar":"","channelId":null,"handle":id,"raw":raw})
}

fn find_key<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Object(obj) => obj
            .get(key)
            .or_else(|| obj.values().find_map(|v| find_key(v, key))),
        Value::Array(arr) => arr.iter().find_map(|v| find_key(v, key)),
        _ => None,
    }
}
