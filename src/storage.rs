use std::{path::Path, time::Duration};

use futures_util::StreamExt;
use reqwest::{Client, Method, RequestBuilder, Response, StatusCode};
use sha2::{Digest, Sha256};
use time::{OffsetDateTime, macros::format_description};
use tokio::io::AsyncWriteExt;
use tokio_util::io::ReaderStream;
use url::Url;

use crate::{
    auth::{hex, mac},
    error::{Error, Result},
};

const EMPTY_HASH: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const SIGNED_HEADERS: &str = "host;x-amz-content-sha256;x-amz-date";

pub struct Storage {
    client: Client,
    endpoint: Url,
    bucket: String,
    access: String,
    secret: String,
}

impl Storage {
    pub fn new(
        client: Client,
        endpoint: Url,
        bucket: String,
        access: String,
        secret: String,
    ) -> Result<Self> {
        if endpoint.host().is_none()
            || !matches!(endpoint.scheme(), "http" | "https")
            || endpoint.path() != "/"
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || !(3..=63).contains(&bucket.len())
            || !bucket
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return Err(Error::internal(
                "RustFS config",
                "expected an HTTP(S) origin and a bucket name",
            ));
        }
        Ok(Self {
            client,
            endpoint,
            bucket,
            access,
            secret,
        })
    }

    pub async fn prepare(&self) -> Result<()> {
        let response = self
            .request(Method::HEAD, "", EMPTY_HASH)?
            .send()
            .await
            .map_err(storage_error)?;
        if response.status() == StatusCode::NOT_FOUND {
            self.request(Method::PUT, "", EMPTY_HASH)?
                .header("content-length", 0)
                .send()
                .await
                .and_then(Response::error_for_status)
                .map_err(storage_error)?;
        } else {
            response.error_for_status().map_err(storage_error)?;
        }
        Ok(())
    }

    pub async fn put(&self, key: &str, path: &Path, len: u64, hash: &str) -> Result<()> {
        let file = tokio::fs::File::open(path)
            .await
            .map_err(|error| Error::internal("read upload", error))?;
        self.request(Method::PUT, key, hash)?
            .header("content-length", len)
            .body(reqwest::Body::wrap_stream(ReaderStream::new(file)))
            .send()
            .await
            .and_then(Response::error_for_status)
            .map_err(storage_error)?;
        Ok(())
    }

    pub async fn get(&self, key: &str, range: Option<&str>) -> Result<Response> {
        self.get_optional(key, range)
            .await?
            .ok_or_else(Error::missing)
    }

    pub async fn get_optional(&self, key: &str, range: Option<&str>) -> Result<Option<Response>> {
        let mut request = self.request(Method::GET, key, EMPTY_HASH)?;
        if let Some(range) = range {
            request = request.header("range", range);
        }
        let response = request.send().await.map_err(storage_error)?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if response.status() == StatusCode::RANGE_NOT_SATISFIABLE {
            return Ok(Some(response));
        }
        response.error_for_status().map(Some).map_err(storage_error)
    }

    pub async fn exists(&self, key: &str) -> Result<bool> {
        let response = self
            .request(Method::HEAD, key, EMPTY_HASH)?
            .send()
            .await
            .map_err(storage_error)?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(false);
        }
        response
            .error_for_status()
            .map(|_| true)
            .map_err(storage_error)
    }

    pub async fn copy_to(&self, key: &str, expected: u64, destination: &Path) -> Result<()> {
        let mut file = tokio::fs::File::create(destination)
            .await
            .map_err(|error| Error::internal("temporary download", error))?;
        let mut stream = self.get(key, None).await?.bytes_stream();
        let mut length = 0;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(storage_error)?;
            length += chunk.len() as u64;
            if length > expected {
                return Err(Error::internal("temporary download", "unexpected length"));
            }
            file.write_all(&chunk)
                .await
                .map_err(|error| Error::internal("temporary download", error))?;
        }
        if length != expected {
            return Err(Error::internal("temporary download", "incomplete download"));
        }
        file.flush()
            .await
            .map_err(|error| Error::internal("temporary download", error))
    }

    fn request(&self, method: Method, key: &str, hash: &str) -> Result<RequestBuilder> {
        let mut url = self.endpoint.clone();
        let mut path = format!("/{}", self.bucket);
        if !key.is_empty() {
            path.push('/');
            path.push_str(key);
        }
        url.set_path(&path);
        let host = url[url::Position::BeforeHost..url::Position::AfterPort].to_owned();
        let date = OffsetDateTime::now_utc()
            .format(format_description!(
                "[year][month][day]T[hour][minute][second]Z"
            ))
            .map_err(|error| Error::internal("RustFS date", error))?;
        let authorization = self.authorization(method.as_str(), &path, &host, hash, &date);
        Ok(self
            .client
            .request(method, url)
            .timeout(Duration::from_secs(180))
            .header("host", host)
            .header("x-amz-content-sha256", hash)
            .header("x-amz-date", date)
            .header("authorization", authorization))
    }

    fn authorization(
        &self,
        method: &str,
        path: &str,
        host: &str,
        hash: &str,
        date: &str,
    ) -> String {
        let canonical = format!(
            "{method}\n{path}\n\nhost:{host}\nx-amz-content-sha256:{hash}\nx-amz-date:{date}\n\n{SIGNED_HEADERS}\n{hash}"
        );
        let day = &date[..8];
        let scope = format!("{day}/us-east-1/s3/aws4_request");
        let to_sign = format!(
            "AWS4-HMAC-SHA256\n{date}\n{scope}\n{}",
            hex(&Sha256::digest(canonical.as_bytes()))
        );
        let date_key = mac(format!("AWS4{}", self.secret).as_bytes(), day.as_bytes());
        let region_key = mac(&date_key, b"us-east-1");
        let service_key = mac(&region_key, b"s3");
        let signing_key = mac(&service_key, b"aws4_request");
        let signature = hex(&mac(&signing_key, to_sign.as_bytes()));
        format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={SIGNED_HEADERS}, Signature={signature}",
            self.access
        )
    }
}

fn storage_error(error: reqwest::Error) -> Error {
    Error::internal("RustFS", error.without_url())
}
