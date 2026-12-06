mod auth;
mod bot;
mod db;
mod documents;
mod error;
mod files;
mod import;
mod preview;
mod storage;

use std::{env, path::PathBuf, sync::Arc, time::Duration};

use axum::{
    Json, Router,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Semaphore;
use tokio_util::io::ReaderStream;
use url::Url;
use uuid::Uuid;

use crate::{
    auth::{Auth, MAX_USER_ID, User},
    bot::Bot,
    db::{AdminSection, Db, Material},
    documents::Documents,
    error::{Error, Result},
    files::{Upload, media_type},
    preview::Previews,
    storage::Storage,
};

struct App {
    auth: Auth,
    bot: Bot,
    db: Db,
    storage: Storage,
    base: Url,
    bot_url: String,
    uploads: Semaphore,
    previews: Previews,
    documents: Documents,
    web: PathBuf,
}

type AppState = Arc<App>;

impl App {
    async fn is_admin(&self, id: i64) -> Result<bool> {
        if self.auth.is_owner(id) {
            return Ok(true);
        }
        self.db.is_admin(id).await
    }

    async fn admin(&self, headers: &HeaderMap) -> Result<User> {
        let user = self.auth.user(headers)?;
        self.is_admin(user.id)
            .await?
            .then_some(user)
            .ok_or_else(Error::forbidden)
    }

    fn owner(&self, headers: &HeaderMap) -> Result<i64> {
        let id = self.auth.user(headers)?.id;
        self.auth.is_owner(id).then_some(id).ok_or_else(|| {
            Error::new(
                StatusCode::FORBIDDEN,
                "Списком администраторов управляет главный администратор.",
            )
        })
    }
}

#[tokio::main]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let bot_token = required("TELEGRAM_BOT_TOKEN")?;
    if !bot_token.split_once(':').is_some_and(|(id, secret)| {
        !id.is_empty()
            && id.bytes().all(|b| b.is_ascii_digit())
            && !secret.is_empty()
            && secret
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    }) {
        return Err("TELEGRAM_BOT_TOKEN has an invalid format".into());
    }
    let bot_username = required("TELEGRAM_BOT_USERNAME")?;
    let bot_username = bot_username.trim_start_matches('@');
    if bot_username.is_empty()
        || !bot_username
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err("TELEGRAM_BOT_USERNAME has an invalid format".into());
    }
    let admin_id = required("TELEGRAM_ADMIN_ID")?.parse::<i64>()?;
    if !(1..=MAX_USER_ID).contains(&admin_id) {
        return Err("TELEGRAM_ADMIN_ID must be the positive ID of a private chat".into());
    }
    let base = Url::parse(&required("PUBLIC_URL")?)?;
    if base.scheme() != "https"
        || base.host().is_none()
        || base.path() != "/"
        || base.query().is_some()
        || base.fragment().is_some()
        || !base.username().is_empty()
        || base.password().is_some()
    {
        return Err(
            "PUBLIC_URL must be an HTTPS origin, for example https://mini.example.org".into(),
        );
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let db = Db::new(required("DATABASE_URL")?)?;
    db.migrate().await?;
    let storage = Storage::new(
        client.clone(),
        Url::parse(&required("RUSTFS_ENDPOINT")?)?,
        required("RUSTFS_BUCKET")?,
        required("RUSTFS_ACCESS_KEY")?,
        required("RUSTFS_SECRET_KEY")?,
    )?;
    storage.prepare().await?;
    let args: Vec<_> = env::args_os().skip(1).collect();
    match args.as_slice() {
        [] => {}
        [command, manifest] if command == "import" => {
            let failed =
                import::run(&db, &storage, admin_id, std::path::Path::new(manifest)).await?;
            return if failed == 0 {
                Ok(())
            } else {
                Err(format!("Не импортировано файлов: {failed}").into())
            };
        }
        [command] if command == "prepare-documents" => {
            let documents = Documents::default();
            let mut failed = 0;
            for file in db
                .catalog(false)
                .await?
                .iter()
                .filter(|file| Documents::supports(file))
            {
                match documents.prepare(&storage, file).await {
                    Ok(()) => println!("Готов: {}", file.filename),
                    Err(error) => {
                        eprintln!("Не удалось подготовить {}: {error}", file.filename);
                        failed += 1;
                    }
                }
            }
            return if failed == 0 {
                Ok(())
            } else {
                Err(format!("Не подготовлено документов: {failed}").into())
            };
        }
        _ => {
            return Err(
                "Usage: linguistics-mini-app [import MANIFEST.tsv | prepare-documents]".into(),
            );
        }
    }
    let bot = Bot::new(client, bot_token.clone(), admin_id, base.clone());
    let web = env::var("WEB_DIST").unwrap_or_else(|_| "web/out".into());
    let app = Arc::new(App {
        auth: Auth::new(&bot_token, admin_id),
        bot: bot.clone(),
        db,
        storage,
        base,
        bot_url: format!("https://t.me/{bot_username}"),
        uploads: Semaphore::new(4),
        previews: Previews::default(),
        documents: Documents::default(),
        web: web.into(),
    });
    let listener =
        tokio::net::TcpListener::bind(env::var("BIND").unwrap_or_else(|_| "127.0.0.1:3000".into()))
            .await?;
    eprintln!("Mini App listening on {}", listener.local_addr()?);
    let bot_task = tokio::spawn(bot.poll());
    let result = axum::serve(listener, routes(app))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await;
    bot_task.abort();
    result?;
    Ok(())
}

fn required(name: &str) -> std::result::Result<String, String> {
    env::var(name)
        .ok()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| format!("Set {name}"))
}

fn routes(app: AppState) -> Router {
    Router::new()
        .route("/", get(index))
        .route("/_next/static/{*asset}", get(asset))
        .route("/assets/{name}", get(public_asset))
        .route("/pdfjs/{*asset}", get(pdfjs_asset))
        .route("/health", get(|| async { "ok" }))
        .route("/api/config", get(config))
        .route("/api/me", get(me))
        .route("/api/subjects", get(subjects))
        .route("/api/materials", get(catalog).post(add_material))
        .route("/api/proposals", post(propose))
        .route("/api/admin/materials", get(admin_catalog))
        .route("/api/admin/members", get(admin_members))
        .route("/api/admin/members/{id}", put(set_admin_member))
        .route(
            "/api/admin/materials/{id}",
            get(admin_material)
                .put(set_published)
                .delete(delete_material),
        )
        .route("/api/materials/{id}/link", put(download_link))
        .route("/api/materials/{id}/text", get(read_text))
        .route("/api/materials/{id}/note", get(read_note))
        .route("/api/materials/{id}/preview", get(document_preview))
        .route("/api/materials/{id}/document", get(read_document))
        .route("/download/{id}", get(download))
        .with_state(app)
}

async fn index(State(app): State<AppState>) -> Result<Response> {
    static_file(
        app.web.join("index.html"),
        "text/html; charset=utf-8",
        "no-cache",
    )
    .await
}

async fn asset(State(app): State<AppState>, Path(name): Path<String>) -> Result<Response> {
    if !name.split('/').all(asset_component) {
        return Err(Error::missing());
    }
    let content_type = match name.rsplit_once('.') {
        Some((_, "js")) => "text/javascript; charset=utf-8",
        Some((_, "css")) => "text/css; charset=utf-8",
        Some((_, "svg")) => "image/svg+xml",
        Some((_, "png")) => "image/png",
        _ => return Err(Error::missing()),
    };
    static_file(
        app.web.join("_next/static").join(name),
        content_type,
        "public, max-age=31536000, immutable",
    )
    .await
}

fn asset_component(name: &str) -> bool {
    !matches!(name, "" | "." | "..")
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~'))
}

async fn public_asset(State(app): State<AppState>, Path(name): Path<String>) -> Result<Response> {
    if !asset_component(&name) {
        return Err(Error::missing());
    }
    let content_type = match name.rsplit_once('.') {
        Some((_, "png")) => "image/png",
        Some((_, "svg")) => "image/svg+xml",
        Some((_, "woff2")) => "font/woff2",
        Some((_, "txt")) => "text/plain; charset=utf-8",
        _ => return Err(Error::missing()),
    };
    static_file(app.web.join("assets").join(name), content_type, "no-cache").await
}

async fn pdfjs_asset(State(app): State<AppState>, Path(name): Path<String>) -> Result<Response> {
    if !name.split('/').all(asset_component) {
        return Err(Error::missing());
    }
    let media = match name.rsplit('/').next().unwrap_or_default() {
        basename if basename.starts_with("LICENSE") => "text/plain; charset=utf-8",
        basename => match basename.rsplit_once('.') {
            Some((_, "js" | "mjs")) => "text/javascript; charset=utf-8",
            Some((_, "wasm")) => "application/wasm",
            Some((_, "ttf")) => "font/ttf",
            Some((_, "otf")) => "font/otf",
            Some((_, "pfb" | "bcmap" | "icc")) => "application/octet-stream",
            _ => return Err(Error::missing()),
        },
    };
    static_file(
        app.web.join("pdfjs").join(name),
        media,
        "public, max-age=31536000, immutable",
    )
    .await
}

async fn static_file(
    path: PathBuf,
    content_type: &'static str,
    cache: &'static str,
) -> Result<Response> {
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|_| Error::missing())?;
    Response::builder()
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, cache)
        .body(Body::from_stream(ReaderStream::new(file)))
        .map_err(|error| Error::internal("static file", error))
}

async fn config(State(app): State<AppState>) -> Json<Value> {
    Json(json!({
        "botUrl": app.bot_url,
        "maxUploadBytes": files::MAX_BYTES,
        "maxNoteBytes": files::MAX_NOTE_BYTES,
    }))
}

async fn me(State(app): State<AppState>, headers: HeaderMap) -> Result<Json<Value>> {
    let user = app.auth.user(&headers)?;
    Ok(Json(json!({
        "isAdmin": app.is_admin(user.id).await?,
        "canManageAdmins": app.auth.is_owner(user.id),
    })))
}

async fn admin_members(
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse> {
    let owner = app.owner(&headers)?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({ "owner": owner.to_string(), "members": app.db.admins(owner).await? })),
    ))
}

#[derive(Deserialize)]
struct AdminMember {
    enabled: bool,
}

async fn set_admin_member(
    State(app): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<AdminMember>,
) -> Result<StatusCode> {
    let owner = app.owner(&headers)?;
    let id = id
        .parse::<i64>()
        .ok()
        .filter(|id| (1..=MAX_USER_ID).contains(id))
        .ok_or_else(|| Error::new(StatusCode::BAD_REQUEST, "Укажи числовой Telegram ID."))?;
    if id == owner {
        return Err(Error::new(
            StatusCode::BAD_REQUEST,
            "Главный администратор задаётся в настройках сервера.",
        ));
    }
    app.db.set_admin(id, input.enabled).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn subjects(State(app): State<AppState>, headers: HeaderMap) -> Result<Json<Value>> {
    app.auth.user(&headers)?;
    Ok(Json(json!(app.db.subjects().await?)))
}

async fn catalog(State(app): State<AppState>, headers: HeaderMap) -> Result<Json<Value>> {
    app.auth.user(&headers)?;
    let materials = app.db.catalog(false).await?;
    Ok(Json(json!(
        materials.iter().map(Material::card).collect::<Vec<_>>()
    )))
}

#[derive(Deserialize)]
struct Form {
    subject: String,
    topic: String,
}

fn valid_topic(title: &str) -> bool {
    !title.is_empty() && title.chars().count() <= 200 && !title.chars().any(char::is_control)
}

async fn propose(
    State(app): State<AppState>,
    Query(input): Query<Form>,
    headers: HeaderMap,
    body: Body,
) -> Result<Json<Value>> {
    store_upload(app, input, headers, body, true).await
}

async fn add_material(
    State(app): State<AppState>,
    Query(input): Query<Form>,
    headers: HeaderMap,
    body: Body,
) -> Result<Json<Value>> {
    store_upload(app, input, headers, body, false).await
}

async fn store_upload(
    app: AppState,
    input: Form,
    headers: HeaderMap,
    body: Body,
    proposal: bool,
) -> Result<Json<Value>> {
    let user = if proposal {
        app.auth.user(&headers)?
    } else {
        app.admin(&headers).await?
    };
    let id = headers
        .get("idempotency-key")
        .and_then(|key| key.to_str().ok())
        .and_then(|key| Uuid::parse_str(key).ok())
        .ok_or_else(|| Error::new(StatusCode::BAD_REQUEST, "Повтори отправку."))?;
    let subject = app
        .db
        .subject_title(input.subject.clone())
        .await?
        .ok_or_else(|| Error::field(StatusCode::BAD_REQUEST, "subject", "Выбери предмет."))?;
    let title = input.topic.trim();
    if !valid_topic(title) {
        return Err(Error::field(
            StatusCode::BAD_REQUEST,
            "topic",
            "Выбери или укажи тему.",
        ));
    }
    let _permit = app.uploads.try_acquire().map_err(|_| {
        Error::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "Сейчас идут другие загрузки. Повтори попытку.",
        )
    })?;
    let (upload, note) = if proposal {
        files::receive_proposal(&headers, body).await?
    } else {
        (files::receive(&headers, body).await?, None)
    };
    let existing = app.db.find(id).await?;
    let first_upload = existing.is_none();
    let material = match existing {
        Some(existing) => existing,
        None => {
            let key = format!("{}/{id}/{}", user.id, upload.sha256);
            app.storage
                .put(&key, upload.file.path(), upload.size, &upload.sha256)
                .await?;
            app.db
                .insert(Material {
                    id,
                    owner_id: user.id,
                    sender_name: user.name(),
                    sender_username: user.username,
                    subject_id: input.subject.clone(),
                    subject,
                    topic_title: title.to_owned(),
                    filename: upload.name.clone(),
                    note: note.clone(),
                    format: upload.format.into(),
                    size: upload.size,
                    sha256: upload.sha256.clone(),
                    object_key: key,
                    proposal,
                    published: !proposal,
                    ever_published: Some(!proposal),
                    telegram_message_id: None,
                    deleted: false,
                })
                .await?
        }
    };
    if material.deleted {
        return Err(Error::missing());
    }
    if material.owner_id != user.id
        || material.sha256 != upload.sha256
        || material.filename != upload.name
        || material.note != note
        || material.topic_title != title
        || material.subject_id != input.subject
        || material.proposal != proposal
    {
        return Err(Error::new(
            StatusCode::CONFLICT,
            "Данные отправки изменились. Начни новую отправку.",
        ));
    }
    if first_upload
        && Documents::supports(&material)
        && let Some(slot) = app.documents.reserve_background()
    {
        let app = app.clone();
        let file = material.clone();
        tokio::spawn(async move {
            let _slot = slot;
            if let Err(error) = app.documents.prepare(&app.storage, &file).await {
                eprintln!("Document preparation {}: {error}", file.id);
            }
        });
    }
    if proposal && material.telegram_message_id.is_none() {
        // Finish the Telegram call even if the browser leaves after the file was saved.
        let app = app.clone();
        return tokio::spawn(async move { notify(&app, material, upload).await })
            .await
            .map_err(|error| Error::internal("proposal notification task", error))?;
    }
    Ok(Json(json!(material.card())))
}

async fn notify(app: &App, material: Material, upload: Upload) -> Result<Json<Value>> {
    if !app.db.claim_notification(material.id).await? {
        let current = app.db.find(material.id).await?.ok_or_else(Error::missing)?;
        if current.telegram_message_id.is_some() {
            return Ok(Json(json!(current.card())));
        }
        return Err(Error::new(
            StatusCode::CONFLICT,
            "Файл уже отправляется. Повтори попытку через минуту.",
        ));
    }
    match app.bot.notify(&material, upload.file.path()).await {
        Ok(message_id) => {
            app.db
                .finish_notification(material.id, Some(message_id))
                .await?;
            Ok(Json(json!(material.card())))
        }
        Err(error) => {
            eprintln!("Telegram proposal {}: {error}", material.id);
            app.db.finish_notification(material.id, None).await?;
            Err(Error::new(
                StatusCode::BAD_GATEWAY,
                "Не удалось отправить файл администратору. Повтори попытку.",
            ))
        }
    }
}

#[derive(Deserialize)]
struct AdminList {
    section: Option<AdminSection>,
}

async fn admin_catalog(
    State(app): State<AppState>,
    Query(input): Query<AdminList>,
    headers: HeaderMap,
) -> Result<impl IntoResponse> {
    app.admin(&headers).await?;
    let materials = app.db.admin_catalog(input.section).await?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!(
            materials.iter().map(Material::card).collect::<Vec<_>>()
        )),
    ))
}

async fn admin_material(
    State(app): State<AppState>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    app.admin(&headers).await?;
    let material = find_visible(&app, id, true).await?;
    Ok(Json(
        json!({"file": material.card(), "sender": material.sender_name}),
    ))
}

#[derive(Deserialize)]
struct Publication {
    published: bool,
}

async fn set_published(
    State(app): State<AppState>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    Json(input): Json<Publication>,
) -> Result<Json<Value>> {
    app.admin(&headers).await?;
    let material = app.db.set_published(id, input.published).await?;
    Ok(Json(json!(material.card())))
}

async fn delete_material(
    State(app): State<AppState>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    app.admin(&headers).await?;
    app.db.delete_from_catalog(id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct LinkRequest {
    #[serde(default)]
    admin: bool,
}

#[derive(Deserialize)]
struct PreviewRequest {
    #[serde(default)]
    admin: bool,
    page: Option<u8>,
}

async fn document_preview(
    State(app): State<AppState>,
    Path(id): Path<Uuid>,
    Query(input): Query<PreviewRequest>,
    headers: HeaderMap,
) -> Result<Response> {
    if input.admin {
        app.admin(&headers).await?;
    } else {
        app.auth.user(&headers)?;
    }
    let file = find_visible(&app, id, input.admin).await?;
    let fragment = app.previews.get(&app.storage, &file, input.page).await?;
    Ok((
        [
            (header::CONTENT_TYPE, fragment.media_type),
            (header::CACHE_CONTROL, "private, no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        fragment.body,
    )
        .into_response())
}

async fn download_link(
    State(app): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<LinkRequest>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    let issuer = if query.admin {
        let id = app.admin(&headers).await?.id;
        (!app.auth.is_owner(id)).then_some(id)
    } else {
        app.auth.user(&headers)?;
        None
    };
    let material = find_visible(&app, id, query.admin).await?;
    let (expires, sig) = app.auth.sign_download(id, query.admin, issuer);
    let mut url = app
        .base
        .join(&format!(
            "/download/{id}?expires={expires}&admin={}&sig={sig}",
            query.admin
        ))
        .map_err(|error| Error::internal("download URL", error))?;
    if let Some(issuer) = issuer {
        url.query_pairs_mut()
            .append_pair("issuer", &issuer.to_string());
    }
    Ok(Json(
        json!({"url": url.as_str(), "filename": material.filename}),
    ))
}

#[derive(Deserialize)]
struct DownloadQuery {
    expires: u64,
    admin: bool,
    sig: String,
    issuer: Option<i64>,
}

async fn download(
    State(app): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<DownloadQuery>,
    headers: HeaderMap,
) -> Result<Response> {
    if !app
        .auth
        .verify_download(id, query.expires, query.admin, query.issuer, &query.sig)
    {
        return Err(Error::missing());
    }
    if let Some(issuer) = query.issuer
        && !app.is_admin(issuer).await?
    {
        return Err(Error::missing());
    }
    let material = find_visible(&app, id, query.admin).await?;
    let range = headers
        .get(header::RANGE)
        .and_then(|range| range.to_str().ok());
    serve_file(&app, material, true, range).await
}

async fn read_text(
    State(app): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<LinkRequest>,
    headers: HeaderMap,
) -> Result<Response> {
    if query.admin {
        app.admin(&headers).await?;
    } else {
        app.auth.user(&headers)?;
    }
    let material = find_visible(&app, id, query.admin).await?;
    if material.format != "TXT" {
        return Err(Error::missing());
    }
    serve_file(&app, material, false, None).await
}

async fn read_note(
    State(app): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<LinkRequest>,
    headers: HeaderMap,
) -> Result<Response> {
    if query.admin {
        app.admin(&headers).await?;
    } else {
        app.auth.user(&headers)?;
    }
    let note = find_visible(&app, id, query.admin)
        .await?
        .note
        .ok_or_else(Error::missing)?;
    Ok(([(header::CACHE_CONTROL, "private, no-store")], note).into_response())
}

async fn read_document(
    State(app): State<AppState>,
    Path(id): Path<Uuid>,
    Query(input): Query<LinkRequest>,
    headers: HeaderMap,
) -> Result<Response> {
    if input.admin {
        app.admin(&headers).await?;
    } else {
        app.auth.user(&headers)?;
    }
    let file = find_visible(&app, id, input.admin).await?;
    let range = headers
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());
    if file.format == "PDF" {
        return serve_file(&app, file, false, range).await;
    }
    let stored = app.documents.get(&app.storage, &file, range).await?;
    stored_file_response(stored, "PDF", None)
}

async fn find_visible(app: &App, id: Uuid, privileged: bool) -> Result<Material> {
    app.db
        .find(id)
        .await?
        .filter(|material| !material.deleted && (privileged || material.published))
        .ok_or_else(Error::missing)
}

async fn serve_file(
    app: &App,
    material: Material,
    attachment: bool,
    range: Option<&str>,
) -> Result<Response> {
    let stored = app.storage.get(&material.object_key, range).await?;
    stored_file_response(
        stored,
        &material.format,
        attachment.then_some(material.filename.as_str()),
    )
}

fn stored_file_response(
    stored: reqwest::Response,
    format: &str,
    filename: Option<&str>,
) -> Result<Response> {
    let mut response = Response::builder()
        .status(stored.status())
        .header(header::CONTENT_TYPE, media_type(format))
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(
            header::HeaderName::from_static("x-content-type-options"),
            "nosniff",
        );
    for key in [
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        if let Some(value) = stored.headers().get(&key) {
            response = response.header(key, value);
        }
    }
    if let Some(filename) = filename {
        let fallback = format!("material.{}", format.to_ascii_lowercase());
        let filename = utf8_percent_encode(filename, NON_ALPHANUMERIC);
        let disposition =
            format!("attachment; filename=\"{fallback}\"; filename*=UTF-8''{filename}");
        response = response
            .header(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_str(&disposition)
                    .map_err(|error| Error::internal("download filename", error))?,
            )
            .header(
                header::ACCESS_CONTROL_ALLOW_ORIGIN,
                "https://web.telegram.org",
            )
            .header(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                "Content-Disposition, Content-Length, Content-Range",
            );
    }
    response
        .body(Body::from_stream(stored.bytes_stream()))
        .map_err(|error| Error::internal("download response", error))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::to_bytes, http::Request};
    use tower::ServiceExt;

    const TOKEN: &str = "123:example";

    fn test_routes(web: PathBuf) -> Router {
        let base = Url::parse("https://mini.example.org/").unwrap();
        let client = reqwest::Client::new();
        routes(Arc::new(App {
            auth: Auth::new(TOKEN, 42),
            bot: Bot::new(client.clone(), TOKEN.into(), 42, base.clone()),
            db: Db::new("host=/nonexistent".into()).unwrap(),
            storage: Storage::new(
                client,
                base.clone(),
                "example".into(),
                "access".into(),
                "secret".into(),
            )
            .unwrap(),
            base,
            bot_url: "https://t.me/example_bot".into(),
            uploads: Semaphore::new(1),
            previews: Previews::default(),
            documents: Documents::default(),
            web,
        }))
    }

    #[tokio::test]
    async fn serves_the_next_static_export() {
        let web = tempfile::tempdir().unwrap();
        let chunks = web.path().join("_next/static/chunks");
        std::fs::create_dir_all(&chunks).unwrap();
        let assets = web.path().join("assets");
        std::fs::create_dir(&assets).unwrap();
        let html = "<script src='/_next/static/chunks/app-abc.js'></script>";
        let js = "console.log('Next App');";
        std::fs::write(web.path().join("index.html"), html).unwrap();
        std::fs::write(chunks.join("app-abc.js"), js).unwrap();
        for (name, body) in [
            ("dstu-emblem.png", "emblem"),
            ("books-regular.svg", "<svg/>"),
            ("golos-text-cyrillic.woff2", "font"),
        ] {
            std::fs::write(assets.join(name), body).unwrap();
        }
        let app = test_routes(web.path().into());

        for (path, media_type, contents) in [
            ("/", "text/html; charset=utf-8", html),
            (
                "/_next/static/chunks/app-abc.js",
                "text/javascript; charset=utf-8",
                js,
            ),
            ("/assets/dstu-emblem.png", "image/png", "emblem"),
            ("/assets/books-regular.svg", "image/svg+xml", "<svg/>"),
            ("/assets/golos-text-cyrillic.woff2", "font/woff2", "font"),
        ] {
            let request = Request::get(path).body(Body::empty()).unwrap();
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()[header::CONTENT_TYPE], media_type);
            assert_eq!(
                to_bytes(response.into_body(), 1024).await.unwrap(),
                contents
            );
        }
        let invalid = Request::get("/assets/..%2Findex.html")
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.oneshot(invalid).await.unwrap().status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn private_routes_require_auth_and_admin_management_requires_owner() {
        let api = test_routes(PathBuf::from("web/out"));
        for path in [
            "/api/materials",
            "/api/admin/materials",
            "/api/admin/members",
        ] {
            let request = Request::get(path).body(Body::empty()).unwrap();
            assert_eq!(
                api.clone().oneshot(request).await.unwrap().status(),
                StatusCode::UNAUTHORIZED
            );
        }

        let student = r#"{"id":63,"first_name":"Студент"}"#;
        let seconds = time::OffsetDateTime::now_utc().unix_timestamp().to_string();
        let data = format!("auth_date={seconds}\nuser={student}");
        let key = auth::mac(b"WebAppData", TOKEN.as_bytes());
        let hash = auth::hex(&auth::mac(&key, data.as_bytes()));
        let signed = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("auth_date", &seconds)
            .append_pair("user", student)
            .append_pair("hash", &hash)
            .finish();
        let header = format!("tma {signed}");
        let id = Uuid::new_v4();
        let requests = [
            Request::get("/api/admin/members")
                .body(Body::empty())
                .unwrap(),
            Request::put("/api/admin/members/99")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"enabled":false}"#))
                .unwrap(),
        ];
        for mut request in requests {
            request
                .headers_mut()
                .insert(header::AUTHORIZATION, header.parse().unwrap());
            assert_eq!(
                api.clone().oneshot(request).await.unwrap().status(),
                StatusCode::FORBIDDEN
            );
        }
        let request = Request::get(format!(
            "/download/{id}?expires=9999999999&admin=true&sig=invalid"
        ))
        .body(Body::empty())
        .unwrap();
        assert_eq!(
            api.oneshot(request).await.unwrap().status(),
            StatusCode::NOT_FOUND
        );
    }
}

#[cfg(test)]
mod integration_tests;
