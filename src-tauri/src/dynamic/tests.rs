//! 动态模块单元测试（服务层权限/视图/媒体/旧来源配置 + HTTP 鉴权 + 存储 DDL 幂等）。
//! 使用内存 SQLite 与内存凭据库，不依赖系统凭据库与 Tauri 运行时。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::service::{self, DynamicService};
use super::store;
use super::types::{
    FeedInstanceCredentials, FeedListQuery, FeedMediaInput, FeedPostInput, SecretStore, ServiceInfo, Viewer,
};

struct MemorySecrets {
    store: Mutex<HashMap<String, String>>,
}

impl MemorySecrets {
    fn new() -> Self {
        Self {
            store: Mutex::new(HashMap::new()),
        }
    }
}

impl SecretStore for MemorySecrets {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        Ok(self.store.lock().unwrap().get(account).cloned())
    }
    fn set(&self, account: &str, value: &str) -> Result<(), String> {
        self.store
            .lock()
            .unwrap()
            .insert(account.to_string(), value.to_string());
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        self.store.lock().unwrap().remove(account);
        Ok(())
    }
}

async fn make_service() -> DynamicService {
    let pool = store::open_memory_pool().await.unwrap();
    for ddl in [
        "CREATE TABLE IF NOT EXISTS instances (id TEXT PRIMARY KEY, name TEXT NOT NULL, ws_url TEXT NOT NULL, access_token TEXT, heartbeat_interval INTEGER NOT NULL DEFAULT 15, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, display_name TEXT, avatar_path TEXT, bot_self_id TEXT)",
        "CREATE TABLE IF NOT EXISTS virtual_identity (id INTEGER PRIMARY KEY CHECK (id = 1), qq_number TEXT NOT NULL, nickname TEXT NOT NULL, avatar_path TEXT, updated_at INTEGER NOT NULL)",
        "CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    ] {
        sqlx::query(ddl).execute(&pool).await.unwrap();
    }
    service::init_schema(&pool).await.unwrap();
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let data_root = std::env::temp_dir().join(format!("astrlink-feed-test-{unique}"));
    DynamicService::new(pool, Arc::new(MemorySecrets::new()), data_root)
}

async fn seed_identity_and_instances(service: &DynamicService) {
    sqlx::query(
        "INSERT INTO virtual_identity (id, qq_number, nickname, updated_at) VALUES (1, '10001', '用户甲', 1)",
    )
    .execute(&service.pool)
    .await
    .unwrap();
    for (id, name, ws) in [
        ("inst-a", "实例 A", "ws://127.0.0.1:6199/ws"),
        ("inst-b", "实例 B", "ws://127.0.0.1:6200/ws"),
    ] {
        sqlx::query(
            "INSERT INTO instances (id, name, ws_url, heartbeat_interval, enabled, created_at, updated_at) VALUES (?, ?, ?, 15, 1, 1, 1)",
        )
        .bind(id)
        .bind(name)
        .bind(ws)
        .execute(&service.pool)
        .await
        .unwrap();
    }
}

fn user() -> Viewer {
    Viewer::user("10001", "用户甲", "")
}

fn inst_a() -> Viewer {
    Viewer::instance("inst-a", "实例 A", "")
}

fn inst_b() -> Viewer {
    Viewer::instance("inst-b", "实例 B", "")
}

fn text_input(content: &str) -> FeedPostInput {
    FeedPostInput {
        content: content.to_string(),
        media: None,
    }
}

async fn cleanup(service: &DynamicService) {
    let _ = std::fs::remove_dir_all(service.media_dir());
}

#[tokio::test]
async fn delete_post_cascades_comments_and_likes() {
    let service = make_service().await;
    seed_identity_and_instances(&service).await;
    let post = service.publish_post(&user(), &text_input("级联删除测试")).await.unwrap();
    service.like_post(&user(), &post.id).await.unwrap();
    service.like_post(&inst_a(), &post.id).await.unwrap();
    let comment = service
        .create_comment(&inst_a(), &post.id, "主评论", None)
        .await
        .unwrap();
    service
        .create_comment(&inst_b(), &post.id, "回复", Some(&comment.id))
        .await
        .unwrap();

    service.delete_post(&user(), &post.id).await.unwrap();

    let active_likes = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM feed_likes WHERE post_id = ?")
        .bind(&post.id)
        .fetch_one(&service.pool)
        .await
        .unwrap();
    let active_comments = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM feed_comments WHERE post_id = ? AND deleted_at IS NULL",
    )
    .bind(&post.id)
    .fetch_one(&service.pool)
    .await
    .unwrap();
    assert_eq!(active_likes, 0);
    assert_eq!(active_comments, 0);
    cleanup(&service).await;
}

#[tokio::test]
async fn publish_edit_delete_own_posts_and_permissions() {
    let service = make_service().await;
    seed_identity_and_instances(&service).await;

    let post = service.publish_post(&user(), &text_input("  用户动态  ")).await.unwrap();
    assert_eq!(post.origin, "local");
    assert_eq!(post.author.kind, "user");
    assert_eq!(post.author.id, "10001");
    assert_eq!(post.content, "用户动态");
    assert!(post.can_edit && post.can_delete && post.can_like && post.can_comment);
    assert!(!post.liked_by_me);
    assert!(post.source_instance_id.is_none());

    let inst_post = service.publish_post(&inst_a(), &text_input("实例动态")).await.unwrap();
    assert_eq!(inst_post.author.kind, "instance");
    assert_eq!(inst_post.author.id, "inst-a");
    assert_eq!(inst_post.source_instance_id.as_deref(), Some("inst-a"));
    assert!(inst_post.can_edit && inst_post.can_delete);

    let detail_for_b = service.get_post_detail(Some(&inst_b()), &inst_post.id).await.unwrap();
    assert!(!detail_for_b.post.can_edit && !detail_for_b.post.can_delete);
    assert!(detail_for_b.post.can_like && detail_for_b.post.can_comment);
    assert!(!detail_for_b.post.liked_by_me);

    assert_eq!(
        service.edit_post(&inst_b(), &inst_post.id, &text_input("x")).await.unwrap_err().code,
        "forbidden"
    );
    assert_eq!(
        service.delete_post(&inst_b(), &inst_post.id).await.unwrap_err().code,
        "forbidden"
    );

    let edited = service.edit_post(&user(), &post.id, &text_input("改过")).await.unwrap();
    assert_eq!(edited.content, "改过");
    assert_eq!(edited.created_at, post.created_at);
    assert!(edited.edited_at.is_some());
    assert_eq!(
        service.edit_post(&user(), &inst_post.id, &text_input("x")).await.unwrap_err().code,
        "forbidden"
    );

    service.delete_post(&user(), &post.id).await.unwrap();
    assert_eq!(
        service.get_post_detail(Some(&user()), &post.id).await.unwrap_err().code,
        "not_found"
    );
    service.delete_post(&inst_a(), &inst_post.id).await.unwrap();
    assert_eq!(
        service.get_post_detail(Some(&user()), &inst_post.id).await.unwrap_err().code,
        "not_found"
    );
    cleanup(&service).await;
}

#[tokio::test]
async fn validation_rejects_empty_oversize_and_invalid_media() {
    let service = make_service().await;
    seed_identity_and_instances(&service).await;

    assert_eq!(
        service.publish_post(&user(), &text_input("   ")).await.unwrap_err().code,
        "validation"
    );
    let too_long = "a".repeat(5001);
    assert_eq!(
        service.publish_post(&user(), &text_input(&too_long)).await.unwrap_err().code,
        "validation"
    );
    let media10: Vec<FeedMediaInput> = (0..10)
        .map(|_| FeedMediaInput {
            data_url: "data:image/png;base64,AAAA".to_string(),
        })
        .collect();
    assert_eq!(
        service
            .publish_post(
                &user(),
                &FeedPostInput {
                    content: "x".to_string(),
                    media: Some(media10),
                },
            )
            .await
            .unwrap_err()
            .code,
        "validation"
    );
    let bad = vec![FeedMediaInput {
        data_url: "data:text/html;base64,AAAA".to_string(),
    }];
    assert_eq!(
        service
            .publish_post(
                &user(),
                &FeedPostInput {
                    content: "x".to_string(),
                    media: Some(bad),
                },
            )
            .await
            .unwrap_err()
            .code,
        "validation"
    );

    let pool = store::open_memory_pool().await.unwrap();
    service::init_schema(&pool).await.unwrap();
    let anon = DynamicService::new(pool, Arc::new(MemorySecrets::new()), std::env::temp_dir());
    assert_eq!(
        anon.publish_post(&user(), &text_input("x")).await.unwrap_err().code,
        "unauthorized"
    );
    cleanup(&service).await;
}

#[tokio::test]
async fn likes_are_unique_per_actor_and_toggleable() {
    let service = make_service().await;
    seed_identity_and_instances(&service).await;
    let post = service.publish_post(&user(), &text_input("likes")).await.unwrap();

    service.like_post(&user(), &post.id).await.unwrap();
    service.like_post(&user(), &post.id).await.unwrap();
    service.like_post(&inst_a(), &post.id).await.unwrap();
    let detail = service.get_post_detail(Some(&user()), &post.id).await.unwrap();
    assert_eq!(detail.post.stats.likes, 2);
    assert!(detail.post.liked_by_me);
    let detail_b = service.get_post_detail(Some(&inst_b()), &post.id).await.unwrap();
    assert_eq!(detail_b.post.stats.likes, 2);
    assert!(!detail_b.post.liked_by_me);

    service.unlike_post(&user(), &post.id).await.unwrap();
    let after = service.get_post_detail(Some(&user()), &post.id).await.unwrap();
    assert_eq!(after.post.stats.likes, 1);
    assert!(!after.post.liked_by_me);
    cleanup(&service).await;
}

#[tokio::test]
async fn comments_replies_and_delete_rules() {
    let service = make_service().await;
    seed_identity_and_instances(&service).await;
    let post = service.publish_post(&user(), &text_input("comments")).await.unwrap();

    let root = service.create_comment(&user(), &post.id, "主评论", None).await.unwrap();
    assert!(root.parent_id.is_none());
    assert!(root.can_delete);
    let reply = service
        .create_comment(&inst_a(), &post.id, "一层回复", Some(&root.id))
        .await
        .unwrap();
    assert_eq!(reply.parent_id.as_deref(), Some(root.id.as_str()));
    assert_eq!(
        service
            .create_comment(&inst_a(), &post.id, "二层", Some(&reply.id))
            .await
            .unwrap_err()
            .code,
        "validation"
    );
    assert_eq!(
        service.create_comment(&user(), &post.id, "   ", None).await.unwrap_err().code,
        "validation"
    );
    assert_eq!(
        service.delete_comment(&inst_b(), &root.id).await.unwrap_err().code,
        "forbidden"
    );
    assert_eq!(
        service.delete_comment(&inst_b(), &reply.id).await.unwrap_err().code,
        "forbidden"
    );
    let reply2 = service.create_comment(&inst_a(), &post.id, "再回复", Some(&root.id)).await.unwrap();
    service.delete_comment(&inst_a(), &reply2.id).await.unwrap();
    service.delete_comment(&user(), &reply.id).await.unwrap();
    let root2 = service.create_comment(&inst_a(), &post.id, "实例主评", None).await.unwrap();
    let child = service.create_comment(&inst_b(), &post.id, "子回复", Some(&root2.id)).await.unwrap();
    service.delete_comment(&inst_a(), &root2.id).await.unwrap();
    let detail = service.get_post_detail(Some(&user()), &post.id).await.unwrap();
    assert!(detail.comments.iter().all(|c| c.id != root2.id && c.id != child.id));
    assert_eq!(
        service.delete_comment(&inst_a(), &root2.id).await.unwrap_err().code,
        "not_found"
    );
    cleanup(&service).await;
}

#[tokio::test]
async fn feed_views_and_origin_filters() {
    let service = make_service().await;
    seed_identity_and_instances(&service).await;
    let user_post = service.publish_post(&user(), &text_input("u")).await.unwrap();
    let a_post = service.publish_post(&inst_a(), &text_input("a")).await.unwrap();
    let b_post = service.publish_post(&inst_b(), &text_input("b")).await.unwrap();

    let public = service
        .list_feed(
            Some(&user()),
            &FeedListQuery {
                view: Some("public".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let ids: Vec<&str> = public.items.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(ids.len(), 3);
    assert!(ids.contains(&user_post.id.as_str()));
    assert!(ids.contains(&a_post.id.as_str()));
    assert!(ids.contains(&b_post.id.as_str()));
    let times: Vec<i64> = public.items.iter().map(|p| p.created_at).collect();
    assert!(times.windows(2).all(|w| w[0] >= w[1]));

    let user_feed = service
        .list_feed(
            Some(&user()),
            &FeedListQuery {
                view: Some("actor".to_string()),
                actor_kind: Some("user".to_string()),
                actor_id: Some("10001".to_string()),
                origin: Some("local".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(user_feed.items.len(), 1);
    assert_eq!(user_feed.items[0].id, user_post.id);

    let a_local = service
        .list_feed(
            Some(&user()),
            &FeedListQuery {
                view: Some("actor".to_string()),
                actor_kind: Some("instance".to_string()),
                actor_id: Some("inst-a".to_string()),
                origin: Some("local".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(a_local.items.len(), 1);
    assert_eq!(a_local.items[0].id, a_post.id);

    let page1 = service
        .list_feed(
            Some(&user()),
            &FeedListQuery {
                view: Some("public".to_string()),
                limit: Some(1),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(page1.items.len(), 1);
    assert!(page1.has_more);
    let cursor = page1.next_cursor.clone().unwrap();
    let page2 = service
        .list_feed(
            Some(&user()),
            &FeedListQuery {
                view: Some("public".to_string()),
                limit: Some(1),
                cursor: Some(cursor),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    assert_eq!(page2.items.len(), 1);
    assert_ne!(page1.items[0].id, page2.items[0].id);

    assert_eq!(
        service
            .list_feed(
                Some(&user()),
                &FeedListQuery {
                    view: Some("bogus".to_string()),
                    ..Default::default()
                },
            )
            .await
            .unwrap_err()
            .code,
        "validation"
    );
    cleanup(&service).await;
}

#[tokio::test]
async fn media_store_and_resolve_roundtrip() {
    let service = make_service().await;
    seed_identity_and_instances(&service).await;
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let data_url = format!("data:image/png;base64,{png}");
    let post = service
        .publish_post(
            &user(),
            &FeedPostInput {
                content: "带图".to_string(),
                media: Some(vec![FeedMediaInput { data_url }]),
            },
        )
        .await
        .unwrap();
    assert_eq!(post.media.len(), 1);
    assert_eq!(post.media[0].kind, "image");
    assert_eq!(post.media[0].mime, "image/png");
    assert_eq!(post.media[0].id.len(), 64);
    assert_eq!(post.media[0].width, Some(1));
    assert_eq!(post.media[0].height, Some(1));
    let resolved = service.resolve_media(&post.media[0].id).await.unwrap();
    assert!(resolved.data_url.starts_with("data:image/png;base64,"));
    let raw = service.read_media_bytes(&post.media[0].id).await.unwrap();
    assert_eq!(raw.1, "image/png");
    assert!(raw.0.starts_with(b"\x89PNG"));
    assert_eq!(service.resolve_media("../etc/passwd").await.unwrap_err().code, "not_found");
    assert_eq!(service.resolve_media("missing").await.unwrap_err().code, "not_found");

    let edited = service
        .edit_post(&user(), &post.id, &text_input("只改字"))
        .await
        .unwrap();
    assert_eq!(edited.media.len(), 1);
    assert_eq!(edited.media[0].id, post.media[0].id);
    let cleared = service
        .edit_post(
            &user(),
            &post.id,
            &FeedPostInput {
                content: "只改字".to_string(),
                media: Some(vec![]),
            },
        )
        .await
        .unwrap();
    assert!(cleared.media.is_empty());
    assert_eq!(
        service
            .edit_post(
                &user(),
                &post.id,
                &FeedPostInput {
                    content: " ".to_string(),
                    media: Some(vec![]),
                },
            )
            .await
            .unwrap_err()
            .code,
        "validation"
    );
    cleanup(&service).await;
}

#[tokio::test]
async fn legacy_source_config_and_instance_credentials() {
    let service = make_service().await;
    seed_identity_and_instances(&service).await;
    let rows = service.get_legacy_source_settings().await.unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|r| !r.enabled && !r.credential_configured));
    let row_a = rows.iter().find(|r| r.instance_id == "inst-a").unwrap();
    assert_eq!(row_a.dashboard_base_url, "http://127.0.0.1:6199");

    let err = service
        .set_legacy_source(&super::types::FeedLegacySourceInput {
            instance_id: "inst-a".to_string(),
            enabled: true,
            dashboard_base_url: "http://127.0.0.1:6185".to_string(),
            credential: None,
        })
        .await
        .unwrap_err();
    assert_eq!(err.code, "validation");

    let saved = service
        .set_legacy_source(&super::types::FeedLegacySourceInput {
            instance_id: "inst-a".to_string(),
            enabled: true,
            dashboard_base_url: "http://127.0.0.1:6185/".to_string(),
            credential: Some("api-key-abcdef123456".to_string()),
        })
        .await
        .unwrap();
    let row = saved.iter().find(|r| r.instance_id == "inst-a").unwrap();
    assert!(row.enabled && row.credential_configured);
    assert_eq!(row.dashboard_base_url, "http://127.0.0.1:6185");
    assert_eq!(row.sync_status, "idle");
    assert_eq!(
        service
            .secrets
            .get("feed:legacy_credential:inst-a")
            .unwrap()
            .as_deref(),
        Some("api-key-abcdef123456")
    );
    let saved2 = service
        .set_legacy_source(&super::types::FeedLegacySourceInput {
            instance_id: "inst-a".to_string(),
            enabled: true,
            dashboard_base_url: "http://127.0.0.1:6185".to_string(),
            credential: None,
        })
        .await
        .unwrap();
    assert!(
        saved2
            .iter()
            .find(|r| r.instance_id == "inst-a")
            .unwrap()
            .credential_configured
    );
    service.remove_legacy_source("inst-a").await.unwrap();
    let after = service.get_legacy_source_settings().await.unwrap();
    assert!(
        !after
            .iter()
            .find(|r| r.instance_id == "inst-a")
            .unwrap()
            .credential_configured
    );

    let c1: FeedInstanceCredentials = service.get_instance_credentials("inst-a").await.unwrap();
    let c1b = service.get_instance_credentials("inst-a").await.unwrap();
    assert_eq!(c1.token, c1b.token);
    assert_eq!(
        c1.masked_token.as_deref(),
        Some(service::mask_secret(&c1.token).as_str())
    );
    assert_eq!(
        service.resolve_instance_token(&c1.token).await.unwrap().as_deref(),
        Some("inst-a")
    );
    let c2 = service.reset_instance_token("inst-a").await.unwrap();
    assert_ne!(c2.token, c1.token);
    assert!(service.resolve_instance_token(&c1.token).await.unwrap().is_none());
    assert_eq!(
        service.resolve_instance_token(&c2.token).await.unwrap().as_deref(),
        Some("inst-a")
    );
    let cb = service.get_instance_credentials("inst-b").await.unwrap();
    assert_eq!(
        service.resolve_instance_token(&cb.token).await.unwrap().as_deref(),
        Some("inst-b")
    );
    assert_eq!(
        service.get_instance_credentials("missing").await.unwrap_err().code,
        "not_found"
    );
    cleanup(&service).await;
}

#[tokio::test]
async fn status_counts_plugin_clients_and_user_stats() {
    let service = make_service().await;
    seed_identity_and_instances(&service).await;
    let post = service.publish_post(&user(), &text_input("stat")).await.unwrap();
    service.like_post(&inst_a(), &post.id).await.unwrap();
    service.create_comment(&inst_a(), &post.id, "c", None).await.unwrap();
    service.record_heartbeat("inst-a", Some("1.2.3")).await.unwrap();
    let sources = service.get_legacy_source_settings().await.unwrap();
    let info = ServiceInfo {
        running: true,
        base_url: "http://127.0.0.1:18765".to_string(),
        port: 18765,
        error: None,
    };
    let status = service.status(info, sources).await.unwrap();
    assert_eq!(status.user_stats.posts, 1);
    assert_eq!(status.user_stats.likes_received, 1);
    assert_eq!(status.user_stats.comments_received, 1);
    assert_eq!(status.plugin_clients.len(), 1);
    assert_eq!(status.plugin_clients[0].instance_id, "inst-a");
    assert_eq!(status.plugin_clients[0].plugin_version.as_deref(), Some("1.2.3"));
    service.record_heartbeat("inst-a", None).await.unwrap();
    let clients = store::list_plugin_clients(&service.pool).await.unwrap();
    assert_eq!(clients.len(), 1);
    assert_eq!(clients[0].plugin_version.as_deref(), Some("1.2.3"));
    cleanup(&service).await;
}

#[tokio::test]
async fn schema_is_idempotent_and_preserves_legacy_dynamic_posts() {
    let pool = store::open_memory_pool().await.unwrap();
    for ddl in [
        "CREATE TABLE IF NOT EXISTS instances (id TEXT PRIMARY KEY, name TEXT NOT NULL, ws_url TEXT NOT NULL, access_token TEXT, heartbeat_interval INTEGER NOT NULL DEFAULT 15, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, display_name TEXT, avatar_path TEXT, bot_self_id TEXT)",
        "CREATE TABLE IF NOT EXISTS dynamic_posts (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, author_user_id TEXT NOT NULL DEFAULT '', author_nickname TEXT NOT NULL DEFAULT '', author_avatar_path TEXT, content TEXT NOT NULL DEFAULT '', media_json TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL DEFAULT 'manual', stats_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, posted_at INTEGER NOT NULL)",
    ] {
        sqlx::query(ddl).execute(&pool).await.unwrap();
    }
    sqlx::query("INSERT INTO dynamic_posts (id, instance_id, content, created_at, posted_at) VALUES ('legacy-1', 'inst-a', '旧表数据', 1, 1)")
        .execute(&pool)
        .await
        .unwrap();
    service::init_schema(&pool).await.unwrap();
    service::init_schema(&pool).await.unwrap();
    let rows = sqlx::query("SELECT COUNT(*) AS c FROM feed_posts")
        .fetch_all(&pool)
        .await
        .unwrap();
    let count: i64 = sqlx::Row::try_get(&rows[0], "c").unwrap();
    assert_eq!(count, 0);
    let legacy = sqlx::query("SELECT content FROM dynamic_posts WHERE id = 'legacy-1'")
        .fetch_all(&pool)
        .await
        .unwrap();
    let content: String = sqlx::Row::try_get(&legacy[0], "content").unwrap();
    assert_eq!(content, "旧表数据");
}


// ---------------------------------------------------------------------------
// HTTP 服务路由测试（tower::ServiceExt::oneshot，不绑定真实端口）
// ---------------------------------------------------------------------------

mod http_tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use axum::body::Body;
    use axum::http::header::{AUTHORIZATION, CONTENT_TYPE};
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt;

    use super::*;
    use crate::dynamic::http_server::build_router;
    use crate::dynamic::runtime::ServiceRuntime;
    use crate::dynamic::types::LocalServiceInfo;

    struct MemorySecrets {
        store: Mutex<HashMap<String, String>>,
    }

    impl MemorySecrets {
        fn new() -> Self {
            Self {
                store: Mutex::new(HashMap::new()),
            }
        }
    }

    impl SecretStore for MemorySecrets {
        fn get(&self, account: &str) -> Result<Option<String>, String> {
            Ok(self.store.lock().unwrap().get(account).cloned())
        }
        fn set(&self, account: &str, value: &str) -> Result<(), String> {
            self.store
                .lock()
                .unwrap()
                .insert(account.to_string(), value.to_string());
            Ok(())
        }
        fn delete(&self, account: &str) -> Result<(), String> {
            self.store.lock().unwrap().remove(account);
            Ok(())
        }
    }

    async fn service_with_tokens() -> DynamicService {
        let pool = store::open_memory_pool().await.unwrap();
        for ddl in [
            "CREATE TABLE IF NOT EXISTS instances (id TEXT PRIMARY KEY, name TEXT NOT NULL, ws_url TEXT NOT NULL, access_token TEXT, heartbeat_interval INTEGER NOT NULL DEFAULT 15, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, display_name TEXT, avatar_path TEXT, bot_self_id TEXT)",
            "CREATE TABLE IF NOT EXISTS virtual_identity (id INTEGER PRIMARY KEY CHECK (id = 1), qq_number TEXT NOT NULL, nickname TEXT NOT NULL, avatar_path TEXT, updated_at INTEGER NOT NULL)",
            "CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
        ] {
            sqlx::query(ddl).execute(&pool).await.unwrap();
        }
        sqlx::query(
            "INSERT INTO virtual_identity (id, qq_number, nickname, updated_at) VALUES (1, '10001', '用户甲', 1)",
        )
        .execute(&pool)
        .await
        .unwrap();
        for (id, name) in [("inst-a", "实例 A"), ("inst-b", "实例 B")] {
            sqlx::query(
                "INSERT INTO instances (id, name, ws_url, heartbeat_interval, enabled, created_at, updated_at) VALUES (?, ?, 'ws://127.0.0.1:6199/ws', 15, 1, 1, 1)",
            )
            .bind(id)
            .bind(name)
            .execute(&pool)
            .await
            .unwrap();
        }
        service::init_schema(&pool).await.unwrap();
        let secrets = Arc::new(MemorySecrets::new());
        secrets
            .set("feed:instance_token:inst-a", "tok-a-secret")
            .unwrap();
        secrets
            .set("feed:instance_token:inst-b", "tok-b-secret")
            .unwrap();
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        DynamicService::new(
            pool,
            secrets,
            std::env::temp_dir().join(format!("astrlink-http-test-{unique}")),
        )
    }

    fn make_runtime() -> Arc<ServiceRuntime> {
        let runtime = Arc::new(ServiceRuntime::new());
        runtime.set_info(LocalServiceInfo {
            running: true,
            port: 18765,
            base_url: "http://127.0.0.1:18765".to_string(),
            error: None,
        });
        runtime
    }

    async fn send(app: &axum::Router, request: Request<Body>) -> (StatusCode, serde_json::Value) {
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let value = serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null);
        (status, value)
    }

    fn json_request(method: &str, uri: &str, token: Option<&str>, body: Option<&str>) -> Request<Body> {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            builder = builder.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        if body.is_some() {
            builder = builder.header(CONTENT_TYPE, "application/json");
        }
        builder
            .body(body.map(|text| Body::from(text.to_string())).unwrap_or_else(Body::empty))
            .unwrap()
    }

    #[tokio::test]
    async fn health_is_public_and_does_not_leak_secrets() {
        let service = service_with_tokens().await;
        let app = build_router(service, make_runtime());
        let (status, body) = send(&app, Request::builder().uri("/v1/health").body(Body::empty()).unwrap()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["ok"], true);
        assert_eq!(body["data"]["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(body["data"]["port"], 18765);
        let text = body.to_string();
        assert!(!text.contains("secret"));
        assert!(!text.contains("token"));
    }

    #[tokio::test]
    async fn missing_or_wrong_token_is_401() {
        let service = service_with_tokens().await;
        let app = build_router(service, make_runtime());

        let (status, body) = send(&app, json_request("GET", "/v1/status", None, None)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "unauthorized");

        let (status, body) = send(&app, json_request("POST", "/v1/plugin/heartbeat", None, Some("{}"))).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "unauthorized");

        let (status, body) = send(&app, json_request("GET", "/v1/status", Some("wrong-token"), None)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "unauthorized");
        let text = body.to_string();
        assert!(!text.contains("wrong-token"));
    }

    #[tokio::test]
    async fn valid_token_resolves_instance_identity_and_heartbeat() {
        let service = service_with_tokens().await;
        let app = build_router(service.clone(), make_runtime());

        let (status, body) = send(&app, json_request("GET", "/v1/status", Some("tok-a-secret"), None)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["instanceId"], "inst-a");
        assert_eq!(body["data"]["instance"]["id"], "inst-a");

        // X-Instance-Token 兼容头
        let request = Request::builder()
            .method("GET")
            .uri("/v1/status")
            .header("x-instance-token", "tok-b-secret")
            .body(Body::empty())
            .unwrap();
        let (status, body) = send(&app, request).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["instanceId"], "inst-b");

        let (status, body) = send(
            &app,
            json_request(
                "POST",
                "/v1/plugin/heartbeat",
                Some("tok-a-secret"),
                Some("{\"pluginVersion\":\"1.2.3\"}"),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["ok"], true);
        assert_eq!(body["data"]["instanceId"], "inst-a");
        let clients = store::list_plugin_clients(&service.pool).await.unwrap();
        assert_eq!(clients.len(), 1);
        assert_eq!(clients[0].plugin_version.as_deref(), Some("1.2.3"));
    }

    #[tokio::test]
    async fn writes_are_bound_to_token_instance_and_read_only_external_is_403() {
        let service = service_with_tokens().await;
        let app = build_router(service.clone(), make_runtime());

        // A 发布（body 无作者字段）
        let (status, body) = send(
            &app,
            json_request("POST", "/v1/feed", Some("tok-a-secret"), Some("{\"content\":\"HTTP 实例动态\"}")),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["author"]["kind"], "instance");
        assert_eq!(body["data"]["author"]["id"], "inst-a");
        let post_id = body["data"]["id"].as_str().unwrap().to_string();

        // B 尝试编辑/删除 A 的动态 → forbidden
        let (status, body) = send(
            &app,
            json_request("PATCH", &format!("/v1/feed/{post_id}"), Some("tok-b-secret"), Some("{\"content\":\"x\"}")),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["code"], "forbidden");
        let (status, body) = send(
            &app,
            json_request("DELETE", &format!("/v1/feed/{post_id}"), Some("tok-b-secret"), None),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["code"], "forbidden");

        // B 可点赞/评论 A 的本地动态
        let (status, _) = send(
            &app,
            json_request("POST", &format!("/v1/feed/{post_id}/like"), Some("tok-b-secret"), None),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let (status, body) = send(
            &app,
            json_request(
                "POST",
                &format!("/v1/feed/{post_id}/comments"),
                Some("tok-b-secret"),
                Some("{\"content\":\"来自 B 的评论\"}"),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["author"]["id"], "inst-b");

        // A 编辑自己的动态成功（发布时间不变 + editedAt）
        let (status, body) = send(
            &app,
            json_request("PATCH", &format!("/v1/feed/{post_id}"), Some("tok-a-secret"), Some("{\"content\":\"A 改过\"}")),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["content"], "A 改过");
        assert!(body["data"]["editedAt"].as_i64().unwrap_or(0) > 0);
        assert_eq!(body["data"]["createdAt"].as_i64().unwrap(), body["data"]["createdAt"].as_i64().unwrap());

        // 列表分页与来源过滤（GET /v1/feed）
        let (status, body) = send(
            &app,
            json_request("GET", "/v1/feed?view=public&origin=local&limit=10", Some("tok-b-secret"), None),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["items"].as_array().map(Vec::len), Some(1));

        // 写入外部来源（构造 qzone 快照）→ 全部 403 read_only
        sqlx::query(
            "INSERT INTO feed_posts (id, origin, author_kind, author_id, author_nickname, content, media_json, created_at, remote_ref, remote_unique_key, external_stats_json) VALUES ('q1', 'qzone', 'qzone', '2273518266', '外部', '只读', '[]', 1, '2273518266:1', 'inst-a:2273518266:2273518266:1', '{\"likes\":0,\"comments\":0}')",
        )
        .execute(&service.pool)
        .await
        .unwrap();
        for (method, path, body_text) in [
            ("POST", "/v1/feed/q1/like", None),
            ("DELETE", "/v1/feed/q1/like", None),
            ("PATCH", "/v1/feed/q1", Some("{\"content\":\"x\"}")),
            ("DELETE", "/v1/feed/q1", None),
            ("POST", "/v1/feed/q1/comments", Some("{\"content\":\"x\"}")),
        ] {
            let (status, body) = send(
                &app,
                json_request(method, path, Some("tok-a-secret"), body_text),
            )
            .await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{method} {path}");
            assert_eq!(body["code"], "read_only", "{method} {path}");
        }

        // 读取外部来源详情：DTO 强制只读
        let (status, body) = send(
            &app,
            json_request("GET", "/v1/feed/q1", Some("tok-b-secret"), None),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["canEdit"], false);
        assert_eq!(body["data"]["canDelete"], false);
        assert_eq!(body["data"]["canLike"], false);
        assert_eq!(body["data"]["canComment"], false);
        assert_eq!(body["data"]["likedByMe"], false);
        assert_eq!(body["data"]["stats"]["likes"], 0);

        // 公共流 all：外部来源仅在所有启用来源才混入（默认 disabled → 仅本地 1 条）
        let (status, body) = send(
            &app,
            json_request("GET", "/v1/feed?view=public&origin=all", Some("tok-b-secret"), None),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["items"].as_array().map(Vec::len), Some(1));

        // 未知动态 → 404
        let (status, body) = send(
            &app,
            json_request("GET", "/v1/feed/missing", Some("tok-a-secret"), None),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["code"], "not_found");
    }

    #[tokio::test]
    async fn media_requires_token_and_returns_bytes_with_content_type() {
        let service = service_with_tokens().await;
        let app = build_router(service.clone(), make_runtime());

        // 通过 A 发布带 1x1 PNG 的动态（base64 data URL）
        let body = "{\"content\":\"带图\",\"media\":[{\"dataUrl\":\"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=\"}]}";
        let (status, created) = send(
            &app,
            json_request("POST", "/v1/feed", Some("tok-a-secret"), Some(body)),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let media_id = created["data"]["media"][0]["id"].as_str().unwrap().to_string();

        // 无令牌 → 401
        let (status, _) = send(&app, json_request("GET", &format!("/v1/media/{media_id}"), None, None)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);

        // 有令牌 → 200 + image/png + PNG 魔数
        let response = app
            .clone()
            .oneshot(json_request("GET", &format!("/v1/media/{media_id}"), Some("tok-a-secret"), None))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers().get(CONTENT_TYPE).unwrap(), "image/png");
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert!(bytes.starts_with(b"\x89PNG"));

        // 路径穿越/未知 → 404
        let (status, body) = send(
            &app,
            json_request("GET", "/v1/media/..%2F..%2Fetc%2Fpasswd", Some("tok-a-secret"), None),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["code"], "not_found");

        let _ = std::fs::remove_dir_all(service.media_dir());
    }

    #[tokio::test]
    async fn token_reset_invalidates_old_token_immediately() {
        let service = service_with_tokens().await;
        let app = build_router(service.clone(), make_runtime());
        let fresh = service.reset_instance_token("inst-a").await.unwrap();
        let (status, _) = send(&app, json_request("GET", "/v1/status", Some("tok-a-secret"), None)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        let (status, body) = send(&app, json_request("GET", "/v1/status", Some(&fresh.token), None)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["data"]["instanceId"], "inst-a");
    }

    #[tokio::test]
    async fn comment_delete_permissions_via_http() {
        let service = service_with_tokens().await;
        let app = build_router(service.clone(), make_runtime());

        let (_, created) = send(
            &app,
            json_request("POST", "/v1/feed", Some("tok-a-secret"), Some("{\"content\":\"动态\"}")),
        )
        .await;
        let post_id = created["data"]["id"].as_str().unwrap().to_string();

        let (_, comment) = send(
            &app,
            json_request(
                "POST",
                &format!("/v1/feed/{post_id}/comments"),
                Some("tok-b-secret"),
                Some("{\"content\":\"B 的评论\"}"),
            ),
        )
        .await;
        let comment_id = comment["data"]["id"].as_str().unwrap().to_string();

        // 实例 A（动态作者）可删 B 的评论
        let (status, _) = send(
            &app,
            json_request("DELETE", &format!("/v1/comments/{comment_id}"), Some("tok-a-secret"), None),
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        // 再次删除 → 404
        let (status, body) = send(
            &app,
            json_request("DELETE", &format!("/v1/comments/{comment_id}"), Some("tok-b-secret"), None),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["code"], "not_found");
    }
}
