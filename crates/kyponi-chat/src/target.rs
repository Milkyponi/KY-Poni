use reqwest::Url;

#[derive(Clone, Debug)]
pub enum Target {
    Video(String),
    Channel(String),
    Handle(String),
    Legacy(String),
}

fn id(s: &str) -> bool {
    s.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
fn video(s: &str) -> Option<Target> {
    (s.len() == 11 && id(s)).then(|| Target::Video(s.into()))
}
fn channel(s: &str) -> Option<Target> {
    (s.len() == 24 && s.starts_with("UC") && id(s)).then(|| Target::Channel(s.into()))
}
fn handle(s: &str) -> Option<Target> {
    ((3..=30).contains(&s.len()) && s.split('.').all(id)).then(|| Target::Handle(format!("@{s}")))
}

impl Target {
    pub fn parse(text: &str) -> Result<Self, String> {
        Self::classify(text.trim()).ok_or_else(||"Format target tidak dikenali. Gunakan @handle, Channel ID (UC...), URL kanal, atau URL live/video YouTube.".into())
    }
    fn classify(text: &str) -> Option<Self> {
        if text.is_empty() || text.len() > 512 {
            return None;
        }
        if text.contains('/') {
            let url = if text.contains("://") {
                Url::parse(text)
            } else {
                Url::parse(&format!("https://{text}"))
            }
            .ok()?;
            if !matches!(url.scheme(), "http" | "https")
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return None;
            }
            let mut segments = url.path_segments()?.filter(|s| !s.is_empty());
            let first = segments.next()?;
            match url.host_str()? {
                "youtu.be" | "www.youtu.be" => return video(first),
                "youtube.com"
                | "www.youtube.com"
                | "m.youtube.com"
                | "music.youtube.com"
                | "youtube-nocookie.com"
                | "www.youtube-nocookie.com" => {}
                _ => return None,
            }
            return match first {
                "watch" => video(&url.query_pairs().find(|(k, _)| k == "v")?.1),
                "shorts" | "live" | "v" | "embed" => video(segments.next()?),
                "channel" => channel(segments.next()?),
                "user" | "c" | "custom" if segments.next()?.len() <= 100 => {
                    Some(Self::Legacy(url.to_string()))
                }
                s if s.starts_with('@') => handle(s.trim_start_matches('@')),
                _ => None,
            };
        }
        let bare = text.split_whitespace().collect::<String>();
        if let Some(name) = bare.strip_prefix('@') {
            return handle(name);
        }
        if bare.len() >= 20 && bare.to_ascii_uppercase().starts_with("UC") {
            return channel(&bare);
        }
        video(&bare).or_else(|| handle(&bare))
    }

    pub fn probe(&self) -> String {
        match self {
            Self::Channel(id) => format!("https://www.youtube.com/channel/{id}/live"),
            Self::Handle(h) => format!("https://www.youtube.com/{h}/live"),
            Self::Legacy(url) => url.clone(),
            Self::Video(id) => format!("https://www.youtube.com/watch?v={id}"),
        }
    }
}

pub fn normalize(target: &str) -> Result<String, String> {
    match Target::parse(target)? {
        Target::Channel(id) | Target::Video(id) | Target::Handle(id) | Target::Legacy(id) => Ok(id),
    }
}
