use super::*;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    process::Command,
    time::{Duration, Instant},
};
use tempfile::{tempdir_in, NamedTempFile};
const CATALOG: &str =
    "https://raw.githubusercontent.com/Milkyponi/ky-poni-themes/main/catalog.json";
const RELEASE: &str = "https://api.github.com/repos/Milkyponi/KY-Poni/releases/latest";
const BUILTIN: [&str; 3] = ["persona5", "persona3reload", "classic"];
const MIB: usize = 1024 * 1024;
#[derive(Default)]
pub(super) struct Manager {
    cache: Mutex<Option<(Instant, V)>>,
    pending: Mutex<Option<(PathBuf, String)>>,
    writing: tokio::sync::Mutex<()>,
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn valid(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
fn alias(id: &str) -> &str {
    match id {
        "cyberpunk-2077" => "cyberpunk2077",
        "undertale-box" => "undertale",
        _ => id,
    }
}
fn user_theme(dir: &Path, id: &str) -> Option<PathBuf> {
    if !valid(id) || BUILTIN.contains(&id) {
        return None;
    }
    let root = dir.join("themes");
    for name in [id, "cyberpunk-2077", "undertale-box"] {
        if alias(name) != id {
            continue;
        }
        let p = root.join(name);
        if !p.is_symlink() && p.join("style.css").is_file() {
            return Some(p);
        }
    }
    None
}
pub(super) fn has_theme(dir: &Path, id: &str) -> bool {
    BUILTIN.contains(&alias(id)) || user_theme(dir, alias(id)).is_some()
}
pub(super) fn theme_asset(dir: &Path, id: &str, sub: &str) -> Option<Vec<u8>> {
    let root = user_theme(dir, alias(id))?.canonicalize().ok()?;
    let p = root.join(sub).canonicalize().ok()?;
    if !p.starts_with(root) || !p.is_file() || p.metadata().ok()?.len() > 64 * MIB as u64 {
        return None;
    }
    fs::read(p).ok()
}
fn installed(dir: &Path) -> Vec<V> {
    let mut result = vec![];
    for id in BUILTIN {
        if let Some(file) = PUBLIC.get_file(format!("themes/{id}/theme.json")) {
            if let Ok(mut v @ V::Object(_)) = serde_json::from_slice::<V>(file.contents()) {
                v["id"] = json!(id);
                v["isBuiltIn"] = json!(true);
                v["installed"] = json!(true);
                result.push(v)
            }
        }
    }
    if let Ok(list) = fs::read_dir(dir.join("themes")) {
        for entry in list.flatten() {
            let name = entry.file_name();
            let id = alias(name.to_str().unwrap_or(""));
            if result.iter().any(|v| v["id"] == id) || user_theme(dir, id).is_none() {
                continue;
            }
            let mut v = theme_asset(dir, id, "theme.json")
                .and_then(|b| serde_json::from_slice::<V>(&b).ok())
                .filter(V::is_object)
                .unwrap_or_else(|| json!({"name":id,"version":"1.0.0"}));
            v["id"] = json!(id);
            v["isBuiltIn"] = json!(false);
            v["installed"] = json!(true);
            result.push(v)
        }
    }
    result
}
pub(super) fn trusted(raw: &str, redirect: bool) -> bool {
    let Ok(url) = url::Url::parse(raw) else {
        return false;
    };
    if url.scheme() != "https"
        || url.port().is_some()
        || url.password().is_some()
        || !url.username().is_empty()
        || url.path().contains('%')
    {
        return false;
    }
    let path = url.path().to_ascii_lowercase();
    match url.host_str() {
        Some("raw.githubusercontent.com") => path.starts_with("/milkyponi/ky-poni-themes/main/"),
        Some("github.com") => {
            path.starts_with("/milkyponi/ky-poni-themes/releases/download/")
                || path.starts_with("/milkyponi/ky-poni/releases/download/")
        }
        Some("api.github.com") => raw == RELEASE,
        Some("objects.githubusercontent.com" | "release-assets.githubusercontent.com") => {
            redirect && path.starts_with("/github-production-release-asset")
        }
        _ => false,
    }
}
async fn download(url: &str, limit: usize, progress: Option<&Server>) -> Result<Vec<u8>> {
    if !trusted(url, false) {
        return Err("Alamat unduhan tidak diizinkan.".into());
    }
    let policy = reqwest::redirect::Policy::custom(|a| {
        if a.previous().len() < 5 && trusted(a.url().as_str(), true) {
            a.follow()
        } else {
            a.stop()
        }
    });
    let mut r = reqwest::Client::builder()
        .redirect(policy)
        .user_agent("KY-Poni/2.0")
        .timeout(Duration::from_secs(if limit <= 2 * MIB { 7 } else { 600 }))
        .build()
        .map_err(err)?
        .get(url)
        .send()
        .await
        .map_err(|_| "Gagal menghubungi GitHub.")?;
    if !r.status().is_success() {
        return Err(format!("GitHub HTTP {}", r.status()));
    }
    let total = r.content_length().unwrap_or(0) as usize;
    if total > limit {
        return Err("Berkas terlalu besar.".into());
    }
    let mut data = Vec::new();
    let mut last = 0;
    while let Some(bytes) = r.chunk().await.map_err(|_| "Unduhan terputus.")? {
        if data.len() + bytes.len() > limit {
            return Err("Berkas terlalu besar.".into());
        }
        data.extend_from_slice(&bytes);
        if let Some(s) = progress {
            let pct = 100 * data.len() / total.max(1);
            if pct > last && total > 0 {
                s.0.data.lock().send(json!({"type":"UPDATE_DOWNLOAD_PROGRESS","pct":pct,"cur":data.len(),"total":total}));
                last = pct;
            }
        }
    }
    Ok(data)
}
fn unpack(root: &Path, id: &str, buf: &[u8]) -> Result<()> {
    let temp = tempdir_in(root).map_err(err)?;
    let stage = temp.path().join("new");
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(buf)).map_err(err)?;
    if zip.len() > 1024 {
        return Err("Terlalu banyak berkas.".into());
    }
    let mut remaining = 100 * MIB as u64;
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(err)?;
        if entry.is_dir() {
            continue;
        }
        if entry.is_symlink() || !safe_path(entry.name()) {
            return Err("Jalur arsip tema tidak aman.".into());
        }
        let out = stage.join(entry.name());
        fs::create_dir_all(out.parent().ok_or("Jalur tema tidak valid.")?).map_err(err)?;
        let written = std::io::copy(
            &mut entry.take(remaining + 1),
            &mut fs::File::create_new(out).map_err(err)?,
        )
        .map_err(err)?;
        remaining = remaining
            .checked_sub(written)
            .ok_or("Arsip terlalu besar.")?;
    }
    let stage = if stage.join("style.css").is_file() {
        stage
    } else {
        stage.join(id)
    };
    let meta: V =
        serde_json::from_slice(&fs::read(stage.join("theme.json")).map_err(err)?).map_err(err)?;
    if !stage.join("style.css").is_file() || alias(string(&meta["id"])) != id {
        return Err("Tema tidak cocok dengan katalog.".into());
    }
    let dest = root.join(id);
    let backup = temp.path().join("previous");
    if dest.exists() {
        fs::rename(&dest, &backup).map_err(err)?;
    }
    if let Err(e) = fs::rename(stage, &dest) {
        if backup.exists() && fs::rename(&backup, &dest).is_err() {
            return Err(format!("Pulihkan tema dari {}", temp.keep().display()));
        }
        return Err(err(e));
    }
    Ok(())
}
fn open_dir(path: &Path) -> Result<()> {
    Command::new(if cfg!(windows) {
        "explorer.exe"
    } else {
        "xdg-open"
    })
    .arg(path)
    .spawn()
    .map_err(err)?;
    Ok(())
}
const SNAPSHOT: &str = include_str!("../../../src/catalog/catalog.json");
static PACKAGES: Dir = include_dir!("$CARGO_MANIFEST_DIR/../../src/catalog/packages");

fn offline_package(item: &V) -> Option<Vec<u8>> {
    let catalog: V = serde_json::from_str(SNAPSHOT).ok()?;
    let id = string(&item["id"]);
    catalog["themes"].as_array()?.iter().find(|t| {
        t["id"] == id && t["version"] == item["version"] && t["downloadUrl"] == item["downloadUrl"]
    })?;
    Some(PACKAGES.get_file(format!("{id}.zip"))?.contents().to_vec())
}

#[test]
fn offline_themes_match_catalog() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("themes");
    fs::create_dir(&root).unwrap();
    let mut catalog: V = serde_json::from_str(SNAPSHOT).unwrap();
    for item in catalog["themes"].as_array_mut().unwrap() {
        let id = string(&item["id"]);
        if !BUILTIN.contains(&id) {
            unpack(&root, id, &offline_package(item).unwrap()).unwrap();
            assert!(has_theme(dir.path(), id));
            item["version"] = json!("99.0.0");
            assert!(offline_package(item).is_none());
        }
    }
    assert_eq!(installed(dir.path()).len(), 9);
}
impl Manager {
    async fn catalog(&self, dir: &Path, refresh: bool) -> Result<V> {
        let previous = self.cache.lock().clone();
        let mut c = if let Some((_, v)) = previous
            .as_ref()
            .filter(|(t, _)| !refresh && t.elapsed() < Duration::from_secs(900))
        {
            v.clone()
        } else {
            match download(CATALOG, 2 * MIB, None)
                .await
                .ok()
                .and_then(|v| serde_json::from_slice::<V>(&v).ok())
                .filter(|v| v["themes"].is_array())
            {
                Some(v) => {
                    *self.cache.lock() = Some((Instant::now(), v.clone()));
                    v
                }
                None => previous
                    .map(|p| p.1)
                    .unwrap_or(serde_json::from_str(SNAPSHOT).map_err(err)?),
            }
        };
        let items = c["themes"].as_array_mut().ok_or("Katalog tidak valid.")?;
        items.retain(|t| valid(string(&t["id"])));
        for t in items.iter_mut() {
            t["installed"] = json!(false);
            t["isBuiltIn"] = json!(false)
        }
        for v in installed(dir) {
            if let Some(t) = items.iter_mut().find(|t| t["id"] == v["id"]) {
                t["installed"] = json!(true);
                t["isBuiltIn"] = v["isBuiltIn"].clone();
                for k in ["fonts", "presets"] {
                    if t[k].is_null() {
                        t[k] = v[k].clone()
                    }
                }
            } else {
                items.push(v)
            }
        }
        Ok(c)
    }
    pub(super) async fn request(
        &self,
        s: &Server,
        method: &str,
        path: &str,
        b: V,
        refresh: bool,
    ) -> Result<V> {
        let dir = &s.0.dir;
        let root = dir.join("themes");
        match (method, path) {
            ("GET", "/api/themes") => Ok(json!({"themes":installed(dir)})),
            ("GET", "/api/catalog") => self.catalog(dir, refresh).await,
            ("GET", "/api/themes/open-folder") => {
                fs::create_dir_all(&root).map_err(err)?;
                open_dir(&root)?;
                Ok(json!({"success":true,"path":root}))
            }
            ("POST", "/api/themes/install" | "/api/themes/delete") => {
                let _lock = self.writing.lock().await;
                let id = string(&b["themeId"]);
                if !valid(id) || BUILTIN.contains(&id) || alias(id) != id {
                    return Err("Tema tidak bisa diubah.".into());
                }
                fs::create_dir_all(&root).map_err(err)?;
                let install = path.ends_with("/install");
                if install {
                    let c = self.catalog(dir, false).await?;
                    let item = c["themes"]
                        .as_array()
                        .and_then(|a| a.iter().find(|t| t["id"] == id))
                        .ok_or("Tema tidak ditemukan.")?;
                    let url = string(&item["downloadUrl"]);
                    if url.is_empty()
                        || !url.to_lowercase().contains("/milkyponi/ky-poni-themes/")
                        || b.get("downloadUrl").is_some_and(|v| v != url)
                    {
                        return Err("URL tema tidak cocok dengan katalog.".into());
                    }
                    let bytes = download(url, 40 * MIB, None)
                        .await
                        .or_else(|error| offline_package(item).ok_or(error))?;
                    if let Some(hash) = item["sha256"].as_str() {
                        if format!("{:x}", Sha256::digest(&bytes)) != hash {
                            return Err("Checksum tema tidak cocok.".into());
                        }
                    }
                    let id = id.to_owned();
                    tokio::task::spawn_blocking(move || unpack(&root, &id, &bytes))
                        .await
                        .map_err(err)??;
                } else {
                    fs::remove_dir_all(user_theme(dir, id).ok_or("Tema tidak ditemukan.")?)
                        .map_err(err)?;
                }
                s.refresh();
                Ok(json!({"success":true,"themeId":id,"installed":install,"deleted":!install}))
            }
            ("GET", "/api/updater/check") => Ok(release().await?.0),
            ("POST", "/api/updater/download") => {
                let _lock = self.writing.lock().await;
                let (info, hash) = release().await?;
                let name = string(&info["assetName"]);
                if info["updateAvailable"] != true
                    || info["assetUrl"] != b["downloadUrl"]
                    || name != b["assetName"]
                    || !safe_path(name)
                    || name.contains('/')
                    || hash.len() != 64
                {
                    return Err("Pembaruan tidak terverifikasi.".into());
                }
                let bytes = download(string(&info["assetUrl"]), 300 * MIB, Some(s)).await?;
                if format!("{:x}", Sha256::digest(&bytes)) != hash {
                    return Err("SHA-256 tidak cocok.".into());
                }
                let out = dir.join("updates").join(name);
                save_executable(&bytes, &out)?;
                *self.pending.lock() = Some((out.clone(), hash));
                Ok(json!({"success":true,"filePath":out,"fileName":name}))
            }
            ("POST", "/api/updater/open" | "/api/updater/restart") => {
                let _lock = self.writing.lock().await;
                let (p, hash) = self
                    .pending
                    .lock()
                    .clone()
                    .ok_or("Unduh pembaruan dahulu.")?;
                let bytes = fs::read(&p).map_err(err)?;
                if p != Path::new(string(&b["filePath"]))
                    || format!("{:x}", Sha256::digest(&bytes)) != hash
                {
                    return Err("Berkas belum diverifikasi.".into());
                }
                if path.ends_with("/open") {
                    open_dir(&dir.join("updates"))?
                } else {
                    restart(&bytes)?;
                    s.0.stop.send_replace(true);
                }
                Ok(json!({"success":true,"path":p}))
            }
            _ => Err("404".into()),
        }
    }
}
fn save_executable(bytes: &[u8], out: &Path) -> Result<()> {
    let dir = out.parent().ok_or("Lokasi pembaruan tidak valid.")?;
    fs::create_dir_all(dir).map_err(err)?;
    let mut tmp = NamedTempFile::new_in(dir).map_err(err)?;
    tmp.write_all(bytes).map_err(err)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tmp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o755))
            .map_err(err)?;
    }
    tmp.as_file().sync_all().map_err(err)?;
    tmp.persist(out).map_err(err)?;
    Ok(())
}
fn restart(bytes: &[u8]) -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let app = std::env::var_os("PORTABLE_EXECUTABLE_FILE")
            .map(PathBuf::from)
            .unwrap_or(std::env::current_exe().map_err(err)?);
        let dir = app.parent().ok_or("Lokasi aplikasi tidak valid.")?;
        let mut tmp = NamedTempFile::new_in(dir).map_err(err)?;
        tmp.write_all(bytes).map_err(err)?;
        tmp.as_file().sync_all().map_err(err)?;
        let (file, stage) = tmp.keep().map_err(err)?;
        drop(file);
        // Wait for both the WebView host and the portable launcher to release the exe.
        let result = Command::new("powershell.exe")
            .creation_flags(0x08000000)
            .env("KY_STAGE", &stage)
            .env("KY_APP", app)
            .env("KY_HASH", format!("{:x}", Sha256::digest(bytes)))
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                r#"
$ErrorActionPreference='Stop'
for ($i=0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 500
  if ((Get-FileHash -LiteralPath $env:KY_STAGE -Algorithm SHA256).Hash -ne $env:KY_HASH) { exit 1 }
  try { [IO.File]::Replace($env:KY_STAGE,$env:KY_APP,$null) } catch { continue }
  Start-Process -FilePath $env:KY_APP
  exit 0
}
Remove-Item -LiteralPath $env:KY_STAGE
Start-Process -FilePath $env:KY_APP
"#,
            ])
            .spawn();
        if let Err(e) = result {
            let _ = fs::remove_file(stage);
            return Err(err(e));
        }
    }
    #[cfg(not(windows))]
    {
        let Some(app) = std::env::var_os("APPIMAGE") else {
            return Err("Buka folder pembaruan dan pasang AppImage secara manual.".into());
        };
        save_executable(bytes, Path::new(&app))?;
        Command::new("sh")
            .args(["-c", "sleep 2; exec \"$1\"", "ky-poni"])
            .arg(app)
            .env_remove("APPDIR")
            .env_remove("APPIMAGE")
            .env_remove("LD_LIBRARY_PATH")
            .spawn()
            .map_err(err)?;
    }
    Ok(())
}
async fn release() -> Result<(V, String)> {
    let data: V = serde_json::from_slice(&download(RELEASE, 2 * MIB, None).await?).map_err(err)?;
    let tag = string(&data["tag_name"]).trim_start_matches('v');
    let latest = semver::Version::parse(tag).map_err(err)?;
    let suffix = if cfg!(windows) { ".exe" } else { ".appimage" };
    let name = format!("ky-poni-{tag}{suffix}").to_lowercase();
    let expected = format!("https://github.com/milkyponi/ky-poni/releases/download/v{tag}/{name}");
    let a = data["assets"]
        .as_array()
        .and_then(|a| {
            a.iter().find(|i| {
                string(&i["name"]).eq_ignore_ascii_case(&name)
                    && string(&i["browser_download_url"]).eq_ignore_ascii_case(&expected)
            })
        })
        .unwrap_or(&V::Null);
    Ok((
        json!({"updateAvailable":latest>semver::Version::parse(VERSION).map_err(err)?,"currentVersion":VERSION,"latestVersion":tag,"releaseName":data["name"],"releaseNotes":data["body"],"publishedAt":data["published_at"],"htmlUrl":data["html_url"],"assetUrl":a["browser_download_url"],"assetName":a["name"],"assetSize":a["size"]}),
        string(&a["digest"])
            .strip_prefix("sha256:")
            .unwrap_or("")
            .to_owned(),
    ))
}
