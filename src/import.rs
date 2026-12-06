use std::{error::Error, path::Path};

use axum::{body::Body, http::HeaderMap};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use sha2::{Digest, Sha256};
use tokio::fs;
use tokio_util::io::ReaderStream;
use uuid::Builder;

use crate::{
    db::{Db, Material},
    files,
    storage::Storage,
    valid_topic,
};

pub async fn run(
    db: &Db,
    storage: &Storage,
    owner: i64,
    manifest: &Path,
) -> Result<usize, Box<dyn Error>> {
    let manifest = fs::canonicalize(manifest).await?;
    let root = manifest.parent().ok_or("Нет папки импорта.")?;
    let input = fs::read_to_string(&manifest).await?;
    let (mut added, mut existing, mut failed) = (0, 0, 0);
    for (index, line) in input
        .lines()
        .enumerate()
        .filter(|(_, line)| !line.trim().is_empty())
    {
        match import_file(db, storage, owner, root, line).await {
            Ok(true) => {
                added += 1;
                println!("Добавлен: {line}");
            }
            Ok(false) => existing += 1,
            Err(error) => {
                failed += 1;
                eprintln!("Строка {} ({line}): {error}", index + 1);
            }
        }
    }
    println!("Добавлено: {added}. Уже в каталоге: {existing}. Пропущено: {failed}.");
    Ok(failed)
}

async fn import_file(
    db: &Db,
    storage: &Storage,
    owner: i64,
    root: &Path,
    line: &str,
) -> Result<bool, Box<dyn Error>> {
    let fields = line.split('\t').collect::<Vec<_>>();
    let [subject_id, topic, relative, rest @ ..] = fields.as_slice() else {
        return Err("Ожидаются предмет, тема и путь к файлу через табуляцию.".into());
    };
    let topic = topic.trim();
    if !valid_topic(topic) || rest.len() > 1 {
        return Err("Неверная тема или лишний столбец.".into());
    }
    let relative = Path::new(relative);
    let source = fs::canonicalize(root.join(relative)).await?;
    let metadata = fs::metadata(&source).await?;
    if !source.starts_with(root) || !metadata.is_file() || relative.is_absolute() {
        return Err("Путь должен указывать на обычный файл внутри папки импорта.".into());
    }
    let filename = rest
        .first()
        .copied()
        .or_else(|| relative.file_name()?.to_str())
        .ok_or("Нет имени файла.")?;
    let subject = db
        .subject_title(subject_id.to_string())
        .await?
        .ok_or("Неизвестный предмет.")?;
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-file-name",
        utf8_percent_encode(filename, NON_ALPHANUMERIC)
            .to_string()
            .parse()?,
    );
    headers.insert("content-length", metadata.len().to_string().parse()?);
    let file = fs::File::open(source).await?;
    let upload = files::receive(&headers, Body::from_stream(ReaderStream::new(file))).await?;

    let mut digest = Sha256::new();
    for field in [subject_id, topic, &upload.name, &upload.sha256] {
        digest.update(field.as_bytes());
        digest.update([0]);
    }
    let id = Builder::from_custom_bytes(digest.finalize()[..16].try_into()?).into_uuid();
    if db.find(id).await?.is_some() {
        return Ok(false);
    }
    let object_key = format!("import/{id}/{}", upload.sha256);
    storage
        .put(&object_key, upload.file.path(), upload.size, &upload.sha256)
        .await?;
    db.insert(Material {
        id,
        owner_id: owner,
        sender_name: "Импорт материалов".into(),
        sender_username: None,
        subject_id: subject_id.to_string(),
        topic_title: topic.into(),
        subject,
        filename: upload.name,
        note: None,
        format: upload.format.into(),
        size: upload.size,
        sha256: upload.sha256,
        object_key,
        proposal: false,
        published: true,
        ever_published: Some(true),
        telegram_message_id: None,
        deleted: false,
    })
    .await?;
    Ok(true)
}
