use std::{path::Path, time::Duration};

use reqwest::{Client, multipart};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_util::io::ReaderStream;
use url::Url;

use crate::{db::Material, files::media_type};

const MAX_BOT_UPLOAD: u64 = 50_000_000;

#[derive(Clone)]
pub struct Bot {
    client: Client,
    token: String,
    admin_id: i64,
    app: Url,
    #[cfg(test)]
    pub test_api: Option<String>,
}

#[derive(Deserialize)]
struct Envelope<T> {
    ok: bool,
    result: Option<T>,
    description: Option<String>,
}

#[derive(Deserialize)]
struct Delivered {
    message_id: i64,
}

#[derive(Deserialize)]
struct Update {
    update_id: i64,
    message: Option<Message>,
}

#[derive(Deserialize)]
struct Message {
    chat: Chat,
    text: Option<String>,
}

#[derive(Deserialize)]
struct Chat {
    id: i64,
    #[serde(rename = "type")]
    kind: String,
}

impl Bot {
    pub fn new(client: Client, token: String, admin_id: i64, app: Url) -> Self {
        Self {
            client,
            token,
            admin_id,
            app,
            #[cfg(test)]
            test_api: None,
        }
    }

    pub async fn notify(&self, proposal: &Material, file: &Path) -> Result<i64, String> {
        let username = proposal
            .sender_username
            .as_deref()
            .map(|name| format!(" (@{name})"))
            .unwrap_or_default();
        let note = if proposal.note.is_some() {
            "\nТекст материала доступен в заявке."
        } else {
            ""
        };
        let text = format!(
            "Новое предложение.\nПредмет: {}\nТема: {}\nОтправитель: {}{username}\nФайл: {}{note}",
            proposal.subject, proposal.topic_title, proposal.sender_name, proposal.filename
        );
        let mut link = self.app.clone();
        link.query_pairs_mut()
            .append_pair("proposal", &proposal.id.to_string());
        let markup = app_button("Открыть заявку", &link);
        if proposal.size <= MAX_BOT_UPLOAD {
            let file = tokio::fs::File::open(file)
                .await
                .map_err(|error| error.to_string())?;
            let part = multipart::Part::stream_with_length(
                reqwest::Body::wrap_stream(ReaderStream::new(file)),
                proposal.size,
            )
            .file_name(proposal.filename.clone())
            .mime_str(media_type(&proposal.format))
            .map_err(clean_error)?;
            let form = multipart::Form::new()
                .text("chat_id", self.admin_id.to_string())
                .text("caption", text.clone())
                .text("reply_markup", markup.to_string())
                .part("document", part);
            let response = self
                .request("sendDocument")
                .timeout(Duration::from_secs(180))
                .multipart(form)
                .send()
                .await
                .map_err(clean_error)?;
            let result = response
                .json::<Envelope<Delivered>>()
                .await
                .map_err(clean_error)?;
            if result.ok {
                return result
                    .result
                    .map(|message| message.message_id)
                    .ok_or_else(|| "Telegram returned no message".into());
            }
            // A rejected attachment still leaves the original available through the Mini App.
            eprintln!(
                "Telegram sendDocument: {}",
                result.description.unwrap_or_default()
            );
        }
        let delivered: Delivered = self
            .call(
                "sendMessage",
                json!({
                    "chat_id": self.admin_id, "text": text, "reply_markup": markup,
                }),
            )
            .await?;
        Ok(delivered.message_id)
    }

    pub async fn poll(self) {
        let menu = self.call::<bool>("setChatMenuButton", json!({"menu_button": {
            "type": "web_app", "text": "Открыть материалы", "web_app": { "url": self.app.as_str() }
        }})).await;
        if let Err(error) = menu {
            eprintln!("Telegram menu: {error}");
        }
        let mut offset = 0;
        loop {
            match self
                .call::<Vec<Update>>(
                    "getUpdates",
                    json!({"offset": offset, "timeout": 25, "allowed_updates": ["message"]}),
                )
                .await
            {
                Ok(updates) => {
                    for update in updates {
                        offset = offset.max(update.update_id + 1);
                        if let Some(message) = update.message {
                            self.reply(message).await;
                        }
                    }
                }
                Err(error) => {
                    eprintln!("Telegram getUpdates: {error}");
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
            }
        }
    }

    async fn reply(&self, message: Message) {
        if message.chat.kind != "private" {
            return;
        }
        let command = message
            .text
            .as_deref()
            .and_then(|text| text.split_whitespace().next())
            .map(|command| command.split('@').next().unwrap_or_default());
        let text = match command {
            Some("/start") => "Привет! Это материалы для первого курса кафедры «Мировые языки и культуры» ДГТУ. Нажми «Открыть материалы» и введи название предмета, темы или файла. Во вкладке «Новичкам» есть ссылки на расписание, карту кампуса и контакты. Своим конспектом можно поделиться во вкладке «Предложить».".to_owned(),
            Some("/help") => "В приложении можно найти предмет, открыть справочник первокурсника или предложить материал. Команда /id покажет твой Telegram ID.".to_owned(),
            Some("/id") => format!("Твой Telegram ID: {}", message.chat.id),
            _ => return,
        };
        if let Err(error) = self.call::<Delivered>("sendMessage", json!({
            "chat_id": message.chat.id, "text": text, "reply_markup": app_button("Открыть материалы", &self.app),
        })).await {
            eprintln!("Telegram reply: {error}");
        }
    }

    fn request(&self, method: &str) -> reqwest::RequestBuilder {
        let api = "https://api.telegram.org";
        #[cfg(test)]
        let api = self.test_api.as_deref().unwrap_or(api);
        self.client
            .post(format!("{api}/bot{}/{method}", self.token))
    }

    async fn call<T: serde::de::DeserializeOwned>(
        &self,
        method: &str,
        data: Value,
    ) -> Result<T, String> {
        let response = self
            .request(method)
            .timeout(Duration::from_secs(40))
            .json(&data)
            .send()
            .await
            .map_err(clean_error)?;
        let answer = response.json::<Envelope<T>>().await.map_err(clean_error)?;
        if answer.ok {
            answer
                .result
                .ok_or_else(|| "Telegram returned no result".into())
        } else {
            Err(answer
                .description
                .unwrap_or_else(|| "Telegram rejected the request".into()))
        }
    }
}

fn app_button(text: &str, url: &Url) -> Value {
    json!({"inline_keyboard": [[{"text": text, "web_app": {"url": url.as_str()}}]]})
}

fn clean_error(error: reqwest::Error) -> String {
    error.without_url().to_string()
}
