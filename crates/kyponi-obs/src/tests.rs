use crate::{obs::*, settings::*};
use serde_json::json;

#[test]
fn restrict_endpoint() {
    for h in [
        "127.0.0.1",
        "::1",
        "localhost",
        "10.1.2.3",
        "172.31.1.1",
        "192.168.0.4",
    ] {
        assert!(valid_host(h));
    }
    for h in [
        "127.1",
        "evil",
        "172.32.0.1",
        "localhost@evil",
        "8.8.8.8",
        "10.0.0.1/x",
    ] {
        assert!(!valid_host(h));
    }
}
#[test]
fn sanitize_desktop_settings() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = Store::load(dir.path().into());
    for invalid in [
        json!({"port":0}),
        json!({"port":65536}),
        json!({"mappings":[{"scene":"a"},{"scene":"a"}]}),
        json!({"hotkeys":{"hide":"Alt+A","pause":"alt+a"}}),
    ] {
        assert!(normalize(&s.settings, &invalid).is_err());
    }
    s.save(
        &json!({"port":"4555","password":"NEVER-PERSIST","name":"unexpected","sceneSync":true}),
        None,
        None,
    )
    .unwrap();
    let stored = Store::load(dir.path().into());
    assert_eq!(stored.settings["port"], 4555);
    assert_eq!(stored.name, "KY-Poni");
    assert_eq!(stored.settings["sceneSync"], true);
    assert!(!std::fs::read_to_string(dir.path().join("desktop.json"))
        .unwrap()
        .contains("NEVER-PERSIST"));
}
#[test]
fn place_browser_source() {
    let tr = transform(1920., 1080., "bottom-right");
    assert_eq!(tr["positionX"], 920.);
    assert_eq!(tr["positionY"], 80.);
    assert_eq!(transform(600., 720., "center")["positionY"], 60.);
}

#[tokio::test]
async fn simulated_obs() {
    use futures_util::{SinkExt, StreamExt};
    use serde_json::Value;
    use tokio_tungstenite::{accept_async, tungstenite::Message};
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = server.local_addr().unwrap().port();
    let stub = tokio::spawn(async move {
        let mut ws = accept_async(server.accept().await.unwrap().0)
            .await
            .unwrap();
        ws.send(Message::text(
            json!({"op":0,"d":{"authentication":{"salt":"salt","challenge":"challenge"}}})
                .to_string(),
        ))
        .await
        .unwrap();
        let input = ws.next().await.unwrap().unwrap();
        let auth: Value = serde_json::from_str(input.to_text().unwrap()).unwrap();
        assert_eq!(
            auth["d"]["authentication"],
            "e8+6Scly80/OsQGEYK6+RY6JrukPbvA3qve+QIjpdno="
        );
        ws.send(Message::text(r#"{"op":2,"d":{}}"#)).await.unwrap();
        let mut writes = vec![];
        while let Some(Ok(Message::Text(msg))) = ws.next().await {
            let r: Value = serde_json::from_str(&msg).unwrap();
            let d = &r["d"];
            let resp = match d["requestType"].as_str().unwrap() {
                "GetSceneList" => {
                    json!({"currentProgramSceneName":"A","scenes":[{"sceneName":"A"}]})
                }
                "GetStreamStatus" | "GetRecordStatus" => json!({"outputActive":true}),
                "GetSceneItemList" => {
                    json!({"sceneItems":[{"sourceName":"Chat","sceneItemEnabled":false}]})
                }
                "GetInputList" => {
                    json!({"inputs":[{"inputName":"Chat","inputKind":"browser_source"}]})
                }
                "GetInputSettings" => json!({"inputSettings":{"url":"old"}}),
                "GetInputMute" => json!({"inputMuted":true}),
                "SetInputSettings" => {
                    writes.push(d["requestData"].clone());
                    json!({})
                }
                _ => panic!("unexpected request"),
            };
            ws.send(Message::text(json!({"op":7,"d":{"requestId":d["requestId"],"requestStatus":{"result":true},"responseData":resp}}).to_string())).await.unwrap();
        }
        writes
    });
    let mut session = Session::open(&json!({"host":"127.0.0.1","port":port}), "test")
        .await
        .unwrap();
    let url = "http://localhost:3000/overlay";
    let state = session.refresh("Chat", url).await.unwrap();
    assert_eq!(state["visible"], false);
    assert_eq!(state["muted"], true);
    assert_eq!(state["streaming"], true);
    assert!(session.setup("A", "Chat", url, &json!({})).await.is_err());
    session
        .setup("A", "Chat", url, &json!({"repair":true}))
        .await
        .unwrap();
    drop(session);
    let writes = stub.await.unwrap();
    assert_eq!(writes.len(), 1);
    assert_eq!(writes[0]["overlay"], true);
}

#[tokio::test]
async fn reject_auth_without_leaking_close_reason() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::{
        accept_async,
        tungstenite::{protocol::CloseFrame, Message},
    };
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = server.local_addr().unwrap().port();
    let stub = tokio::spawn(async move {
        let mut ws = accept_async(server.accept().await.unwrap().0)
            .await
            .unwrap();
        ws.send(Message::text(r#"{"op":0,"d":{}}"#)).await.unwrap();
        ws.next().await.unwrap().unwrap();
        ws.send(Message::Close(Some(CloseFrame {
            code: 4009.into(),
            reason: "private".into(),
        })))
        .await
        .unwrap();
    });
    let err = Session::open(&json!({"host":"localhost","port":port}), "private")
        .await
        .err()
        .unwrap();
    assert_eq!(err, AUTH);
    assert!(!err.contains("private"));
    stub.await.unwrap();
}
#[test]
fn endpoint_change_never_reuses_secret_reference() {
    let dir = tempfile::tempdir().unwrap();
    let id = uuid::Uuid::new_v4();
    std::fs::write(
        dir.path().join("desktop.json"),
        json!({"settings":{"port":4455},"name":"Source","keyring":id.to_string()}).to_string(),
    )
    .unwrap();
    let store = Store::load(dir.path().into());
    assert!(store.has_password());
    let changed = normalize(&store.settings, &json!({"host":"10.0.0.4"})).unwrap();
    assert_eq!(store.password(&changed, &json!({})).unwrap(), "");
}

#[tokio::test]
async fn create_once_then_reuse_across_scenes() {
    use futures_util::{SinkExt, StreamExt};
    use serde_json::Value;
    use tokio_tungstenite::{accept_async, tungstenite::Message};
    const URL: &str = "http://localhost:3000/overlay";
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = server.local_addr().unwrap().port();
    let stub = tokio::spawn(async move {
        let mut ws = accept_async(server.accept().await.unwrap().0)
            .await
            .unwrap();
        ws.send(Message::text(r#"{"op":0,"d":{}}"#)).await.unwrap();
        ws.next().await.unwrap().unwrap();
        ws.send(Message::text(r#"{"op":2,"d":{}}"#)).await.unwrap();
        let mut writes = vec![];
        while let Some(Ok(Message::Text(data))) = ws.next().await {
            let req: Value = serde_json::from_str(&data).unwrap();
            let d = &req["d"];
            let op = d["requestType"].as_str().unwrap();
            let data = &d["requestData"];
            let reply = match op {
                "GetSceneItemList" if data["sceneName"] == "A" && !writes.is_empty() => {
                    json!({"sceneItems":[{"sourceName":"Chat"}]})
                }
                "GetSceneItemList" => json!({"sceneItems":[]}),
                "GetInputList" if writes.is_empty() => json!({"inputs":[]}),
                "GetInputList" => {
                    json!({"inputs":[{"inputName":"Chat","inputKind":"browser_source"}]})
                }
                "GetInputSettings" => {
                    json!({"inputSettings":{"url":URL,"width":1000,"height":1000}})
                }
                "GetVideoSettings" => json!({"baseWidth":1920,"baseHeight":1080}),
                "CreateInput" | "CreateSceneItem" | "SetSceneItemTransform" => {
                    writes.push((op.to_owned(), data.clone()));
                    if op == "CreateInput" {
                        ws.send(Message::text(
                            r#"{"op":5,"d":{"eventType":"InputCreated"}}"#,
                        ))
                        .await
                        .unwrap();
                    }
                    json!({"sceneItemId":42})
                }
                _ => panic!("unexpected request"),
            };
            let response = json!({"op":7,"d":{"requestId":d["requestId"],"requestStatus":{"result":true},"responseData":reply}});
            ws.send(Message::text(response.to_string())).await.unwrap();
        }
        writes
    });
    let mut session = Session::open(&json!({"host":"127.0.0.1","port":port}), "")
        .await
        .unwrap();
    session
        .setup("A", "Chat", URL, &json!({"position":"bottom-right"}))
        .await
        .unwrap();
    assert!(session.refresh_at.is_some());
    session
        .setup("A", "Chat", URL, &json!({"position":"center"}))
        .await
        .unwrap();
    let reused = session.setup("B", "Other", URL, &json!({})).await.unwrap();
    assert_eq!(reused, "Chat");
    drop(session);
    let writes = stub.await.unwrap();
    assert_eq!(writes.len(), 4);
    assert_eq!(writes[0].0, "CreateInput");
    assert_eq!(writes[0].1["inputSettings"]["url"], URL);
    assert_eq!(writes[1].1["sceneItemTransform"]["positionX"], 920.);
    assert_eq!(writes[2].0, "CreateSceneItem");
    assert_eq!(writes[2].1["sourceName"], "Chat");
}

#[test]
fn command_can_cross_async_ipc_boundary() {
    fn assert_send<T: Send>(_: T) {}
    fn check(controller: &crate::Controller) {
        assert_send(controller.command("get".to_owned(), json!({})));
    }
    let _: fn(&crate::Controller) = check;
}

#[test]
fn migrate_v1_desktop_without_overwriting_downgrade_copy() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("desktop.json");
    let backup = dir.path().join("desktop.v1.json");
    let original=br#"{ "settings":{"host":"localhost","autoConnect":true}, "secret":"encrypted-v1", "name":"A" }"#;
    std::fs::write(&file, original).unwrap();
    let mut store = Store::load(dir.path().into());
    assert!(!backup.exists());
    store.save(&json!({"startChat":true}), None, None).unwrap();
    assert_eq!(std::fs::read(&backup).unwrap(), original);
    assert!(!std::fs::read_to_string(&file)
        .unwrap()
        .contains("encrypted-v1"));
    std::fs::write(&file, br#"{"settings":{},"secret":"other"}"#).unwrap();
    store.save(&json!({"startChat":false}), None, None).unwrap();
    assert_eq!(std::fs::read(&backup).unwrap(), original);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(backup).unwrap().permissions().mode() & 0o077,
            0
        );
    }
}

#[test]
fn interrupted_save_never_replaces_configuration() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::load(dir.path().into());
    let failure = store.save_with(&json!({"autoConnect":true}), None, None, |_, _| {
        Err("Studio dikunci.".into())
    });
    assert!(failure.is_err());
    assert!(!dir.path().join("desktop.json").exists());
}
#[test]
fn startup_lock_retry_policy() {
    assert!(super::should_start(true, false, 0));
    assert!(!super::should_start(true, true, 0));
    assert!(!super::should_start(true, false, 1));
    assert!(!super::should_start(false, false, 0));
    assert!(!super::should_retry(true, AUTH));
    assert!(!super::should_retry(false, "disconnected"));
    assert!(super::should_retry(true, "disconnected"));
}

#[tokio::test]
async fn retry_respects_disconnect_and_updated_policy() {
    use std::time::Duration;
    let (tx, mut rx) = tokio::sync::mpsc::channel(1);
    assert!(super::wait_for_retry(Duration::ZERO, &mut rx, || true).await);
    assert!(!super::wait_for_retry(Duration::ZERO, &mut rx, || false).await);
    drop(tx);
    let result = tokio::time::timeout(
        Duration::from_millis(100),
        super::wait_for_retry(Duration::from_secs(30), &mut rx, || true),
    )
    .await;
    assert!(!result.unwrap());
}
