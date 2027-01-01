use super::*;
use serde_json::json;

const CHANNEL: &str = "UCabcdefghijklmnopqrstuv";
const VIDEO: &str = "4t4AQ15yj1M";

#[test]
fn formats() {
    for s in [
        "MilkyPoni",
        "@MilkyPoni",
        "www.youtube.com/@MilkyPoni/live",
        "https://m.youtube.com/@MilkyPoni?si=abc",
    ] {
        assert_eq!(normalize(s).unwrap(), "@MilkyPoni");
    }
    for path in ["watch?v=", "live/", "shorts/", "embed/", "v/"] {
        assert_eq!(
            normalize(&format!("youtube.com/{path}{VIDEO}")).unwrap(),
            VIDEO
        );
    }
    assert_eq!(normalize(&format!("youtu.be/{VIDEO}")).unwrap(), VIDEO);
    assert_eq!(
        normalize(&format!("youtube.com/channel/{CHANNEL}/streams")).unwrap(),
        CHANNEL
    );
    assert_eq!(
        normalize("youtube.com/user/Foo").unwrap(),
        "https://youtube.com/user/Foo"
    );
    for bad in [
        "",
        "UCabcdefghijklmnopqrstu",
        "@a",
        "youtube.com/live",
        "https://vimeo.com/@abc",
        "https://youtube.com.evil/@foo",
        "youtu.be/4t4AQ15yj1MEXTRA",
        "youtube.com/playlist?list=abc",
    ] {
        assert!(normalize(bad).is_err(), "{bad}");
    }
}
fn page() -> Value {
    json!({"continuationContents":{"liveChatContinuation":{"actions":[
        {"addChatItemAction":{"item":{"liveChatTextMessageRenderer":{
            "id":"a","authorName":{"simpleText":"A & B"},"authorPhoto":{"thumbnails":[{"url":"https://example.org/user"}]},
            "authorBadges":[{"liveChatAuthorBadgeRenderer":{"customThumbnail":{"thumbnails":[]}}},{"liveChatAuthorBadgeRenderer":{"icon":{"iconType":"MODERATOR"}}}],
            "timestampUsec":"1234000","message":{"runs":[{"text":"<hai> & "},{"emoji":{"isCustomEmoji":true,"shortcuts":[":abc:"],"image":{"thumbnails":[{"url":"https://example.org/img?a=1&b=2"}]}}}]}
        }}}},
        {"unrelatedAction":{}},
        {"addChatItemAction":{"item":{"liveChatMembershipItemRenderer":{"id":"b","headerSubtext":{"runs":[{"text":"Selamat bergabung!"}]}}}}},
        {"addChatItemAction":{"item":{"liveChatPaidMessageRenderer":{"id":"c","purchaseAmountText":{"simpleText":"Rp 50.000"},"bodyBackgroundColor":4278256131u64}}}},
        {"addChatItemAction":{"item":{"liveChatPaidStickerRenderer":{"id":"d","purchaseAmountText":{"simpleText":"$10"},"backgroundColor":4294967295u64}}}}
    ],"continuations":[{"timedContinuationData":{"continuation":"next"}}]}}})
}
#[test]
fn renderers() {
    let (items, next) = message::parse(&page()).unwrap();
    assert_eq!(next.as_deref(), Some("next"));
    assert_eq!(items.len(), 4);
    assert_eq!(items[0]["type"], "chat");
    assert_eq!(items[0]["timestamp"], "1970-01-01T00:00:01.234Z");
    assert_eq!(items[0]["author"]["name"], "A & B");
    assert_eq!(items[0]["author"]["badges"][0]["type"], "mod");
    assert_eq!(items[0]["author"]["badges"][1]["type"], "member");
    assert_eq!(items[0]["rawText"], "<hai> & :abc:");
    assert_eq!(
        items[0]["message"],
        r#"&lt;hai&gt; &amp; <img class="chat-emote" src="https://example.org/img?a=1&amp;b=2" alt=":abc:" title=":abc:" />"#
    );
    assert_eq!(items[1]["type"], "membership");
    assert_eq!(items[1]["rawText"], "Selamat bergabung!");
    assert_eq!(
        items[2]["superchat"],
        json!({"amount":"Rp 50.000","color":"#010203"})
    );
    assert_eq!(items[3]["superchat"]["color"], "#FFFFFF");
    assert!(message::parse(&json!({})).is_err());
}
#[tokio::test]
async fn simulation() {
    let (tx, mut rx) = tokio::sync::mpsc::channel(8);
    let chat = Chat::new(tx);
    let item=chat.simulate(&json!({"type":"superchat","message":"<b>","author":"<A>","amount":"&","color":"red","avatar":"javascript:alert()"}));
    assert_eq!(item["message"], "&lt;b&gt;");
    assert_eq!(item["rawText"], "<b>");
    assert_eq!(item["author"]["name"], "<A>");
    assert_eq!(item["superchat"], json!({"amount":"&","color":"#E60012"}));
    assert_eq!(rx.recv().await.unwrap()["data"], item);
    assert_eq!(chat.status()["messageCount"], 1);
    assert!(chat.status()["lastMessageAt"].is_null());
}

fn fixture() -> (
    Chat,
    tokio::sync::mpsc::Receiver<Value>,
    tokio::sync::mpsc::UnboundedReceiver<api::Request>,
) {
    let (tx, rx) = tokio::sync::mpsc::channel(64);
    let (mock, requests) = tokio::sync::mpsc::unbounded_channel();
    let mut api = api::Api::new();
    api.mock = Some(mock);
    (Chat::with_api(tx, api), rx, requests)
}

fn start_page() -> Value {
    json!({"related":{"continuation":"other"},"contents":{"twoColumnWatchNextResults":{"conversationBar":{"liveChatRenderer":{"continuations":[{"reloadContinuationData":{"continuation":"start"}}]}}}}})
}

#[tokio::test(start_paused = true)]
async fn poll_replay_recover_cancel() {
    let (chat, mut events, mut req) = fixture();
    chat.connect(VIDEO).unwrap();
    let (path, body, reply) = req.recv().await.unwrap();
    assert_eq!(path, "next");
    assert_eq!(body["videoId"], VIDEO);
    reply.send(Ok(start_page())).unwrap();
    let (path, body, reply) = req.recv().await.unwrap();
    assert_eq!(path, "live_chat/get_live_chat");
    assert_eq!(body["continuation"], "start");
    reply.send(Ok(page())).unwrap();
    for _ in 0..4 {
        let (_, body, reply) = req.recv().await.unwrap();
        assert_eq!(body["continuation"], "next");
        reply.send(Err("timeout".to_owned())).unwrap();
    }
    let (path, _, reply) = req.recv().await.unwrap();
    assert_eq!(path, "next");
    assert_eq!(chat.status()["status"], "connecting");
    reply.send(Ok(start_page())).unwrap();
    req.recv().await.unwrap().2.send(Ok(page())).unwrap();
    let (_, _, reply) = req.recv().await.unwrap();
    assert_eq!(chat.status()["messageCount"], 4);
    assert_eq!(chat.status()["status"], "connected");
    chat.disconnect();
    let _ = reply.send(Ok(page()));
    tokio::task::yield_now().await;
    assert_eq!(chat.status()["status"], "idle");
    assert!(req.try_recv().is_err());
    let mut count = 0;
    while let Ok(e) = events.try_recv() {
        if e["type"] == "CHAT_MESSAGE" {
            count += 1;
            assert!(e["lastMessageAt"].is_number())
        }
    }
    assert_eq!(count, 4);
}

#[tokio::test(start_paused = true)]
async fn offline_auto_start_end_wait() {
    let (chat, _events, mut req) = fixture();
    chat.connect(CHANNEL).unwrap();
    for _ in 0..2 {
        let (path, _, reply) = req.recv().await.unwrap();
        let data = match path {
            "browse" => {
                json!({"metadata":{"channelMetadataRenderer":{"title":" Channel ","avatar":{"thumbnails":[{"url":"//avatar"}]}}}})
            }
            "navigation/resolve_url" => json!({"endpoint":{"browseEndpoint":{"browseId":CHANNEL}}}),
            _ => panic!(),
        };
        reply.send(Ok(data)).unwrap()
    }
    let (path, _, reply) = req.recv().await.unwrap();
    assert_eq!(path, "navigation/resolve_url");
    assert_eq!(chat.status()["status"], "waiting");
    assert_eq!(chat.status()["profile"]["avatar"], "https://avatar");
    reply
        .send(Ok(json!({"endpoint":{"watchEndpoint":{"videoId":VIDEO}}})))
        .unwrap();
    req.recv().await.unwrap().2.send(Ok(start_page())).unwrap();
    let mut end = page();
    end["continuationContents"]["liveChatContinuation"]["continuations"] = json!([]);
    req.recv().await.unwrap().2.send(Ok(end)).unwrap();
    let (_, _, reply) = req.recv().await.unwrap();
    assert_eq!(chat.status()["status"], "waiting");
    reply.send(Err(api::NOT_FOUND.to_owned())).unwrap();
    tokio::task::yield_now().await;
    assert_eq!(chat.status()["status"], "error");
}

#[tokio::test]
async fn legacy_and_disabled() {
    let (chat, _events, mut req) = fixture();
    let api = &chat.inner.api;
    let target = target::Target::parse("youtube.com/c/Example").unwrap();
    let (result, _) = tokio::join!(api.probe(&target), async {
        for (url, endpoint) in [
            (
                "https://youtube.com/c/Example".to_owned(),
                json!({"browseEndpoint":{"browseId":CHANNEL}}),
            ),
            (
                format!("https://www.youtube.com/channel/{CHANNEL}/live"),
                json!({"watchEndpoint":{"videoId":VIDEO}}),
            ),
        ] {
            let (_, body, reply) = req.recv().await.unwrap();
            assert_eq!(body["url"], url);
            reply.send(Ok(json!({"endpoint":endpoint}))).unwrap()
        }
    });
    assert_eq!(result.unwrap(), (Some(VIDEO.into()), Some(CHANNEL.into())));
    let (result, _) = tokio::join!(chat.connect_wait(VIDEO), async {
        req.recv()
            .await
            .unwrap()
            .2
            .send(Ok(json!({"related":{"continuation":"unrelated"}})))
            .unwrap()
    });
    assert_eq!(result.unwrap_err(), api::DISABLED);
    let (result, _) = tokio::join!(chat.connect_wait(VIDEO), async {
        let _pending = req.recv().await.unwrap();
        chat.disconnect()
    });
    assert_eq!(result.unwrap_err(), CANCELLED);
}

#[tokio::test(start_paused = true)]
async fn sync_connect_handles_initial_failure_and_replacement() {
    let (chat, _events, mut requests) = fixture();
    chat.connect(VIDEO).unwrap();
    let pending = requests.recv().await.unwrap().2;
    chat.connect("ABCDEFGHIJK").unwrap();
    let _ = pending.send(Ok(start_page()));
    let (_, body, reply) = requests.recv().await.unwrap();
    assert_eq!(body["videoId"], "ABCDEFGHIJK");
    reply.send(Ok(json!({}))).unwrap();
    tokio::task::yield_now().await;
    assert_eq!(chat.status()["target"], "ABCDEFGHIJK");
    assert_eq!(chat.status()["status"], "error");
    assert!(chat.status()["liveId"].is_null());
    assert_eq!(chat.status()["messageCount"], 0);
}

#[test]
fn bounded_dedup_is_scoped_to_stream() {
    let (chat, _, _) = fixture();
    let mut state = chat.inner.state.lock().unwrap();
    state.connected(VIDEO);
    assert!(!state.duplicate(""));
    assert!(!state.duplicate(""));
    assert!(!state.duplicate("a"));
    assert!(state.duplicate(" a "));
    for n in 0..2000 {
        assert!(!state.duplicate(&n.to_string()));
    }
    assert_eq!(state.seen.len(), 2000);
    assert!(!state.duplicate("a"));
    state.connected(VIDEO);
    assert!(state.duplicate("a"));
    state.connected("ABCDEFGHIJK");
    assert!(!state.duplicate("a"));
}

#[tokio::test]
async fn profile_handle_uses_resolver_then_metadata() {
    let (chat, _events, mut requests) = fixture();
    let (profile, _) = tokio::join!(chat.profile("Alice"), async {
        let (path, body, reply) = requests.recv().await.unwrap();
        assert_eq!(path, "navigation/resolve_url");
        assert_eq!(body["context"]["client"]["clientName"], "WEB");
        assert_eq!(body["url"], "https://www.youtube.com/@Alice/live");
        reply
            .send(Ok(
                json!({"endpoint":{"browseEndpoint":{"browseId":CHANNEL}}}),
            ))
            .unwrap();
        let (path, body, reply) = requests.recv().await.unwrap();
        assert_eq!(path, "browse");
        assert_eq!(body["browseId"], CHANNEL);
        reply.send(Ok(json!({
            "metadata":{"channelMetadataRenderer":{"vanityChannelUrl":"https://www.youtube.com/@AliceOfficial"}},
            "header":{"pageHeaderRenderer":{"title":{"runs":[{"text":" Alice "}]}, "avatar":{"thumbnails":[{"url":"//img.test/a"}]}}}
        }))).unwrap();
    });
    assert_eq!(
        profile.unwrap(),
        json!({"title":"Alice","channelId":CHANNEL,"handle":"@AliceOfficial","raw":"Alice","avatar":"https://img.test/a"})
    );
}

#[test]
fn invalidation_and_untrusted_emotes() {
    let mut data = page();
    let chat = &mut data["continuationContents"]["liveChatContinuation"];
    chat["continuations"] = json!([{"invalidationContinuationData":{"continuation":"more"}}]);
    chat["actions"][0]["addChatItemAction"]["item"]["liveChatTextMessageRenderer"]["message"]
        ["runs"][1]["emoji"]["image"]["thumbnails"][0]["url"] = json!("javascript:alert(1)");
    let (messages, next) = message::parse(&data).unwrap();
    assert_eq!(next.unwrap(), "more");
    assert_eq!(messages[0]["message"], "&lt;hai&gt; &amp; :abc:");
}

#[tokio::test]
async fn queued_events_are_invalidated_and_idle_is_coalesced() {
    let (tx, mut rx) = mpsc::channel(1);
    let chat = Chat::new(tx);
    chat.simulate(&json!({}));
    let previous = rx.recv().await.unwrap();
    assert!(chat.accepts(&previous));
    chat.simulate(&json!({}));
    for _ in 0..100 {
        chat.disconnect();
    }
    assert!(!chat.accepts(&previous));
    assert!(!chat.accepts(&rx.recv().await.unwrap()));
    let event = rx.recv().await.unwrap();
    assert!(chat.accepts(&event));
    assert_eq!(event["data"]["status"], "idle");
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn delayed_status_never_overwrites_newer_state() {
    let (tx, mut rx) = mpsc::channel(1);
    let chat = Chat::new(tx);
    chat.simulate(&json!({}));
    chat.disconnect();
    let session = Session {
        inner: chat.inner.clone(),
        generation: 1,
    };
    rx.try_recv().unwrap();
    session.status("connected", None, None).await.unwrap();
    assert_eq!(rx.recv().await.unwrap()["data"]["status"], "connected");
    tokio::task::yield_now().await;
    assert!(rx.try_recv().is_err());
    let item = chat
        .simulate_wait(&json!({"message":"test"}))
        .await
        .unwrap();
    let event = rx.recv().await.unwrap();
    assert!(chat.accepts(&event));
    assert_eq!(event["data"], item);
}

#[tokio::test(start_paused = true)]
async fn resolved_channels_with_disabled_chat_wait() {
    for target in ["youtube.com/c/Example", "@Example", CHANNEL] {
        let (chat, _events, mut req) = fixture();
        let (result, _) = tokio::join!(chat.connect_wait(target), async {
            loop {
                let (path, body, reply) = req.recv().await.unwrap();
                let data = match path {
                    "navigation/resolve_url" if body["url"].as_str().unwrap().contains("/c/") => {
                        json!({"endpoint":{"browseEndpoint":{"browseId":CHANNEL}}})
                    }
                    "navigation/resolve_url" => {
                        json!({"endpoint":{"watchEndpoint":{"videoId":VIDEO}}})
                    }
                    "browse" | "next" => json!({}),
                    _ => panic!(),
                };
                reply.send(Ok(data)).unwrap();
                if path == "next" {
                    break;
                }
            }
        });
        assert_eq!(result.unwrap()["status"], "waiting");
        chat.disconnect();
    }
}

#[tokio::test]
async fn legacy_identity_survives_failed_live_probe() {
    let (chat, _events, mut req) = fixture();
    let url = Target::parse("youtube.com/user/Example").unwrap();
    for second in [
        Err("timeout".to_owned()),
        Ok(json!({"endpoint":{"browseEndpoint":{"browseId":CHANNEL}}})),
    ] {
        let (result, _) = tokio::join!(chat.inner.api.probe(&url), async {
            req.recv()
                .await
                .unwrap()
                .2
                .send(Ok(
                    json!({"endpoint":{"browseEndpoint":{"browseId":CHANNEL}}}),
                ))
                .unwrap();
            req.recv().await.unwrap().2.send(second).unwrap();
        });
        assert_eq!(result.unwrap(), (None, Some(CHANNEL.into())));
    }
}
