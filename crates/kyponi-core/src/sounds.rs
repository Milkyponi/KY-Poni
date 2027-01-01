use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, io::Cursor};
use symphonia::core::{
    codecs::{CODEC_TYPE_FLAC, CODEC_TYPE_MP3, CODEC_TYPE_OPUS, CODEC_TYPE_VORBIS},
    errors::Error,
    io::MediaSourceStream,
    probe::Hint,
};

const MAX: usize = 5 * 1024 * 1024;
const TOTAL: usize = 6 * MAX;
const OVERSIZE: &str = "Maksimal 5 MB per suara.";
const TOO_MANY: &str = "Total suara melebihi 30 MB.";
const WRONG: &str = "Isi berkas tidak cocok dengan format audio.";
const DURATION: &str = "Durasi suara maksimal 10 detik.";
const INVALID_NAME: &str = "Nama berkas harus berupa WAV, MP3 atau OGG tanpa path.";
const MISSING: &str = "Suara tidak ditemukan.";

pub fn valid_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn mime(name: &str) -> Result<&'static str> {
    let (stem, ext) = name.rsplit_once('.').ok_or(INVALID_NAME)?;
    if stem.is_empty()
        || name.encode_utf16().count() > 255
        || name.contains(['/', '\\', '<', '>', ':'])
        || name.chars().any(|c| c.is_ascii_control())
    {
        return Err(INVALID_NAME.into());
    }
    match ext.to_ascii_lowercase().as_str() {
        "wav" => Ok("audio/wav"),
        "mp3" => Ok("audio/mpeg"),
        "ogg" => Ok("audio/ogg"),
        _ => Err(INVALID_NAME.into()),
    }
}

fn inspect(kind: &str, bytes: &[u8]) -> Result<()> {
    match kind {
        "audio/wav" => {
            if bytes.len() < 44
                || u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize > bytes.len() - 8
            {
                return Err("Berkas WAV tidak lengkap.".into());
            }
            if !bytes.starts_with(b"RIFF") || &bytes[8..12] != b"WAVE" {
                return Err(WRONG.into());
            }
        }
        "audio/ogg" if !bytes.starts_with(b"OggS") => return Err(WRONG.into()),
        "audio/mpeg" if !(bytes.starts_with(b"ID3") || bytes.starts_with(&[0xff])) => {
            return Err(WRONG.into())
        }
        _ => {}
    }
    let source = MediaSourceStream::new(Box::new(Cursor::new(bytes.to_vec())), Default::default());
    let mut format = symphonia::default::get_probe()
        .format(
            &Hint::new(),
            source,
            &symphonia::core::formats::FormatOptions {
                enable_gapless: true,
                ..Default::default()
            },
            &Default::default(),
        )
        .map_err(|_| WRONG)?
        .format;
    let track = format.default_track().ok_or(WRONG)?;
    let p = &track.codec_params;
    if format.tracks().len() != 1
        || (kind == "audio/mpeg" && p.codec != CODEC_TYPE_MP3)
        || (kind == "audio/ogg"
            && !matches!(
                p.codec,
                CODEC_TYPE_VORBIS | CODEC_TYPE_OPUS | CODEC_TYPE_FLAC
            ))
    {
        return Err(WRONG.into());
    }
    let rate = u64::from(p.sample_rate.filter(|&r| r > 0).ok_or(WRONG)?);
    // Ogg Opus granule positions include the encoder's pre-skip even in gapless mode.
    let pre_skip = if p.codec == CODEC_TYPE_OPUS {
        u64::from(p.delay.unwrap_or_default())
    } else {
        0
    };
    let declared = p.n_frames.map(|n| n.saturating_sub(pre_skip));
    if declared.is_some_and(|n| n > 10 * rate) {
        return Err(DURATION.into());
    }
    let mut samples = 0u64;
    loop {
        match format.next_packet() {
            Ok(pkt) => {
                samples = samples.saturating_add(pkt.dur());
                if samples.saturating_sub(pre_skip) > rate * 10 {
                    return Err(DURATION.into());
                }
            }
            Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(_) => return Err(WRONG.into()),
        }
    }
    if samples == 0 || declared.unwrap_or(samples) == 0 {
        return Err(DURATION.into());
    }
    Ok(())
}

pub(super) struct Sound {
    pub id: String,
    name: String,
    bytes: Vec<u8>,
}
fn validate(v: &Value) -> Result<Sound> {
    let name = string(&v["name"]);
    let kind = mime(name)?;
    let encoded = string(&v["base64"]);
    if encoded.is_empty() || encoded.len() > MAX.div_ceil(3) * 4 {
        return Err(OVERSIZE.into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "Data suara tidak valid.")?;
    if bytes.len() > MAX {
        return Err(OVERSIZE.into());
    }
    inspect(kind, &bytes)?;
    Ok(Sound {
        id: format!("{:x}", Sha256::digest(&bytes)),
        name: name.to_owned(),
        bytes,
    })
}
fn references(data: &Value) -> Vec<&str> {
    let mut refs = Vec::new();
    let mut seen = HashSet::new();
    let mut looks = vec![];
    if data["kind"] == "profile" {
        looks.push(&data["profile"]["look"]);
    } else {
        looks.push(&data["config"]);
        looks.extend(
            data["profiles"]["items"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|i| &i["look"]),
        );
    }
    for cfg in looks {
        for role in config::ROLES {
            let id = string(&cfg["audio"]["events"][role]["sound"]);
            if valid_id(id) && seen.insert(id) {
                refs.push(id);
            }
        }
    }
    refs
}
pub(super) fn prepare(data: &Value) -> Result<Vec<Sound>> {
    let Some(items) = data.get("sounds") else {
        return Ok(vec![]);
    };
    let items = items.as_array().ok_or("Daftar suara tidak valid.")?;
    let mut refs: HashSet<_> = references(data).into_iter().collect();
    let mut total = 0;
    let mut pending = vec![];
    for item in items {
        let sound = validate(item)?;
        if item["id"] != sound.id
            || item.as_object().unwrap().len() != 3
            || !refs.remove(sound.id.as_str())
        {
            return Err("Identitas suara tidak valid.".into());
        }
        total += sound.bytes.len();
        if total > TOTAL {
            return Err(TOO_MANY.into());
        }
        pending.push(sound);
    }
    if !refs.is_empty() {
        return Err("Daftar suara tidak cocok dengan profil.".into());
    }
    Ok(pending)
}

impl Store {
    fn sound_dir(&self) -> Result<PathBuf> {
        let dir = self.dir.join("sounds");
        if dir.is_symlink() {
            return Err("Direktori suara tidak valid.".into());
        }
        Ok(dir)
    }
    fn file(&self, id: &str) -> Result<PathBuf> {
        if !valid_id(id) {
            return Err("ID suara tidak valid.".into());
        }
        Ok(self.sound_dir()?.join(id))
    }
    fn sound_name(&self, id: &str) -> Result<Option<String>> {
        let file = self.file(id)?;
        let meta = file.with_extension("name");
        if !file.is_file() || !meta.is_file() {
            return Ok(None);
        }
        let name = String::from_utf8(bounded(&meta, 1024)?).map_err(error)?;
        mime(&name)?;
        Ok(Some(name))
    }
    pub fn sound(&self, id: &str) -> Result<(&'static str, Vec<u8>)> {
        let name = self.sound_name(id)?.ok_or(MISSING)?;
        let bytes = bounded(&self.file(id)?, MAX)?;
        if format!("{:x}", Sha256::digest(&bytes)) != id {
            return Err("Identitas suara tidak valid.".into());
        }
        Ok((mime(&name)?, bytes))
    }
    pub(super) fn list_sounds(&self) -> Result<Value> {
        let dir = self.sound_dir()?;
        let mut items = Vec::new();
        if dir.exists() {
            for entry in fs::read_dir(dir).map_err(error)? {
                let id = entry
                    .map_err(error)?
                    .file_name()
                    .to_string_lossy()
                    .into_owned();
                if valid_id(&id) {
                    if let Some(name) = self.sound_name(&id)? {
                        items.push(json!({"id":id,"name":name}));
                    }
                }
            }
        }
        items.sort_by(|a, b| string(&a["id"]).cmp(string(&b["id"])));
        Ok(json!({"sounds":items}))
    }
    pub(super) fn remove_sound(&self, id: &str) -> Result<()> {
        let file = self.file(id)?;
        for path in [file.with_extension("name"), file] {
            if let Err(e) = fs::remove_file(path) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return Err(error(e));
                }
            }
        }
        Ok(())
    }
    pub(super) fn upload_sound(&self, v: &Value) -> Result<Value> {
        let sound = validate(v)?;
        self.save_sound(&sound)?;
        Ok(json!({"id":sound.id,"name":self.sound_name(&sound.id)?.ok_or(MISSING)?}))
    }
    pub(super) fn save_sound(&self, s: &Sound) -> Result<bool> {
        if self.sound_name(&s.id)?.is_some() {
            self.sound(&s.id)?;
            return Ok(false);
        }
        fs::create_dir_all(self.sound_dir()?).map_err(error)?;
        let file = self.file(&s.id)?;
        atomic(&file, &s.bytes, true)?;
        if let Err(e) = atomic(&file.with_extension("name"), s.name.as_bytes(), true) {
            let _ = fs::remove_file(file);
            return Err(e);
        }
        Ok(true)
    }
    pub(super) fn export_sounds(&self, data: &mut Value) -> Result<()> {
        let mut total = 0;
        let mut items = Vec::new();
        for id in references(data) {
            let name = self
                .sound_name(id)?
                .ok_or("Suara tidak ditemukan. Pilih suara lain atau ekspor tanpa suara.")?;
            let (_, bytes) = self.sound(id)?;
            total += bytes.len();
            if total > TOTAL {
                return Err(TOO_MANY.into());
            }
            items.push(json!({"id":id,"name":name,"base64":STANDARD.encode(bytes)}));
        }
        data["sounds"] = Value::Array(items);
        Ok(())
    }
}
