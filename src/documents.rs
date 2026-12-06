use std::{
    collections::VecDeque,
    env, io,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    body::Body,
    http::{StatusCode, header},
    response::Response,
};
use tempfile::TempDir;
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};
use tokio_util::io::ReaderStream;
use url::Url;
use uuid::Uuid;

use crate::{
    db::Material,
    error::{Error, Result},
    files::MAX_BYTES,
    storage::Storage,
};

const CACHE_BYTES: u64 = 300_000_000;
const CACHE_ENTRIES: usize = 8;

pub struct Documents {
    cache: Mutex<VecDeque<(Uuid, Arc<Converted>)>>,
    converter: Semaphore,
}

impl Default for Documents {
    fn default() -> Self {
        Self {
            cache: Mutex::default(),
            converter: Semaphore::new(1),
        }
    }
}

impl Documents {
    pub async fn serve(
        &self,
        storage: &Storage,
        file: &Material,
        range: Option<&str>,
    ) -> Result<Response> {
        let cached = self
            .cache
            .lock()
            .unwrap()
            .iter()
            .find(|(id, _)| *id == file.id)
            .map(|(_, document)| document.clone());
        let document = match cached {
            Some(document) => document,
            None => self.prepare(storage, file).await?,
        };
        document.serve(range).await
    }

    async fn prepare(&self, storage: &Storage, file: &Material) -> Result<Arc<Converted>> {
        let _slot = self.converter.try_acquire().map_err(|_| {
            Error::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "Сейчас открывается другой документ. Повтори попытку.",
            )
        })?;
        let document = timeout(Duration::from_secs(60), convert(storage, file))
            .await
            .map_err(|_| {
                Error::new(
                    StatusCode::GATEWAY_TIMEOUT,
                    "Не успели открыть документ. Повтори попытку.",
                )
            })??;
        let document = Arc::new(document);
        let mut cache = self.cache.lock().unwrap();
        let mut used = cache.iter().map(|(_, entry)| entry.length).sum::<u64>();
        while cache.len() >= CACHE_ENTRIES || used + document.length > CACHE_BYTES {
            if let Some((_, entry)) = cache.pop_front() {
                used -= entry.length;
            }
        }
        cache.push_back((file.id, document.clone()));
        Ok(document)
    }
}

struct Converted {
    directory: TempDir,
    length: u64,
}

impl Converted {
    async fn serve(&self, range: Option<&str>) -> Result<Response> {
        let limits = match range {
            Some(value) => byte_range(value, self.length),
            None => Some((0, self.length - 1)),
        };
        let mut response = Response::builder()
            .header(header::CONTENT_TYPE, "application/pdf")
            .header(header::CACHE_CONTROL, "private, no-store")
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .header(header::ACCEPT_RANGES, "bytes");
        let Some((start, end)) = limits else {
            return response
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{}", self.length))
                .body(Body::empty())
                .map_err(|error| Error::internal("document response", error));
        };
        let count = end - start + 1;
        if range.is_some() {
            response = response.status(StatusCode::PARTIAL_CONTENT).header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{end}/{}", self.length),
            );
        }
        let mut file = fs::File::open(self.directory.path().join("document.pdf"))
            .await
            .map_err(converter_error)?;
        file.seek(io::SeekFrom::Start(start))
            .await
            .map_err(converter_error)?;
        response
            .header(header::CONTENT_LENGTH, count)
            .body(Body::from_stream(ReaderStream::new(file.take(count))))
            .map_err(|error| Error::internal("document response", error))
    }
}

fn byte_range(value: &str, size: u64) -> Option<(u64, u64)> {
    let (from, to) = value.strip_prefix("bytes=")?.split_once('-')?;
    if from.is_empty() {
        let suffix: u64 = to.parse().ok()?;
        return (suffix > 0).then(|| (size.saturating_sub(suffix), size - 1));
    }
    let start = from.parse().ok()?;
    let end = if to.is_empty() {
        size - 1
    } else {
        to.parse::<u64>().ok()?.min(size - 1)
    };
    (start <= end).then_some((start, end))
}

async fn convert(storage: &Storage, file: &Material) -> Result<Converted> {
    let extension = match file.format.as_str() {
        "DOCX" => "docx",
        "PPTX" => "pptx",
        _ => return Err(Error::missing()),
    };
    let directory = tempfile::tempdir().map_err(converter_error)?;
    let input = directory.path().join(format!("document.{extension}"));
    storage.copy_to(&file.object_key, file.size, &input).await?;
    let profile = directory.path().join("office-profile");
    fs::create_dir_all(profile.join("user"))
        .await
        .map_err(converter_error)?;
    fs::write(
        profile.join("user/registrymodifications.xcu"),
        r#"<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
  </item>
</oor:items>"#,
    )
    .await
    .map_err(converter_error)?;
    let profile_url = Url::from_directory_path(&profile)
        .map_err(|_| Error::internal("office profile", "invalid temporary directory"))?;
    let mut command = Command::new("soffice");
    command
        .env_clear()
        .env("PATH", env::var_os("PATH").unwrap_or_default())
        .env("HOME", directory.path())
        .env("TMPDIR", directory.path())
        .env("LANG", "C.UTF-8")
        .arg(format!("-env:UserInstallation={profile_url}"))
        .args([
            "--headless",
            "--norestore",
            "--convert-to",
            "pdf",
            "--outdir",
        ])
        .arg(directory.path())
        .arg(&input)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .kill_on_drop(true);
    // Office files can refer to remote resources. Keep the converter offline.
    unsafe {
        command.pre_exec(offline_process);
    }
    let mut child = command.spawn().map_err(converter_error)?;
    let mut group = ConverterGroup(child.id().and_then(|pid| i32::try_from(pid).ok()));
    let status = child.wait().await.map_err(converter_error)?;
    group.0 = None;
    let output = directory.path().join("document.pdf");
    let length = fs::metadata(&output)
        .await
        .map(|file| file.len())
        .unwrap_or_default();
    if !status.success() || length == 0 || length > MAX_BYTES {
        return Err(Error::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Не удалось открыть документ. Можно скачать оригинал.",
        ));
    }
    fs::remove_file(input).await.map_err(converter_error)?;
    fs::remove_dir_all(profile).await.map_err(converter_error)?;
    Ok(Converted { directory, length })
}

fn converter_error(error: io::Error) -> Error {
    Error::internal("office document", error)
}

struct ConverterGroup(Option<libc::pid_t>);

impl Drop for ConverterGroup {
    fn drop(&mut self) {
        if let Some(pid) = self.0 {
            // LibreOffice may spawn a subprocess in the same process group.
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn offline_process() -> io::Result<()> {
    let load_word = (libc::BPF_LD | libc::BPF_W | libc::BPF_ABS) as u16;
    let jump_equal = (libc::BPF_JMP | libc::BPF_JEQ | libc::BPF_K) as u16;
    let ret = (libc::BPF_RET | libc::BPF_K) as u16;
    let mut filter = [
        libc::sock_filter {
            code: load_word,
            jt: 0,
            jf: 0,
            k: 0,
        },
        libc::sock_filter {
            code: jump_equal,
            jt: 0,
            jf: 3,
            k: libc::SYS_socket as u32,
        },
        // seccomp_data.args[0] starts at byte 16 on supported little-endian Linux targets.
        libc::sock_filter {
            code: load_word,
            jt: 0,
            jf: 0,
            k: 16,
        },
        libc::sock_filter {
            code: jump_equal,
            jt: 1,
            jf: 0,
            k: libc::AF_UNIX as u32,
        },
        libc::sock_filter {
            code: ret,
            jt: 0,
            jf: 0,
            k: libc::SECCOMP_RET_ERRNO | libc::EPERM as u32,
        },
        libc::sock_filter {
            code: ret,
            jt: 0,
            jf: 0,
            k: libc::SECCOMP_RET_ALLOW,
        },
    ];
    let program = libc::sock_fprog {
        len: filter.len() as u16,
        filter: filter.as_mut_ptr(),
    };
    let output_limit = libc::rlimit {
        rlim_cur: MAX_BYTES,
        rlim_max: MAX_BYTES,
    };
    unsafe {
        if libc::setrlimit(libc::RLIMIT_FSIZE, &output_limit) < 0
            || libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0
            || libc::prctl(libc::PR_SET_SECCOMP, libc::SECCOMP_MODE_FILTER, &program) < 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}
