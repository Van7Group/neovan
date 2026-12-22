use keyring::{Entry, Error};
use reqwest::{header, redirect, Client, StatusCode};
use serde_json::Value;
use std::time::Duration;

const ENDPOINT: &str = "https://artificialanalysis.ai/api/v2/language/models/free";

fn entry() -> Result<Entry, &'static str> {
    Entry::new("group.van7.neovan", "artificial-analysis").map_err(|_| "storage")
}

#[tauri::command]
pub async fn aa_configured() -> Result<bool, &'static str> {
    match entry()?.get_password() {
        Ok(_) => Ok(true),
        Err(Error::NoEntry) => Ok(false),
        Err(_) => Err("storage"),
    }
}

#[tauri::command]
pub async fn aa_key(key: Option<String>) -> Result<(), &'static str> {
    let account = entry()?;
    match key {
        Some(value) if !value.trim().is_empty() =>
            account.set_password(value.trim()).map_err(|_| "storage"),
        Some(_) => Err("auth"),
        None => match account.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(_) => Err("storage"),
        },
    }
}

// Only the page number varies. Never send the key through redirects or to a model.
#[tauri::command]
pub async fn aa_page(page: u32, key: Option<String>) -> Result<Value, String> {
    if !(1..=50).contains(&page) { return Err("invalid".into()); }
    let secret = match key {
        Some(value) => value,
        None => entry()?.get_password().map_err(|_| "storage")?,
    };
    let mut auth = header::HeaderValue::from_str(secret.trim()).map_err(|_| "auth")?;
    auth.set_sensitive(true);
    let response = Client::builder()
        .redirect(redirect::Policy::none())
        .timeout(Duration::from_secs(25))
        .build().map_err(|_| "network")?
        .get(ENDPOINT).query(&[("page", page)])
        .header("x-api-key", auth)
        .send().await.map_err(|_| "network")?;
    match response.status() {
        StatusCode::OK => response.json().await.map_err(|_| "invalid".into()),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err("auth".into()),
        StatusCode::TOO_MANY_REQUESTS => {
            let seconds = response.headers().get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok()?.parse::<u32>().ok()).unwrap_or(86400);
            Err(format!("limited:{seconds}"))
        }
        _ => Err("network".into()),
    }
}

// Public leaderboard requests contain neither credentials nor catalog details.
#[tauri::command]
pub async fn aa_leaderboard() -> Result<String, String> {
    const LIMIT: usize = 5 * 1024 * 1024;
    let mut response = Client::builder()
        .redirect(redirect::Policy::none())
        .timeout(Duration::from_secs(45))
        .user_agent(concat!("NeoVan/", env!("CARGO_PKG_VERSION")))
        .build().map_err(|_| "network")?
        .get("https://artificialanalysis.ai/leaderboards/models")
        .header(header::ACCEPT, "text/html")
        .send().await.map_err(|_| "network")?;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::TOO_MANY_REQUESTS => {
            let seconds = response.headers().get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok()?.parse::<u32>().ok()).unwrap_or(86400);
            return Err(format!("limited:{seconds}"));
        }
        StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED => return Err("blocked".into()),
        _ => return Err("network".into()),
    }
    if !response.headers().get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok()).is_some_and(|v| v.starts_with("text/html")) {
        return Err("invalid".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "network")? {
        if bytes.len() + chunk.len() > LIMIT { return Err("invalid".into()); }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| "invalid".into())
}
