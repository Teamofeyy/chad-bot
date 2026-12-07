use std::{
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use axum::{
    body::Body,
    http::{HeaderMap, StatusCode, header},
};
use futures_util::StreamExt;
use percent_encoding::percent_decode_str;
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;
use tokio::io::AsyncWriteExt;

use crate::{
    auth::hex,
    error::{Error, Result},
};

pub const MAX_BYTES: u64 = 150_000_000;
pub const MAX_NOTE_BYTES: u64 = 128 * 1024;
const MAX_MULTIPART_BYTES: u64 = MAX_BYTES + MAX_NOTE_BYTES + 16 * 1024;

pub struct Upload {
    pub name: String,
    pub format: &'static str,
    pub size: u64,
    pub sha256: String,
    pub file: NamedTempFile,
}

fn file_error(status: StatusCode, message: &'static str) -> Error {
    Error::field(status, "file", message)
}

fn bad_format() -> Error {
    file_error(
        StatusCode::UNSUPPORTED_MEDIA_TYPE,
        "Поддерживаются PDF, PPTX, DOCX и TXT.",
    )
}

fn too_large() -> Error {
    file_error(
        StatusCode::PAYLOAD_TOO_LARGE,
        "Файл больше 150 МБ. Выбери файл меньшего размера.",
    )
}

pub fn media_type(format: &str) -> &'static str {
    match format {
        "PDF" => "application/pdf",
        "PPTX" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "DOCX" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        _ => "text/plain; charset=utf-8",
    }
}

pub async fn receive_proposal(headers: &HeaderMap, body: Body) -> Result<(Upload, Option<String>)> {
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if !content_type.starts_with("multipart/form-data") {
        return Ok((receive(headers, body).await?, None));
    }

    fn invalid_form() -> Error {
        Error::new(
            StatusCode::BAD_REQUEST,
            "Не удалось прочитать отправку. Попробуй ещё раз.",
        )
    }

    let boundary = multer::parse_boundary(content_type).map_err(|_| invalid_form())?;
    let limits = multer::SizeLimit::new()
        .whole_stream(MAX_MULTIPART_BYTES)
        .for_field("text", MAX_NOTE_BYTES);
    let constraints = multer::Constraints::new()
        .allowed_fields(vec!["text", "file"])
        .size_limit(limits);
    let mut parts =
        multer::Multipart::with_constraints(body.into_data_stream(), boundary, constraints);
    let text = parts
        .next_field()
        .await
        .map_err(|_| invalid_form())?
        .filter(|field| field.name() == Some("text"))
        .ok_or_else(invalid_form)?;
    let bytes = text.bytes().await.map_err(|error| match error {
        multer::Error::FieldSizeExceeded { .. } => Error::field(
            StatusCode::PAYLOAD_TOO_LARGE,
            "text",
            "Текст больше 128 КБ. Сократи его.",
        ),
        _ => invalid_form(),
    })?;
    let note = std::str::from_utf8(&bytes)
        .ok()
        .filter(|value| !value.trim().is_empty() && !value.contains('\0'))
        .ok_or_else(|| Error::field(StatusCode::BAD_REQUEST, "text", "Проверь текст материала."))?
        .to_owned();

    let file = parts
        .next_field()
        .await
        .map_err(|_| invalid_form())?
        .filter(|field| field.name() == Some("file"))
        .ok_or_else(|| file_error(StatusCode::BAD_REQUEST, "Прикрепи файл."))?;
    let mut file_headers = HeaderMap::new();
    if let Some(name) = headers.get("x-file-name") {
        file_headers.insert("x-file-name", name.clone());
    }
    let upload = receive(&file_headers, Body::from_stream(file)).await?;
    if parts
        .next_field()
        .await
        .map_err(|_| invalid_form())?
        .is_some()
    {
        return Err(invalid_form());
    }
    Ok((upload, Some(note)))
}

pub async fn receive(headers: &HeaderMap, body: Body) -> Result<Upload> {
    let name = headers
        .get("x-file-name")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| percent_decode_str(value).decode_utf8().ok())
        .map(|value| value.into_owned())
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 255
                && !value.contains(['/', '\\'])
                && !value.chars().any(char::is_control)
        })
        .ok_or_else(|| file_error(StatusCode::BAD_REQUEST, "Прикрепи файл."))?;
    let extension = name
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase());
    let format = match extension.as_deref() {
        Some("pdf") => "PDF",
        Some("pptx") => "PPTX",
        Some("docx") => "DOCX",
        Some("txt") => "TXT",
        _ => return Err(bad_format()),
    };
    if headers
        .get("content-length")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .is_some_and(|size| size > MAX_BYTES)
    {
        return Err(too_large());
    }
    let file = NamedTempFile::new().map_err(|error| Error::internal("temporary upload", error))?;
    let mut output = tokio::fs::File::from_std(
        file.reopen()
            .map_err(|error| Error::internal("temporary upload", error))?,
    );
    let mut stream = body.into_data_stream();
    let mut digest = Sha256::new();
    let mut size = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| {
            file_error(
                StatusCode::BAD_REQUEST,
                "Не удалось отправить. Проверь интернет и попробуй ещё раз.",
            )
        })?;
        size += chunk.len() as u64;
        if size > MAX_BYTES {
            return Err(too_large());
        }
        digest.update(&chunk);
        output
            .write_all(&chunk)
            .await
            .map_err(|error| Error::internal("temporary upload", error))?;
    }
    if size == 0 {
        return Err(file_error(StatusCode::BAD_REQUEST, "Прикрепи файл."));
    }
    output
        .flush()
        .await
        .map_err(|error| Error::internal("temporary upload", error))?;
    drop(output);
    let file = tokio::task::spawn_blocking(move || {
        validate(file.path(), format, size)?;
        Ok::<_, Error>(file)
    })
    .await
    .map_err(|error| Error::internal("file validation", error))??;
    Ok(Upload {
        name,
        format,
        size,
        sha256: hex(&digest.finalize()),
        file,
    })
}

fn validate(path: &Path, format: &str, size: u64) -> Result<()> {
    let mut file =
        std::fs::File::open(path).map_err(|error| Error::internal("file validation", error))?;
    let read_error = |error| Error::internal("file validation", error);
    match format {
        "PDF" => {
            let mut magic = [0; 5];
            if file.read(&mut magic).map_err(read_error)? != magic.len() || &magic != b"%PDF-" {
                return Err(bad_format());
            }
            file.seek(SeekFrom::Start(size.saturating_sub(4096)))
                .map_err(read_error)?;
            let mut tail = Vec::new();
            file.read_to_end(&mut tail).map_err(read_error)?;
            if !tail.windows(5).any(|window| window == b"%%EOF") {
                return Err(bad_format());
            }
        }
        "PPTX" | "DOCX" => {
            let mut package = zip::ZipArchive::new(file).map_err(|_| bad_format())?;
            let main_part = if format == "DOCX" {
                "word/document.xml"
            } else {
                "ppt/presentation.xml"
            };
            for name in ["[Content_Types].xml", "_rels/.rels", main_part] {
                if package.by_name(name).map_err(|_| bad_format())?.size() == 0 {
                    return Err(bad_format());
                }
            }
        }
        "TXT" => {
            let invalid_text = || {
                file_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "Сохрани TXT в UTF-8 и попробуй снова.",
                )
            };
            let mut buffer = [0; 64 * 1024];
            let mut remaining = 0;
            loop {
                let read = file.read(&mut buffer[remaining..]).map_err(read_error)?;
                if read == 0 {
                    if remaining != 0 {
                        return Err(invalid_text());
                    }
                    break;
                }
                let length = remaining + read;
                if buffer[..length].contains(&0) {
                    return Err(invalid_text());
                }
                remaining = match std::str::from_utf8(&buffer[..length]) {
                    Ok(_) => 0,
                    Err(error) if error.error_len().is_none() => {
                        buffer.copy_within(error.valid_up_to()..length, 0);
                        length - error.valid_up_to()
                    }
                    Err(_) => return Err(invalid_text()),
                };
            }
        }
        _ => return Err(bad_format()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn accepts_russian_utf8_and_rejects_spoofing_and_size() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-file-name",
            "%D0%9B%D0%B5%D0%BA%D1%86%D0%B8%D1%8F.txt".parse().unwrap(),
        );
        let text = format!("{}Русская лекция\n\nАбзац", "a".repeat(65_535));
        let upload = receive(&headers, Body::from(text.clone())).await.unwrap();
        assert_eq!(upload.name, "Лекция.txt");
        assert_eq!(std::fs::read_to_string(upload.file.path()).unwrap(), text);
        assert!(
            receive(&headers, Body::from(vec![0xd0, 0x20]))
                .await
                .is_err()
        );
        headers.insert("x-file-name", "lecture.pptx".parse().unwrap());
        assert!(receive(&headers, Body::from(text)).await.is_err());
        headers.insert(
            "content-length",
            (MAX_BYTES + 1).to_string().parse().unwrap(),
        );
        assert!(receive(&headers, Body::empty()).await.is_err());
    }

    #[tokio::test]
    async fn streams_original_presentation_if_available() {
        let path = Path::new("materials/Лекции-история-россии/Лекция 4_1 семестр.pptx");
        if let Ok(info) = path.metadata() {
            assert!(info.len() > 125_000_000 && info.len() < MAX_BYTES);
            let mut headers = HeaderMap::new();
            headers.insert("x-file-name", "lecture.pptx".parse().unwrap());
            let input = tokio::fs::File::open(path).await.unwrap();
            let upload = receive(
                &headers,
                Body::from_stream(tokio_util::io::ReaderStream::new(input)),
            )
            .await
            .unwrap();
            assert_eq!(upload.size, info.len());
            let original = std::fs::File::open(path).unwrap();
            let mut digest = Sha256::new();
            std::io::copy(&mut std::io::BufReader::new(original), &mut digest).unwrap();
            assert_eq!(upload.sha256, hex(&digest.finalize()));
        }
    }
}
