use std::{
    borrow::Cow,
    collections::VecDeque,
    env,
    fs::File,
    io::{BufReader, Read},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};

use axum::{body::Bytes, http::StatusCode};
use futures_util::StreamExt;
use quick_xml::{events::Event, name::ResolveResult, reader::NsReader};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};
use uuid::Uuid;
use zip::ZipArchive;

use crate::{
    db::Material,
    error::{Error, Result},
    storage::Storage,
};

const PDF_BYTES_PER_PAGE: usize = 50_000;
const DOCX_TEXT_BYTES: usize = 6_000;
const DOCX_XML_BYTES: u64 = 8_000_000;
const CACHED_FRAGMENTS: usize = 128;
const PREVIEW_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Pdf(u8),
    Docx,
}

#[derive(Clone)]
pub struct Fragment {
    pub body: Bytes,
    pub media_type: &'static str,
}

pub struct Previews {
    slots: Semaphore,
    cache: Mutex<VecDeque<(Uuid, Kind, Fragment)>>,
}

impl Default for Previews {
    fn default() -> Self {
        Self {
            slots: Semaphore::new(2),
            cache: Mutex::default(),
        }
    }
}

impl Previews {
    pub async fn get(
        &self,
        storage: &Storage,
        file: &Material,
        page: Option<u8>,
    ) -> Result<Fragment> {
        let kind = match (file.format.as_str(), page) {
            ("PDF", None | Some(1)) => Kind::Pdf(1),
            ("PDF", Some(2)) => Kind::Pdf(2),
            ("DOCX", None) => Kind::Docx,
            _ => return Err(Error::missing()),
        };
        if let Some((_, _, fragment)) = self
            .cache
            .lock()
            .unwrap()
            .iter()
            .find(|(id, format, _)| *id == file.id && *format == kind)
        {
            return Ok(fragment.clone());
        }
        let _slot = self.slots.try_acquire().map_err(|_| {
            Error::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "Сейчас готовятся другие фрагменты. Повтори попытку.",
            )
        })?;
        let fragment = timeout(PREVIEW_TIMEOUT, make_fragment(storage, file, kind))
            .await
            .map_err(|_| {
                Error::new(
                    StatusCode::GATEWAY_TIMEOUT,
                    "Не успели подготовить фрагмент. Повтори попытку.",
                )
            })??;
        let mut cache = self.cache.lock().unwrap();
        if cache.len() >= CACHED_FRAGMENTS {
            cache.pop_front();
        }
        cache.push_back((file.id, kind, fragment.clone()));
        Ok(fragment)
    }
}

async fn make_fragment(storage: &Storage, file: &Material, kind: Kind) -> Result<Fragment> {
    let temp = tempfile::tempdir().map_err(|error| Error::internal("preview directory", error))?;
    let input = temp.path().join("original");
    let mut output = tokio::fs::File::create(&input)
        .await
        .map_err(|error| Error::internal("preview input", error))?;
    let mut data = storage.get(&file.object_key, None).await?.bytes_stream();
    let mut length = 0u64;
    while let Some(chunk) = data.next().await {
        let chunk =
            chunk.map_err(|error| Error::internal("preview download", error.without_url()))?;
        length += chunk.len() as u64;
        if length > file.size {
            return Err(Error::internal("preview download", "unexpected length"));
        }
        output
            .write_all(&chunk)
            .await
            .map_err(|error| Error::internal("preview input", error))?;
    }
    output
        .flush()
        .await
        .map_err(|error| Error::internal("preview input", error))?;
    drop(output);

    match kind {
        Kind::Pdf(page) => pdf_page(temp.path(), &input, page)
            .await
            .map(|body| Fragment {
                body: body.into(),
                media_type: "image/jpeg",
            }),
        Kind::Docx => {
            let text = tokio::task::spawn_blocking(move || {
                let _temp = temp;
                docx_text(input)
            })
            .await
            .map_err(|error| Error::internal("DOCX preview task", error))??;
            Ok(Fragment {
                body: text.into(),
                media_type: "text/plain; charset=utf-8",
            })
        }
    }
}

async fn pdf_page(directory: &Path, input: &Path, page: u8) -> Result<Vec<u8>> {
    let page = page.to_string();
    for (width, quality) in [(1152, 73), (896, 59), (640, 45), (320, 32)] {
        let status = Command::new("pdftoppm")
            .env_clear()
            .env("PATH", env::var_os("PATH").unwrap_or_default())
            .args([
                "-f",
                &page,
                "-l",
                &page,
                "-singlefile",
                "-jpeg",
                "-scale-to",
            ])
            .arg(width.to_string())
            .args(["-jpegopt", &format!("quality={quality}")])
            .arg(input)
            .arg(directory.join("page"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .status()
            .await
            .map_err(|error| Error::internal("pdftoppm", error))?;
        let output = directory.join("page.jpg");
        if !status.success() || !output.is_file() {
            return Err(if page == "2" {
                Error::new(StatusCode::NOT_FOUND, "Вторая страница недоступна.")
            } else {
                Error::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "Не удалось показать PDF. Можно скачать оригинал.",
                )
            });
        }
        let mut image = vec![];
        tokio::fs::File::open(&output)
            .await
            .map_err(|error| Error::internal("PDF preview", error))?
            .take(PDF_BYTES_PER_PAGE as u64 + 1)
            .read_to_end(&mut image)
            .await
            .map_err(|error| Error::internal("PDF preview", error))?;
        if image.len() <= PDF_BYTES_PER_PAGE && !image.is_empty() {
            return Ok(image);
        }
    }
    Err(Error::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "Не удалось показать PDF. Можно скачать оригинал.",
    ))
}

fn docx_text(path: PathBuf) -> Result<String> {
    let invalid = |_| bad_docx();
    let file = File::open(path).map_err(|error| Error::internal("DOCX preview", error))?;
    let mut package = ZipArchive::new(file).map_err(invalid)?;
    let document = package.by_name("word/document.xml").map_err(invalid)?;
    docx_paragraphs(BufReader::new(document.take(DOCX_XML_BYTES)))
}

fn bad_docx() -> Error {
    Error::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "Не удалось показать текст DOCX. Можно скачать оригинал.",
    )
}

fn docx_paragraphs(source: impl std::io::BufRead) -> Result<String> {
    let mut reader = NsReader::from_reader(source);
    let mut buffer = vec![];
    let mut paragraphs = vec![];
    let mut paragraph = String::new();
    let mut reading_text = false;
    let mut remaining = DOCX_TEXT_BYTES;
    loop {
        let (namespace, event) = reader
            .read_resolved_event_into(&mut buffer)
            .map_err(|_| bad_docx())?;
        let word = matches!(namespace, ResolveResult::Bound(namespace)
            if matches!(namespace.as_ref(), "http://schemas.openxmlformats.org/wordprocessingml/2006/main" | "http://purl.oclc.org/ooxml/wordprocessingml/main"));
        let piece = match event {
            Event::Start(tag) if word && tag.local_name().as_ref() == "t" => {
                reading_text = true;
                Cow::Borrowed("")
            }
            Event::End(tag) if word && tag.local_name().as_ref() == "t" => {
                reading_text = false;
                Cow::Borrowed("")
            }
            Event::End(tag) if word && tag.local_name().as_ref() == "p" => {
                if !paragraph.trim().is_empty() {
                    paragraphs.push(paragraph.trim().to_owned());
                }
                paragraph.clear();
                if paragraphs.len() == 4 {
                    break;
                }
                Cow::Borrowed("")
            }
            Event::Empty(tag) if word && tag.local_name().as_ref() == "tab" => Cow::Borrowed("\t"),
            Event::Empty(tag) if word && matches!(tag.local_name().as_ref(), "br" | "cr") => {
                Cow::Borrowed("\n")
            }
            Event::Text(ref text) if reading_text => text.xml10_content(),
            Event::GeneralRef(reference) if reading_text => {
                if let Some(character) = reference.resolve_char_ref().map_err(|_| bad_docx())? {
                    Cow::Owned(character.to_string())
                } else {
                    let name = reference.xml10_content();
                    Cow::Borrowed(
                        quick_xml::escape::resolve_xml_entity(&name).ok_or_else(bad_docx)?,
                    )
                }
            }
            Event::DocType(_) => return Err(bad_docx()),
            Event::Eof => break,
            _ => Cow::Borrowed(""),
        };
        let length = piece.floor_char_boundary(piece.len().min(remaining));
        paragraph.push_str(&piece[..length]);
        remaining -= length;
        if length < piece.len() {
            paragraph.push('…');
            paragraphs.push(paragraph.trim().to_owned());
            break;
        }
        buffer.clear();
    }
    if paragraphs.is_empty() {
        return Err(Error::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "В начале DOCX нет текста для предпросмотра.",
        ));
    }
    Ok(paragraphs.join("\n\n"))
}
