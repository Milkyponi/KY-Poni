#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use kyponi_obs::Controller;
use kyponi_server::{config_dir, Server};
use serde_json::Value;
use std::{process::Command, sync::Arc};
use tauri::{webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindowBuilder};

struct Desktop {
    controller: Controller,
    key: String,
    origin: String,
}
#[tauri::command]
async fn studio(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Desktop>,
    key: String,
    op: String,
    data: Value,
) -> Result<Value, String> {
    if key != state.key
        || window.label() != "main"
        || window.url().map_err(|e| e.to_string())?.as_str() != state.origin
    {
        return Err("Hanya Studio lokal dapat mengatur integrasi.".into());
    }
    if op == "get" {
        state.controller.on_load();
        #[cfg(debug_assertions)]
        eprintln!("Studio IPC ready");
    }
    state.controller.command(op, data).await
}
fn main() {
    #[cfg(target_os = "linux")]
    linux::prepare();
    #[cfg(target_os = "linux")]
    if std::env::var_os("KY_PONI_PROBE").is_some() {
        probe();
        return;
    }
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .invoke_handler(tauri::generate_handler![studio])
        .setup(setup)
        .run(tauri::generate_context!());
    if let Err(e) = result {
        rfd::MessageDialog::new()
            .set_title("KY-Poni gagal dibuka")
            .set_description(e.to_string())
            .set_level(rfd::MessageLevel::Error)
            .show();
        std::process::exit(1);
    }
}
fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let port = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(19840);
    let server = tauri::async_runtime::block_on(Server::start(port, config_dir()))?;
    let origin = format!("http://127.0.0.1:{}/", server.port());
    let key = uuid::Uuid::new_v4().to_string();
    let init = format!(
        "if(window.top===window && location.href==='{origin}') window.__KY_STUDIO__='{key}';"
    );
    let url = origin.parse::<tauri::Url>()?;
    let expected = url.clone();
    let port = server.port();
    let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::External("about:blank".parse()?))
        .title("KY-Poni · Studio Overlay Chat")
        .inner_size(1320., 880.)
        .min_inner_size(1040., 720.)
        .background_color(tauri::window::Color(10, 9, 13, 255))
        .visible(false)
        .initialization_script(init)
        .on_navigation(move |u| {
            u == &expected
                || u.as_str() == "about:blank"
                || (u.scheme() == "http"
                    && u.host_str() == Some("localhost")
                    && u.port() == Some(port)
                    && u.path() == "/overlay")
        })
        .on_new_window(|u, _| {
            if u.scheme() == "https"
                && matches!(
                    u.host_str(),
                    Some("github.com" | "milkybrain.my.id" | "apps.milkybrain.my.id")
                )
            {
                #[cfg(target_os = "linux")]
                let _ = Command::new("xdg-open").arg(u.as_str()).spawn();
                #[cfg(windows)]
                let _ = Command::new("explorer.exe").arg(u.as_str()).spawn();
            }
            NewWindowResponse::Deny
        })
        .build()?;
    let host = server.clone();
    let controller =
        kyponi_obs::attach(app.handle(), Arc::new(move |op, data| host.host(op, data)))?;
    if !controller.wait_for_stream() {
        server.auto_connect()
    }
    let mut changes = server.changes();
    let mut stop = server.shutdown_signal();
    let handle = app.handle().clone();
    app.manage(Desktop {
        controller: controller.clone(),
        key,
        origin,
    });
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
             result=changes.changed()=>{if result.is_err(){break}controller.refresh()}
             _=stop.changed()=>{tokio::time::sleep(std::time::Duration::from_millis(250)).await;handle.exit(0);break}
            }
        }
    });
    w.navigate(url)?;
    Ok(())
}

#[cfg(target_os = "linux")]
mod linux {
    use super::config_dir;
    use std::{env, fs, process::Command, time::Duration};
    pub fn prepare() {
        if env::args().any(|s| s == "--disable-gpu") {
            env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1")
        }
        if env::args().any(|s| s == "--ozone-platform=x11") {
            env::set_var("GDK_BACKEND", "x11")
        }
        if env::args().any(|s| s == "--ozone-platform=wayland") {
            env::set_var("GDK_BACKEND", "wayland")
        }
        if env::var_os("GDK_BACKEND").is_some()
            || env::var_os("DISPLAY").is_none()
            || env::var_os("WAYLAND_DISPLAY").is_none()
        {
            return;
        }
        let dir = config_dir();
        let marker = dir.join(concat!("xwayland-tauri-", env!("CARGO_PKG_VERSION")));
        if fs::metadata(&marker)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age < Duration::from_secs(7 * 86400))
        {
            env::set_var("GDK_BACKEND", "x11");
            return;
        }
        // Probe an isolated WebKit surface before opening the broadcaster.
        let Ok(exe) = env::current_exe() else { return };
        let mut child = match Command::new(&exe)
            .env("GDK_BACKEND", "wayland")
            .env("KY_PONI_PROBE", "1")
            .spawn()
        {
            Ok(c) => c,
            Err(_) => return,
        };
        for _ in 0..60 {
            if let Ok(Some(status)) = child.try_wait() {
                if status.success() {
                    env::set_var("GDK_BACKEND", "wayland");
                    return;
                }
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
        let _ = fs::create_dir_all(dir);
        let _ = fs::write(marker, b"WebKit");
        env::set_var("GDK_BACKEND", "x11");
    }
}
#[cfg(target_os = "linux")]
fn probe() {
    tauri::Builder::default()
        .setup(|app| {
            WebviewWindowBuilder::new(app, "probe", WebviewUrl::App("index.html".into()))
                .inner_size(80., 80.)
                .decorations(false)
                .visible(false)
                .on_document_title_changed(|w, t| match t.as_str() {
                    "ready" => w.app_handle().exit(0),
                    "failed" => w.app_handle().exit(1),
                    _ => {}
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("WebKit probe");
}
