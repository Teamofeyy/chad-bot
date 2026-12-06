use std::{env, io, process::Stdio, sync::Arc, time::Duration};

use axum::http::StatusCode;
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tokio::{
    fs,
    process::Command,
    sync::{Mutex, OwnedSemaphorePermit, Semaphore},
    time::timeout,
};
use url::Url;

use crate::{
    auth::hex,
    db::Material,
    error::{Error, Result},
    files::MAX_BYTES,
    storage::Storage,
};

const CONVERSION_TIMEOUT: Duration = Duration::from_secs(180);
const PREPARATION_TIMEOUT: Duration = Duration::from_secs(240);

pub struct Documents {
    converter: Mutex<()>,
    background: Arc<Semaphore>,
}

impl Default for Documents {
    fn default() -> Self {
        Self {
            converter: Mutex::new(()),
            background: Arc::new(Semaphore::new(2)),
        }
    }
}

impl Documents {
    pub fn supports(file: &Material) -> bool {
        matches!(file.format.as_str(), "DOCX" | "PPTX")
    }

    pub fn reserve_background(&self) -> Option<OwnedSemaphorePermit> {
        self.background.clone().try_acquire_owned().ok()
    }

    fn key(file: &Material) -> String {
        format!("document-pdf-v1/{}/{}", file.id, file.sha256)
    }

    pub async fn get(
        &self,
        storage: &Storage,
        file: &Material,
        range: Option<&str>,
    ) -> Result<reqwest::Response> {
        if !Self::supports(file) {
            return Err(Error::missing());
        }
        let key = Self::key(file);
        if let Some(response) = storage.get_optional(&key, range).await? {
            return Ok(response);
        }
        self.prepare(storage, file).await?;
        storage.get(&key, range).await
    }

    pub async fn prepare(&self, storage: &Storage, file: &Material) -> Result<()> {
        let key = Self::key(file);
        if storage.exists(&key).await? {
            return Ok(());
        }
        timeout(PREPARATION_TIMEOUT, async {
            let _slot = self.converter.lock().await;
            if storage.exists(&key).await? {
                return Ok(());
            }
            let document = timeout(CONVERSION_TIMEOUT, convert(storage, file))
                .await
                .map_err(|_| preparation_timeout())??;
            let path = document.path().join("document.pdf");
            let hash = tokio::task::spawn_blocking({
                let path = path.clone();
                move || {
                    let mut digest = Sha256::new();
                    io::copy(&mut std::fs::File::open(path)?, &mut digest)?;
                    Ok::<_, io::Error>(hex(&digest.finalize()))
                }
            })
            .await
            .map_err(|error| Error::internal("document checksum", error))?
            .map_err(converter_error)?;
            let length = fs::metadata(&path).await.map_err(converter_error)?.len();
            storage.put(&key, &path, length, &hash).await
        })
        .await
        .map_err(|_| preparation_timeout())?
    }
}

fn preparation_timeout() -> Error {
    Error::new(
        StatusCode::GATEWAY_TIMEOUT,
        "Не успели открыть документ. Повтори попытку.",
    )
}

async fn convert(storage: &Storage, file: &Material) -> Result<TempDir> {
    let (extension, filter) = match file.format.as_str() {
        "DOCX" => ("docx", "writer_pdf_Export"),
        "PPTX" => ("pptx", "impress_pdf_Export"),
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
        .args(["--headless", "--norestore", "--convert-to"])
        .arg(format!(
            r#"pdf:{filter}:{{"ReduceImageResolution":{{"type":"boolean","value":"true"}},"MaxImageResolution":{{"type":"long","value":"150"}},"Quality":{{"type":"long","value":"85"}}}}"#
        ))
        .arg("--outdir")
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
    Ok(directory)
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
