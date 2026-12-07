use std::{
    ffi::{CStr, CString, c_char, c_int, c_void},
    ptr::{self, NonNull},
    sync::Arc,
};

use axum::http::StatusCode;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use uuid::Uuid;

use crate::error::{Error, Result};

#[derive(Clone)]
pub struct Db(Arc<CString>);

#[derive(Serialize, Deserialize)]
pub struct Subject {
    pub id: String,
    title: String,
    topics: Vec<String>,
}

#[derive(Clone, Deserialize)]
pub struct Material {
    pub id: Uuid,
    pub owner_id: i64,
    pub sender_name: String,
    pub sender_username: Option<String>,
    pub subject_id: String,
    pub subject: String,
    pub topic_title: String,
    pub filename: String,
    pub note: Option<String>,
    pub format: String,
    pub size: u64,
    pub sha256: String,
    pub object_key: String,
    pub proposal: bool,
    pub published: bool,
    pub ever_published: Option<bool>,
    pub telegram_message_id: Option<i64>,
    pub deleted: bool,
}

#[derive(Serialize)]
pub struct FileCard<'a> {
    id: Uuid,
    subject_id: &'a str,
    subject: &'a str,
    topic: &'a str,
    filename: &'a str,
    format: &'a str,
    size: u64,
    published: bool,
    ever_published: Option<bool>,
    origin: &'static str,
    preview: bool,
    has_note: bool,
}

impl Material {
    pub fn card(&self) -> FileCard<'_> {
        FileCard {
            id: self.id,
            subject_id: &self.subject_id,
            subject: &self.subject,
            topic: &self.topic_title,
            filename: &self.filename,
            format: &self.format,
            size: self.size,
            published: self.published,
            ever_published: self.ever_published,
            origin: if self.proposal {
                "proposal"
            } else if self.object_key.starts_with("import/") {
                "import"
            } else {
                "manual"
            },
            preview: matches!(self.format.as_str(), "PDF" | "DOCX"),
            has_note: self.note.is_some(),
        }
    }
}

const WITH_SUBJECT: &str = "SELECT to_jsonb(m) || jsonb_build_object('subject', s.title, 'deleted', m.deleted_at IS NOT NULL)
    FROM materials m JOIN subjects s ON s.id = m.subject_id";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AdminSection {
    Queue,
    Catalog,
}

const QUEUED: &str = "m.proposal AND NOT m.published AND m.ever_published IS FALSE";

impl Db {
    pub fn new(url: String) -> Result<Self> {
        CString::new(url)
            .map(|url| Self(Arc::new(url)))
            .map_err(|error| Error::internal("DATABASE_URL", error))
    }

    async fn run<T: Send + 'static>(
        &self,
        action: impl FnOnce(&Connection) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let url = self.0.clone();
        tokio::task::spawn_blocking(move || action(&Connection::connect(&url)?))
            .await
            .map_err(|error| Error::internal("PostgreSQL task", error))?
    }

    pub async fn migrate(&self) -> Result<()> {
        self.run(|db| {
            db.command(include_str!("../migrations/001_catalog.sql"))?;
            db.command(include_str!("../migrations/002_docx.sql"))?;
            db.command(include_str!("../migrations/003_admins.sql"))?;
            db.command(include_str!("../migrations/004_publication_history.sql"))?;
            db.command(include_str!("../migrations/005_material_deletion.sql"))?;
            db.command(include_str!("../migrations/006_material_note.sql"))
        })
        .await
    }

    pub async fn is_admin(&self, id: i64) -> Result<bool> {
        self.run(move |db| {
            Ok(db
                .one::<bool>(
                    "SELECT to_jsonb(true) FROM admins WHERE user_id = $1::bigint",
                    &[&id.to_string()],
                )?
                .is_some())
        })
        .await
    }

    pub async fn admins(&self, owner: i64) -> Result<Vec<String>> {
        self.run(move |db| db.query("SELECT to_jsonb(user_id::text) FROM admins WHERE user_id <> $1::bigint ORDER BY user_id", &[&owner.to_string()])).await
    }

    pub async fn set_admin(&self, id: i64, enabled: bool) -> Result<()> {
        let sql = if enabled {
            "INSERT INTO admins (user_id) VALUES ($1::bigint) ON CONFLICT DO NOTHING RETURNING to_jsonb(true)"
        } else {
            "DELETE FROM admins WHERE user_id = $1::bigint RETURNING to_jsonb(true)"
        };
        self.run(move |db| {
            db.query::<bool>(sql, &[&id.to_string()])?;
            Ok(())
        })
        .await
    }

    pub async fn subjects(&self) -> Result<Vec<Subject>> {
        self.run(|db| db.query("SELECT jsonb_build_object('id', s.id, 'title', s.title, 'topics',
            coalesce((SELECT jsonb_agg(t.title ORDER BY t.position, t.title) FROM topics t WHERE t.subject_id = s.id), '[]'::jsonb))
            FROM subjects s ORDER BY s.title", &[])).await
    }

    pub async fn subject_title(&self, id: String) -> Result<Option<String>> {
        self.run(move |db| db.one("SELECT to_jsonb(title) FROM subjects WHERE id = $1", &[&id]))
            .await
    }

    pub async fn catalog(&self, include_unpublished: bool) -> Result<Vec<Material>> {
        self.list(
            if include_unpublished {
                "true"
            } else {
                "m.published"
            },
            false,
        )
        .await
    }

    pub async fn admin_catalog(&self, section: Option<AdminSection>) -> Result<Vec<Material>> {
        match section {
            Some(AdminSection::Queue) => self.list(QUEUED, true).await,
            Some(AdminSection::Catalog) => self.list(&format!("NOT ({QUEUED})"), false).await,
            None => self.catalog(true).await,
        }
    }

    async fn list(&self, filter: &str, newest: bool) -> Result<Vec<Material>> {
        let order = if newest {
            "m.created_at DESC, m.id"
        } else {
            "s.title, t.position, m.topic_title, m.created_at, m.id"
        };
        let sql = format!(
            "{WITH_SUBJECT}
            LEFT JOIN topics t ON t.subject_id = m.subject_id AND t.title = m.topic_title
            WHERE m.deleted_at IS NULL AND ({filter}) ORDER BY {order}"
        );
        self.run(move |db| db.query(&sql, &[])).await
    }

    pub async fn find(&self, id: Uuid) -> Result<Option<Material>> {
        self.run(move |db| {
            db.one(
                &format!("{WITH_SUBJECT} WHERE m.id = $1::uuid"),
                &[&id.to_string()],
            )
        })
        .await
    }

    pub async fn insert(&self, material: Material) -> Result<Material> {
        self.run(move |db| {
            let id = material.id.to_string();
            let owner = material.owner_id.to_string();
            let size = material.size.to_string();
            let proposal = if material.proposal { "true" } else { "false" };
            let published = if material.published { "true" } else { "false" };
            db.transaction(|| {
                let inserted: Option<bool> = db.one("INSERT INTO materials
                    (id, owner_id, sender_name, sender_username, subject_id, topic_title, filename, format, size, sha256, object_key, proposal, published, ever_published, note)
                    VALUES ($1::uuid, $2::bigint, $3, nullif($4, ''), $5, $6, $7, $8, $9::bigint, $10, $11, $12::boolean, $13::boolean, $13::boolean, nullif($14, ''))
                    ON CONFLICT (id) DO NOTHING RETURNING to_jsonb(true)", &[
                    &id, &owner, &material.sender_name, material.sender_username.as_deref().unwrap_or(""),
                    &material.subject_id, &material.topic_title, &material.filename, &material.format,
                    &size, &material.sha256, &material.object_key, proposal, published, material.note.as_deref().unwrap_or(""),
                ])?;
                if inserted.is_some() && material.published {
                    db.add_topic(&material.subject_id, &material.topic_title)?;
                }
                db.one(&format!("{WITH_SUBJECT} WHERE m.id = $1::uuid"), &[&id])?.ok_or_else(Error::missing)
            })
        }).await
    }

    pub async fn set_published(&self, id: Uuid, published: bool) -> Result<Material> {
        self.run(move |db| {
            db.transaction(|| {
                let id = id.to_string();
                let flag = if published { "true" } else { "false" };
                let changed: Option<bool> = db.one(
                    "UPDATE materials SET published = $2::boolean,
                    ever_published = CASE WHEN $2::boolean THEN true ELSE ever_published END
                    WHERE id = $1::uuid AND deleted_at IS NULL
                RETURNING to_jsonb(true)",
                    &[&id, flag],
                )?;
                if changed.is_none() {
                    return Err(Error::missing());
                }
                let file: Material = db
                    .one(&format!("{WITH_SUBJECT} WHERE m.id = $1::uuid"), &[&id])?
                    .ok_or_else(Error::missing)?;
                if published {
                    db.add_topic(&file.subject_id, &file.topic_title)?;
                }
                Ok(file)
            })
        })
        .await
    }

    pub async fn delete_from_catalog(&self, id: Uuid) -> Result<()> {
        self.run(move |db| {
            let deleted: Option<bool> = db.one(
                &format!(
                    "UPDATE materials m SET published = false, deleted_at = coalesce(deleted_at, now())
                    WHERE id = $1::uuid AND NOT ({QUEUED}) RETURNING to_jsonb(true)"
                ),
                &[&id.to_string()],
            )?;
            deleted.map(|_| ()).ok_or_else(Error::missing)
        }).await
    }

    pub async fn claim_notification(&self, id: Uuid) -> Result<bool> {
        self.run(move |db| {
            let claimed: Option<bool> = db.one(
                "UPDATE materials SET sending_at = now() WHERE id = $1::uuid
                AND deleted_at IS NULL AND telegram_message_id IS NULL
                AND (sending_at IS NULL OR sending_at < now() - interval '10 minutes')
                RETURNING to_jsonb(true)",
                &[&id.to_string()],
            )?;
            Ok(claimed.is_some())
        })
        .await
    }

    pub async fn finish_notification(&self, id: Uuid, message: Option<i64>) -> Result<()> {
        self.run(move |db| {
            let message = message.map(|id| id.to_string()).unwrap_or_default();
            db.query::<bool>("UPDATE materials SET sending_at = NULL, telegram_message_id = nullif($2, '')::bigint
                WHERE id = $1::uuid RETURNING to_jsonb(true)", &[&id.to_string(), &message])?;
            Ok(())
        }).await
    }
}

// The blocking libpq calls run on Tokio's blocking pool. Each connection owns its results and never leaves its worker.
#[link(name = "pq")]
unsafe extern "C" {
    fn PQconnectdb(conninfo: *const c_char) -> *mut c_void;
    fn PQstatus(conn: *const c_void) -> c_int;
    fn PQerrorMessage(conn: *const c_void) -> *const c_char;
    fn PQfinish(conn: *mut c_void);
    fn PQexec(conn: *mut c_void, command: *const c_char) -> *mut c_void;
    fn PQexecParams(
        conn: *mut c_void,
        command: *const c_char,
        count: c_int,
        types: *const u32,
        values: *const *const c_char,
        lengths: *const c_int,
        formats: *const c_int,
        result_format: c_int,
    ) -> *mut c_void;
    fn PQresultStatus(result: *const c_void) -> c_int;
    fn PQntuples(result: *const c_void) -> c_int;
    fn PQgetvalue(result: *const c_void, row: c_int, column: c_int) -> *const c_char;
    fn PQclear(result: *mut c_void);
}

struct Connection(NonNull<c_void>);
struct Rows(NonNull<c_void>);

impl Drop for Connection {
    fn drop(&mut self) {
        unsafe { PQfinish(self.0.as_ptr()) }
    }
}

impl Drop for Rows {
    fn drop(&mut self) {
        unsafe { PQclear(self.0.as_ptr()) }
    }
}

impl Connection {
    fn connect(url: &CStr) -> Result<Self> {
        let conn = Self(
            NonNull::new(unsafe { PQconnectdb(url.as_ptr()) })
                .ok_or_else(|| Error::internal("PostgreSQL", "connection allocation failed"))?,
        );
        if unsafe { PQstatus(conn.0.as_ptr()) } != 0 {
            return Err(conn.error());
        }
        Ok(conn)
    }

    fn error(&self) -> Error {
        let message = unsafe { CStr::from_ptr(PQerrorMessage(self.0.as_ptr())) }.to_string_lossy();
        Error::internal("PostgreSQL", message.trim())
    }

    fn checked(&self, result: *mut c_void, status: c_int) -> Result<Rows> {
        let rows = Rows(NonNull::new(result).ok_or_else(|| self.error())?);
        if unsafe { PQresultStatus(rows.0.as_ptr()) } != status {
            return Err(self.error());
        }
        Ok(rows)
    }

    fn command(&self, sql: &str) -> Result<()> {
        let sql = CString::new(sql).map_err(|error| Error::internal("SQL", error))?;
        let result = unsafe { PQexec(self.0.as_ptr(), sql.as_ptr()) };
        self.checked(result, 1)?;
        Ok(())
    }

    fn query<T: DeserializeOwned>(&self, sql: &str, params: &[&str]) -> Result<Vec<T>> {
        let sql = CString::new(sql).map_err(|error| Error::internal("SQL", error))?;
        let params = params
            .iter()
            .map(|value| CString::new(*value))
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(|_| {
                Error::new(
                    StatusCode::BAD_REQUEST,
                    "Поля содержат недопустимые символы.",
                )
            })?;
        let values = params
            .iter()
            .map(|value| value.as_ptr())
            .collect::<Vec<_>>();
        let result = unsafe {
            PQexecParams(
                self.0.as_ptr(),
                sql.as_ptr(),
                values.len() as c_int,
                ptr::null(),
                values.as_ptr(),
                ptr::null(),
                ptr::null(),
                0,
            )
        };
        let rows = self.checked(result, 2)?;
        let count = unsafe { PQntuples(rows.0.as_ptr()) };
        (0..count)
            .map(|row| {
                let value = unsafe { CStr::from_ptr(PQgetvalue(rows.0.as_ptr(), row, 0)) };
                serde_json::from_slice(value.to_bytes())
                    .map_err(|error| Error::internal("PostgreSQL result", error))
            })
            .collect()
    }

    fn one<T: DeserializeOwned>(&self, sql: &str, params: &[&str]) -> Result<Option<T>> {
        Ok(self.query(sql, params)?.into_iter().next())
    }

    fn add_topic(&self, subject: &str, title: &str) -> Result<()> {
        self.query::<bool>(
            "INSERT INTO topics(subject_id, title) VALUES ($1, $2)
            ON CONFLICT DO NOTHING RETURNING to_jsonb(true)",
            &[subject, title],
        )?;
        Ok(())
    }

    fn transaction<T>(&self, run: impl FnOnce() -> Result<T>) -> Result<T> {
        self.command("BEGIN")?;
        match run() {
            Ok(value) => {
                self.command("COMMIT")?;
                Ok(value)
            }
            Err(error) => {
                let _ = self.command("ROLLBACK");
                Err(error)
            }
        }
    }
}
