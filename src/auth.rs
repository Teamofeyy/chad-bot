use std::{
    collections::BTreeMap,
    time::{SystemTime, UNIX_EPOCH},
};

use axum::http::{HeaderMap, header::AUTHORIZATION};
use ring::hmac;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{Error, Result};

const MAX_AGE: u64 = 24 * 60 * 60;
const DOWNLOAD_AGE: u64 = 5 * 60;
pub const MAX_USER_ID: i64 = (1 << 52) - 1;

#[derive(Debug, Deserialize, Serialize)]
pub struct User {
    pub id: i64,
    pub first_name: String,
    pub last_name: Option<String>,
    pub username: Option<String>,
}

impl User {
    pub fn name(&self) -> String {
        match &self.last_name {
            Some(last) => format!("{} {last}", self.first_name),
            None => self.first_name.clone(),
        }
    }
}

pub struct Auth {
    telegram: hmac::Key,
    download: hmac::Key,
    admin_id: i64,
}

impl Auth {
    pub fn new(bot_token: &str, admin_id: i64) -> Self {
        Self {
            telegram: hmac::Key::new(hmac::HMAC_SHA256, &mac(b"WebAppData", bot_token.as_bytes())),
            download: hmac::Key::new(
                hmac::HMAC_SHA256,
                &mac(bot_token.as_bytes(), b"catalog-download-v1"),
            ),
            admin_id,
        }
    }

    pub fn is_owner(&self, id: i64) -> bool {
        id == self.admin_id
    }

    pub fn user(&self, headers: &HeaderMap) -> Result<User> {
        let token = headers
            .get(AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("tma "))
            .ok_or_else(Error::unauthorized)?;
        self.verify(token, now()).ok_or_else(Error::unauthorized)
    }

    fn verify(&self, data: &str, now: u64) -> Option<User> {
        let mut fields = BTreeMap::new();
        for (key, value) in url::form_urlencoded::parse(data.as_bytes()) {
            if fields.insert(key, value).is_some() {
                return None;
            }
        }
        let hash = unhex(fields.remove("hash")?.as_ref())?;
        let check = fields
            .iter()
            .map(|(key, value)| format!("{key}={value}"))
            .collect::<Vec<_>>()
            .join("\n");
        hmac::verify(&self.telegram, check.as_bytes(), &hash).ok()?;
        let issued = fields.get("auth_date")?.parse::<u64>().ok()?;
        if issued > now.saturating_add(60) || now.saturating_sub(issued) > MAX_AGE {
            return None;
        }
        let user: User = serde_json::from_str(fields.get("user")?).ok()?;
        (1..=MAX_USER_ID).contains(&user.id).then_some(user)
    }

    pub fn sign_download(
        &self,
        file: Uuid,
        privileged: bool,
        issuer: Option<i64>,
    ) -> (u64, String) {
        let expires = now() + DOWNLOAD_AGE;
        let data = download_data(file, expires, privileged, issuer);
        (
            expires,
            hex(hmac::sign(&self.download, data.as_bytes()).as_ref()),
        )
    }

    pub fn verify_download(
        &self,
        file: Uuid,
        expires: u64,
        privileged: bool,
        issuer: Option<i64>,
        signature: &str,
    ) -> bool {
        expires >= now()
            && unhex(signature).is_some_and(|tag| {
                let data = download_data(file, expires, privileged, issuer);
                hmac::verify(&self.download, data.as_bytes(), &tag).is_ok()
            })
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn download_data(file: Uuid, expires: u64, privileged: bool, issuer: Option<i64>) -> String {
    match issuer {
        Some(issuer) => format!("{file}:{expires}:{privileged}:{issuer}"),
        None => format!("{file}:{expires}:{privileged}"),
    }
}

pub fn mac(key: &[u8], data: &[u8]) -> [u8; 32] {
    let key = hmac::Key::new(hmac::HMAC_SHA256, key);
    hmac::sign(&key, data)
        .as_ref()
        .try_into()
        .expect("SHA-256 is 32 bytes")
}

pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut result = String::with_capacity(bytes.len() * 2);
    for value in bytes {
        write!(&mut result, "{value:02x}").expect("writing to String succeeds");
    }
    result
}

fn unhex(data: &str) -> Option<[u8; 32]> {
    if data.len() != 64 || !data.is_ascii() {
        return None;
    }
    let mut bytes = [0; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&data[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_signed_identity_and_freshness() {
        let auth = Auth::new("test:secret", 42);
        let user = r#"{"id":42,"first_name":"Анна"}"#;
        let fields = format!("auth_date=100000\nquery_id=abc\nuser={user}");
        let hash = hex(hmac::sign(&auth.telegram, fields.as_bytes()).as_ref());
        let input = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("user", user)
            .append_pair("auth_date", "100000")
            .append_pair("hash", &hash)
            .append_pair("query_id", "abc")
            .finish();
        assert!(auth.is_owner(auth.verify(&input, 100000).unwrap().id));
        assert!(
            auth.verify(&input.replace("%3A42", "%3A43"), 100001)
                .is_none()
        );
        assert!(auth.verify(&input, 100000 + MAX_AGE + 1).is_none());
        assert!(
            auth.verify(&format!("{input}&auth_date=100000"), 100000)
                .is_none()
        );
    }

    #[test]
    fn download_link_is_bound_to_file_and_privilege() {
        let auth = Auth::new("test:secret", 42);
        let id = Uuid::new_v4();
        let (expires, signature) = auth.sign_download(id, false, None);
        assert!(auth.verify_download(id, expires, false, None, &signature));
        assert!(!auth.verify_download(id, expires, true, None, &signature));
        assert!(!auth.verify_download(Uuid::new_v4(), expires, false, None, &signature));
        assert!(!auth.verify_download(id, expires + 100, false, None, &signature));
        let (expires, signature) = auth.sign_download(id, true, Some(99));
        assert!(auth.verify_download(id, expires, true, Some(99), &signature));
        assert!(!auth.verify_download(id, expires, true, None, &signature));
        assert!(!auth.verify_download(id, expires, true, Some(42), &signature));
    }
}
