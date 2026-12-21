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
