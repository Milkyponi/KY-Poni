use super::*;
#[test]
fn reject_cross_site_origins() {
    assert!(trusted(
        "localhost:19840",
        Some("http://localhost:19840"),
        19840
    ));
    assert!(!trusted(
        "localhost:19840",
        Some("https://external.example"),
        19840
    ));
    assert!(!trusted("external.example:19840", None, 19840));
    assert!(!trusted("localhost:19841", None, 19840));
}
#[test]
fn reject_asset_traversal() {
    for path in [
        "../config.json",
        "foo/../../config.json",
        "/etc/hosts",
        "a\\b",
        "a:b",
    ] {
        assert!(!safe_path(path));
    }
    assert!(safe_path("assets/icon.png"));
}
#[test]
fn reject_non_release_assets() {
    assert!(!downloads::trusted(
        "https://github.com/other/ky-poni-themes/releases/download/v1/bad.zip",
        false
    ));
    assert!(!downloads::trusted(
        "https://github.com/Milkyponi/ky-poni-themes/../KY-Poni/bad.zip",
        false
    ));
    assert!(downloads::trusted(
        "https://raw.githubusercontent.com/Milkyponi/ky-poni-themes/main/dist/undertale.zip",
        false
    ));
}
#[tokio::test]
async fn automation_cannot_overwrite_edits_or_race_a_manual_selection() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(0, dir.path().into()).await.unwrap();
    api(
        &s,
        "POST",
        "/api/profiles",
        json!({"action":"create","name":"Game"}),
        false,
    )
    .await
    .unwrap();
    let switch = |active: &str| {
        s.host(
            "action",
            json!({"name":"profile","profile":"Utama","expectedActive":active}),
        )
    };
    assert_eq!(switch("Old")["ok"], false);
    api(&s, "POST", "/api/config", json!({"theme":"classic"}), false)
        .await
        .unwrap();
    assert_eq!(switch("Game")["ok"], false);
    assert_eq!(s.host("state", V::Null)["active"], "Game");
}

#[tokio::test]
async fn slow_overlay_keeps_room_for_brb_or_reconnects() {
    let dir = tempfile::tempdir().unwrap();
    let s = Server::start(0, dir.path().into()).await.unwrap();
    let (tx, mut rx) = mpsc::channel(128);
    let mut d = s.0.data.lock();
    d.clients.insert(
        5,
        Client {
            tx,
            external: true,
            audio: true,
        },
    );
    for _ in 0..500 {
        d.send(json!({"type":"CHAT_MESSAGE"}));
    }
    let brb = json!({"type":"LIVE_STATE","data":{"hidden":true}});
    d.send(brb.clone());
    let expected = brb.to_string();
    assert!(std::iter::from_fn(|| rx.try_recv().ok()).any(|m| m == expected));
    for _ in 0..129 {
        d.send(brb.clone());
    }
    assert!(rx.is_closed());
}
