use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Serialize;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug)]
pub struct Error {
    status: StatusCode,
    message: &'static str,
    field: Option<&'static str>,
}

#[derive(Serialize)]
struct ErrorBody {
    message: &'static str,
    field: Option<&'static str>,
}

impl Error {
    pub fn new(status: StatusCode, message: &'static str) -> Self {
        Self {
            status,
            message,
            field: None,
        }
    }

    pub fn field(status: StatusCode, field: &'static str, message: &'static str) -> Self {
        Self {
            status,
            message,
            field: Some(field),
        }
    }

    pub fn internal(context: &'static str, error: impl std::fmt::Display) -> Self {
        eprintln!("{context}: {error}");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Не удалось выполнить действие. Повтори попытку.",
        )
    }

    pub fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "Открой приложение через Telegram")
    }

    pub fn forbidden() -> Self {
        Self::new(StatusCode::FORBIDDEN, "У тебя нет доступа к админке.")
    }

    pub fn missing() -> Self {
        Self::new(StatusCode::NOT_FOUND, "Материал сейчас недоступен.")
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(ErrorBody {
                message: self.message,
                field: self.field,
            }),
        )
            .into_response()
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(out, "{}: {}", self.status, self.message)
    }
}

impl std::error::Error for Error {}
