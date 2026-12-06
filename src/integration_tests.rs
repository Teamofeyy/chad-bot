use std::{io::Write, sync::Mutex};

use axum::{
    body::{Bytes, to_bytes},
    http::Request,
};
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use tower::ServiceExt;

use super::*;

const TOKEN: &str = "123:example";
const TEXT: &str = "Командная работа\n\nЗаметки к лекции";
const NOTE: &str = "Первый абзац 📝\n\nВторой абзац.";

fn telegram_header(id: i64) -> String {
    let user = json!({"id": id, "first_name": "Анна"}).to_string();
    let seconds = time::OffsetDateTime::now_utc().unix_timestamp().to_string();
    let key = auth::mac(b"WebAppData", TOKEN.as_bytes());
    let hash = auth::hex(&auth::mac(
        &key,
        format!("auth_date={seconds}\nuser={user}").as_bytes(),
    ));
    let signed = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("auth_date", &seconds)
        .append_pair("user", &user)
        .append_pair("hash", &hash)
        .finish();
    format!("tma {signed}")
}

async fn response_json(response: Response) -> Value {
    let status = response.status();
    let body = to_bytes(response.into_body(), 1_000_000).await.unwrap();
    assert!(
        status.is_success(),
        "{status}: {}",
        String::from_utf8_lossy(&body)
    );
    serde_json::from_slice(&body).unwrap()
}

async fn request(app: &Router, request: axum::http::request::Builder, body: Body) -> Response {
    app.clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap()
}

async fn proposal(app: &Router, id: Uuid, student: &str, filename: &str, input: Body) -> Response {
    request(
        app,
        Request::post("/api/proposals?subject=teamwork&topic=Integration+topic")
            .header(header::AUTHORIZATION, student)
            .header("x-file-name", filename)
            .header("idempotency-key", id.to_string()),
        input,
    )
    .await
}

async fn set_publication(app: &Router, id: Uuid, admin: &str, published: bool) -> Value {
    response_json(
        request(
            app,
            Request::put(format!("/api/admin/materials/{id}"))
                .header(header::AUTHORIZATION, admin)
                .header(header::CONTENT_TYPE, "application/json"),
            Body::from(json!({"published": published}).to_string()),
        )
        .await,
    )
    .await
}

async fn check_pdf_preview(api: &Router, student: &str, admin: &str) {
    let id = Uuid::new_v4();
    response_json(
        request(
            api,
            Request::post("/api/materials?subject=teamwork&topic=Preview")
                .header(header::AUTHORIZATION, admin)
                .header("idempotency-key", id.to_string())
                .header("x-file-name", "lecture.pdf"),
            Body::from(Bytes::from_static(include_bytes!(
                "../web/public/demo/lecture.pdf"
            ))),
        )
        .await,
    )
    .await;
    let mut pages = Vec::new();
    for page in [1, 2] {
        let result = request(
            api,
            Request::get(format!("/api/materials/{id}/preview?page={page}"))
                .header(header::AUTHORIZATION, student),
            Body::empty(),
        )
        .await;
        assert_eq!(result.status(), StatusCode::OK);
        assert_eq!(result.headers()[header::CONTENT_TYPE], "image/jpeg");
        let jpeg = to_bytes(result.into_body(), 50_000).await.unwrap();
        assert!(jpeg.starts_with(&[0xff, 0xd8]));
        pages.push(jpeg);
    }
    assert_ne!(pages[0], pages[1]);
    let response = request(
        api,
        Request::get(format!("/api/materials/{id}/document"))
            .header(header::AUTHORIZATION, student)
            .header(header::RANGE, "bytes=0-4"),
        Body::empty(),
    )
    .await;
    assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(to_bytes(response.into_body(), 5).await.unwrap(), "%PDF-");
}

async fn check_office_reader(app: &AppState, api: &Router, student: &str, admin: &str) {
    for (name, contents) in [
        (
            "exercises.docx",
            include_bytes!("../web/public/demo/exercises.docx").as_slice(),
        ),
        (
            "slides.pptx",
            include_bytes!("../web/public/demo/slides.pptx").as_slice(),
        ),
    ] {
        let id = Uuid::new_v4();
        response_json(
            request(
                api,
                Request::post("/api/materials?subject=teamwork&topic=Reader")
                    .header(header::AUTHORIZATION, admin)
                    .header("idempotency-key", id.to_string())
                    .header("x-file-name", name),
                Body::from(Bytes::from_static(contents)),
            )
            .await,
        )
        .await;
        let url = format!("/api/materials/{id}/document");
        let cold = std::time::Instant::now();
        let document = request(
            api,
            Request::get(&url).header(header::AUTHORIZATION, student),
            Body::empty(),
        )
        .await;
        assert_eq!(document.status(), StatusCode::OK, "{name}");
        assert_eq!(document.headers()[header::CONTENT_TYPE], "application/pdf");
        assert_eq!(document.headers()[header::ACCEPT_RANGES], "bytes");
        let document = to_bytes(document.into_body(), 500_000).await.unwrap();
        assert!(document.starts_with(b"%PDF-"));
        let cold = cold.elapsed();
        let material = app.db.find(id).await.unwrap().unwrap();
        let key = format!("document-pdf-v1/{id}/{}", material.sha256);
        assert!(app.storage.exists(&key).await.unwrap());
        let warm = std::time::Instant::now();
        let range = request(
            api,
            Request::get(&url)
                .header(header::AUTHORIZATION, student)
                .header(header::RANGE, "bytes=-12"),
            Body::empty(),
        )
        .await;
        assert_eq!(range.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            to_bytes(range.into_body(), 12).await.unwrap(),
            document.slice(document.len() - 12..)
        );
        eprintln!("{name}: cold {cold:?}, prepared range {:?}", warm.elapsed());
        set_publication(api, id, admin, false).await;
        assert_eq!(
            request(
                api,
                Request::get(&url).header(header::AUTHORIZATION, student),
                Body::empty()
            )
            .await
            .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            request(
                api,
                Request::get(format!("{url}?admin=true")).header(header::AUTHORIZATION, admin),
                Body::empty()
            )
            .await
            .status(),
            StatusCode::OK
        );
    }
}

async fn check_admin_roles(api: &Router, owner: &str, delegate: &str, file: Uuid) {
    let profile = |user: &str| Request::get("/api/me").header(header::AUTHORIZATION, user);
    let moderation = Request::get("/api/admin/materials").header(header::AUTHORIZATION, delegate);
    assert_eq!(
        request(api, moderation, Body::empty()).await.status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        response_json(request(api, profile(delegate), Body::empty()).await).await,
        json!({"isAdmin": false, "canManageAdmins": false})
    );

    for (actor, target, enabled, expected) in [
        (delegate, 100, true, StatusCode::FORBIDDEN),
        (owner, 42, false, StatusCode::BAD_REQUEST),
        (owner, 0, true, StatusCode::BAD_REQUEST),
        (owner, 101, true, StatusCode::NO_CONTENT),
        (owner, 101, true, StatusCode::NO_CONTENT),
        (delegate, 101, false, StatusCode::FORBIDDEN),
        (delegate, 100, true, StatusCode::FORBIDDEN),
    ] {
        let change = Request::put(format!("/api/admin/members/{target}"))
            .header(header::AUTHORIZATION, actor)
            .header(header::CONTENT_TYPE, "application/json");
        let body = Body::from(json!({"enabled": enabled}).to_string());
        assert_eq!(request(api, change, body).await.status(), expected);
    }
    assert_eq!(
        response_json(request(api, profile(delegate), Body::empty()).await).await,
        json!({"isAdmin": true, "canManageAdmins": false})
    );
    let members = Request::get("/api/admin/members").header(header::AUTHORIZATION, owner);
    assert_eq!(
        response_json(request(api, members, Body::empty()).await).await,
        json!({"owner": "42", "members": ["101"]})
    );
    let published = set_publication(api, file, delegate, true).await;
    assert_eq!(published["published"], true);
    assert_eq!(published["ever_published"], true);
    let hidden = set_publication(api, file, delegate, false).await;
    assert_eq!(hidden["published"], false);
    assert_eq!(hidden["ever_published"], true);

    let admin_text = || {
        Request::get(format!("/api/materials/{file}/text?admin=true"))
            .header(header::AUTHORIZATION, delegate)
    };
    let text = request(api, admin_text(), Body::empty()).await;
    assert_eq!(text.status(), StatusCode::OK);
    assert_eq!(to_bytes(text.into_body(), 1000).await.unwrap(), TEXT);

    let link = Request::put(format!("/api/materials/{file}/link?admin=true"))
        .header(header::AUTHORIZATION, delegate);
    let link = response_json(request(api, link, Body::empty()).await).await;
    let url = Url::parse(link["url"].as_str().unwrap()).unwrap();
    let download = || Request::get(&url[url::Position::BeforePath..]);
    assert_eq!(
        request(api, download(), Body::empty()).await.status(),
        StatusCode::OK
    );

    let revoke = Request::put("/api/admin/members/101")
        .header(header::AUTHORIZATION, owner)
        .header(header::CONTENT_TYPE, "application/json");
    assert_eq!(
        request(api, revoke, Body::from(r#"{"enabled":false}"#))
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        response_json(request(api, profile(delegate), Body::empty()).await).await,
        json!({"isAdmin": false, "canManageAdmins": false})
    );
    assert_eq!(
        request(api, download(), Body::empty()).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(api, admin_text(), Body::empty()).await.status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
#[ignore = "requires disposable PostgreSQL and RustFS services"]
async fn proposal_delivery_publication_and_download() {
    let client = reqwest::Client::new();
    let db = Db::new(required("DATABASE_URL").unwrap()).unwrap();
    db.migrate().await.unwrap();
    let storage = Storage::new(
        client.clone(),
        Url::parse(&required("RUSTFS_ENDPOINT").unwrap()).unwrap(),
        required("RUSTFS_BUCKET").unwrap(),
        required("RUSTFS_ACCESS_KEY").unwrap(),
        required("RUSTFS_SECRET_KEY").unwrap(),
    )
    .unwrap();
    storage.prepare().await.unwrap();

    let fixtures = tempfile::tempdir().unwrap();
    let manifest = fixtures.path().join("catalog.tsv");
    let import_topic = Uuid::new_v4().to_string();
    for (name, body) in [
        ("first.txt", "Первая лекция"),
        ("bad.pptx", "Повреждённая презентация"),
        ("last.txt", "Последняя лекция"),
    ] {
        std::fs::write(fixtures.path().join(name), body).unwrap();
    }
    std::fs::write(
        &manifest,
        format!("ancient\t{import_topic}\tfirst.txt\nancient\t{import_topic}\tbad.pptx\nancient\t{import_topic}\tlast.txt\tЛекция.txt\n"),
    )
    .unwrap();
    for _ in 0..2 {
        assert_eq!(import::run(&db, &storage, 42, &manifest).await.unwrap(), 1);
    }
    let imported: Vec<_> = db
        .catalog(false)
        .await
        .unwrap()
        .into_iter()
        .filter(|file| file.topic_title == import_topic)
        .collect();
    assert_eq!(imported.len(), 2);
    for (name, text) in [
        ("first.txt", "Первая лекция"),
        ("Лекция.txt", "Последняя лекция"),
    ] {
        let file = imported.iter().find(|file| file.filename == name).unwrap();
        assert_eq!(
            storage
                .get(&file.object_key, None)
                .await
                .unwrap()
                .text()
                .await
                .unwrap(),
            text
        );
    }

    let calls = Arc::new(Mutex::new(Vec::new()));
    let mock = Router::new().route(
        "/bot123:example/{method}",
        post({
            let calls = calls.clone();
            move |Path(method): Path<String>, body: Bytes| async move {
                calls.lock().unwrap().push((method, body));
                Json(json!({"ok": true, "result": {"message_id": 127}}))
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let test_api = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async { axum::serve(listener, mock).await.unwrap() });
    let base = Url::parse("https://mini.example.org/").unwrap();
    let mut bot = Bot::new(client, TOKEN.into(), 42, base.clone());
    bot.test_api = Some(test_api);
    let app = Arc::new(App {
        auth: Auth::new(TOKEN, 42),
        bot,
        db,
        storage,
        base,
        bot_url: "https://t.me/fixture_bot".into(),
        uploads: Semaphore::new(1),
        previews: Previews::default(),
        documents: Documents::default(),
        web: PathBuf::from("web/out"),
    });
    let api = routes(app.clone());
    let student = telegram_header(100);
    let other_student = telegram_header(101);
    let admin = telegram_header(42);
    let id = Uuid::new_v4();
    let filename = "%D0%9B%D0%B5%D0%BA%D1%86%D0%B8%D1%8F.txt";
    for _ in 0..2 {
        let body = format!(
            "--fixture\r\nContent-Disposition: form-data; name=\"text\"; filename=\"text.txt\"\r\n\r\n{NOTE}\r\n\
             --fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"lecture.txt\"\r\n\r\n{TEXT}\r\n--fixture--\r\n"
        );
        let data = response_json(
            request(
                &api,
                Request::post("/api/proposals?subject=teamwork&topic=Integration+topic")
                    .header(header::AUTHORIZATION, &student)
                    .header(
                        header::CONTENT_TYPE,
                        "multipart/form-data; boundary=fixture",
                    )
                    .header("x-file-name", filename)
                    .header("idempotency-key", id.to_string()),
                Body::from(body),
            )
            .await,
        )
        .await;
        assert_eq!(data["id"], id.to_string());
        assert_eq!(data["published"], false);
        assert_eq!(data["ever_published"], false);
        assert_eq!(data["has_note"], true);
    }
    assert_eq!(
        proposal(&api, id, &student, filename, Body::from(TEXT))
            .await
            .status(),
        StatusCode::CONFLICT
    );
    let note_url = format!("/api/materials/{id}/note");
    let note_request = |actor: &str, query: &str| {
        Request::get(format!("{note_url}{query}")).header(header::AUTHORIZATION, actor)
    };
    assert_eq!(
        request(&api, note_request(&student, ""), Body::empty())
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(&api, note_request(&student, "?admin=true"), Body::empty())
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let note = request(&api, note_request(&admin, "?admin=true"), Body::empty()).await;
    assert_eq!(note.status(), StatusCode::OK);
    assert_eq!(to_bytes(note.into_body(), 1000).await.unwrap(), NOTE);
    let queue = response_json(
        request(
            &api,
            Request::get("/api/admin/materials?section=queue")
                .header(header::AUTHORIZATION, &admin),
            Body::empty(),
        )
        .await,
    )
    .await;
    assert!(
        queue
            .as_array()
            .unwrap()
            .iter()
            .any(|file| file["id"] == id.to_string() && file["origin"] == "proposal")
    );
    assert!(
        queue
            .as_array()
            .unwrap()
            .iter()
            .all(|file| file["origin"] == "proposal" && file["ever_published"] == false)
    );
    let managed = response_json(
        request(
            &api,
            Request::get("/api/admin/materials?section=catalog")
                .header(header::AUTHORIZATION, &admin),
            Body::empty(),
        )
        .await,
    )
    .await;
    assert!(
        !managed
            .as_array()
            .unwrap()
            .iter()
            .any(|file| file["id"] == id.to_string())
    );
    assert!(
        managed
            .as_array()
            .unwrap()
            .iter()
            .any(|file| file["id"] == imported[0].id.to_string() && file["origin"] == "import")
    );
    assert_eq!(
        request(
            &api,
            Request::delete(format!("/api/admin/materials/{id}"))
                .header(header::AUTHORIZATION, &admin),
            Body::empty()
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    {
        let calls = calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "sendDocument");
        let upload = String::from_utf8_lossy(&calls[0].1);
        assert!(upload.contains("name=\"chat_id\"\r\n\r\n42\r\n"));
        assert!(upload.contains(TEXT));
        assert!(upload.contains("Текст материала доступен в заявке."));
        assert!(upload.contains(&format!("proposal={id}")));
    }
    check_admin_roles(&api, &admin, &other_student, id).await;
    let url = format!("/api/materials/{id}/link");
    for owner in [&student, &other_student] {
        assert_eq!(
            request(
                &api,
                Request::put(&url).header(header::AUTHORIZATION, owner),
                Body::empty()
            )
            .await
            .status(),
            StatusCode::NOT_FOUND
        );
    }
    for _ in 0..2 {
        let data = set_publication(&api, id, &admin, true).await;
        assert_eq!(data["id"], id.to_string());
        assert_eq!(data["published"], true);
        assert_eq!(data["ever_published"], true);
    }
    let catalog = response_json(
        request(
            &api,
            Request::get("/api/materials").header(header::AUTHORIZATION, &other_student),
            Body::empty(),
        )
        .await,
    )
    .await;
    assert_eq!(
        catalog
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["id"] == id.to_string())
            .count(),
        1
    );
    let reader = request(
        &api,
        Request::get(format!("/api/materials/{id}/text")).header(header::AUTHORIZATION, &student),
        Body::empty(),
    )
    .await;
    assert_eq!(reader.status(), StatusCode::OK);
    assert_eq!(to_bytes(reader.into_body(), 1000).await.unwrap(), TEXT);
    let note = request(&api, note_request(&student, ""), Body::empty()).await;
    assert_eq!(note.status(), StatusCode::OK);
    assert_eq!(to_bytes(note.into_body(), 1000).await.unwrap(), NOTE);
    let link = response_json(
        request(
            &api,
            Request::put(&url).header(header::AUTHORIZATION, &other_student),
            Body::empty(),
        )
        .await,
    )
    .await;
    let download = Url::parse(link["url"].as_str().unwrap()).unwrap();
    let relative = &download[url::Position::BeforePath..];
    let response = request(
        &api,
        Request::get(relative).header(header::RANGE, "bytes=0-5"),
        Body::empty(),
    )
    .await;
    assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        to_bytes(response.into_body(), 1000).await.unwrap(),
        &TEXT.as_bytes()[..6]
    );
    set_publication(&api, id, &admin, false).await;
    assert_eq!(
        request(&api, note_request(&student, ""), Body::empty())
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(&api, Request::get(relative), Body::empty())
            .await
            .status(),
        StatusCode::NOT_FOUND
    );

    let mut package = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for part in ["[Content_Types].xml", "_rels/.rels", "word/document.xml"] {
        package
            .start_file(part, zip::write::SimpleFileOptions::default())
            .unwrap();
        let xml = if part == "word/document.xml" {
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
                <w:p><w:r><w:t>Начало &amp; текст</w:t></w:r></w:p>
                <w:p><w:r><w:t>Второй абзац</w:t></w:r></w:p>
            </w:body></w:document>"#
        } else {
            "<fixture/>"
        };
        package.write_all(xml.as_bytes()).unwrap();
    }
    let docx = Bytes::from(package.finish().unwrap().into_inner());
    assert_eq!(
        proposal(
            &api,
            Uuid::new_v4(),
            &student,
            "wrong.pptx",
            Body::from(docx.clone())
        )
        .await
        .status(),
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );

    let direct = Uuid::new_v4();
    let uploaded = response_json(
        request(
            &api,
            Request::post("/api/materials?subject=teamwork&topic=Admin+topic")
                .header(header::AUTHORIZATION, &admin)
                .header("x-file-name", "practice.DOCX")
                .header("idempotency-key", direct.to_string()),
            Body::from(docx.clone()),
        )
        .await,
    )
    .await;
    assert_eq!(uploaded["published"], true);
    assert_eq!(uploaded["ever_published"], true);
    assert_eq!(uploaded["format"], "DOCX");
    assert_eq!(uploaded["origin"], "manual");
    assert_eq!(uploaded["preview"], true);
    let docx_preview = request(
        &api,
        Request::get(format!("/api/materials/{direct}/preview"))
            .header(header::AUTHORIZATION, &student),
        Body::empty(),
    )
    .await;
    assert_eq!(docx_preview.status(), StatusCode::OK);
    assert_eq!(
        docx_preview.headers()[header::CONTENT_TYPE],
        "text/plain; charset=utf-8"
    );
    assert_eq!(
        to_bytes(docx_preview.into_body(), 6_010).await.unwrap(),
        "Начало & текст\n\nВторой абзац"
    );
    check_pdf_preview(&api, &student, &admin).await;
    check_office_reader(&app, &api, &student, &admin).await;
    let link = response_json(
        request(
            &api,
            Request::put(format!("/api/materials/{direct}/link"))
                .header(header::AUTHORIZATION, &student),
            Body::empty(),
        )
        .await,
    )
    .await;
    assert_eq!(link["filename"], "practice.DOCX");
    let download = Url::parse(link["url"].as_str().unwrap()).unwrap();
    let response = request(
        &api,
        Request::get(&download[url::Position::BeforePath..]),
        Body::empty(),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );
    assert_eq!(
        to_bytes(response.into_body(), docx.len()).await.unwrap(),
        docx
    );
    set_publication(&api, direct, &admin, false).await;
    for (actor, params, expected) in [
        (&student, "", StatusCode::NOT_FOUND),
        (&student, "?admin=true", StatusCode::FORBIDDEN),
        (&admin, "?admin=true", StatusCode::OK),
    ] {
        assert_eq!(
            request(
                &api,
                Request::get(format!("/api/materials/{direct}/preview{params}"))
                    .header(header::AUTHORIZATION, actor),
                Body::empty()
            )
            .await
            .status(),
            expected
        );
    }
    let admin_list = request(
        &api,
        Request::get("/api/admin/materials").header(header::AUTHORIZATION, &admin),
        Body::empty(),
    )
    .await;
    assert_eq!(admin_list.headers()[header::CACHE_CONTROL], "no-store");
    let admin_list = response_json(admin_list).await;
    let student_list = response_json(
        request(
            &api,
            Request::get("/api/materials").header(header::AUTHORIZATION, &student),
            Body::empty(),
        )
        .await,
    )
    .await;
    for hidden in [id, direct].map(|id| id.to_string()) {
        assert!(admin_list.as_array().unwrap().iter().any(|item| {
            item["id"] == hidden && item["published"] == false && item["ever_published"] == true
        }));
        assert!(
            !student_list
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["id"] == hidden)
        );
    }
    assert_eq!(
        set_publication(&api, direct, &admin, true).await["published"],
        true
    );
    let remove = |actor: &str| {
        Request::delete(format!("/api/admin/materials/{direct}"))
            .header(header::AUTHORIZATION, actor)
    };
    assert_eq!(
        request(&api, remove(&student), Body::empty())
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    for _ in 0..2 {
        assert_eq!(
            request(&api, remove(&admin), Body::empty()).await.status(),
            StatusCode::NO_CONTENT
        );
    }
    assert_eq!(
        request(
            &api,
            Request::get(&download[url::Position::BeforePath..]),
            Body::empty()
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(
            &api,
            Request::get(format!("/api/materials/{direct}/preview?admin=true"))
                .header(header::AUTHORIZATION, &admin),
            Body::empty()
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        request(
            &api,
            Request::put(format!("/api/admin/materials/{direct}"))
                .header(header::AUTHORIZATION, &admin)
                .header(header::CONTENT_TYPE, "application/json"),
            Body::from(r#"{"published":true}"#)
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );

    if let Ok(path) = env::var("MVP_TEST_LARGE_FILE") {
        let id = Uuid::new_v4();
        let file = tokio::fs::File::open(&path).await.unwrap();
        let size = file.metadata().await.unwrap().len();
        response_json(
            proposal(
                &api,
                id,
                &student,
                "large.pptx",
                Body::from_stream(ReaderStream::new(file)),
            )
            .await,
        )
        .await;
        {
            let calls = calls.lock().unwrap();
            assert_eq!(calls.len(), 2);
            assert_eq!(calls[1].0, "sendMessage");
            let message: Value = serde_json::from_slice(&calls[1].1).unwrap();
            assert_eq!(message["chat_id"], 42);
            assert_eq!(
                message["reply_markup"]["inline_keyboard"][0][0]["web_app"]["url"],
                format!("https://mini.example.org/?proposal={id}")
            );
        }
        let started = std::time::Instant::now();
        let reader = request(
            &api,
            Request::get(format!("/api/materials/{id}/document?admin=true"))
                .header(header::AUTHORIZATION, &admin)
                .header(header::RANGE, "bytes=0-4"),
            Body::empty(),
        )
        .await;
        assert_eq!(reader.status(), StatusCode::PARTIAL_CONTENT);
        let pdf_size = reader.headers()[header::CONTENT_RANGE]
            .to_str()
            .unwrap()
            .rsplit_once('/')
            .unwrap()
            .1
            .to_owned();
        assert_eq!(to_bytes(reader.into_body(), 5).await.unwrap(), "%PDF-");
        eprintln!(
            "Large PPTX: first range in {:?}, original {size} B, reader PDF {pdf_size} B",
            started.elapsed()
        );

        let link = response_json(
            request(
                &api,
                Request::put(format!("/api/materials/{id}/link?admin=true"))
                    .header(header::AUTHORIZATION, &admin),
                Body::empty(),
            )
            .await,
        )
        .await;
        let download = Url::parse(link["url"].as_str().unwrap()).unwrap();
        let response = request(
            &api,
            Request::get(&download[url::Position::BeforePath..]),
            Body::empty(),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CONTENT_LENGTH], size.to_string());
        let mut contents = response.into_body().into_data_stream();
        let mut digest = Sha256::new();
        while let Some(chunk) = contents.next().await {
            digest.update(chunk.unwrap());
        }
        let mut original = Sha256::new();
        std::io::copy(
            &mut std::io::BufReader::new(std::fs::File::open(path).unwrap()),
            &mut original,
        )
        .unwrap();
        assert_eq!(digest.finalize(), original.finalize());
    }
    server.abort();
}
