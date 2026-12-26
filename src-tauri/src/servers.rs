// Servers the user adds by address, and what models cost.
use reqwest::{redirect, Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::{BTreeMap, BTreeSet}, fs, path::{Path, PathBuf}, sync::Mutex, time::{Duration, SystemTime}};

static STORAGE: Mutex<()> = Mutex::new(());
const PRICES: &str = "https://models.dev/api.json";
const MAX_LIST: usize = 8 << 20;
const MAX_PRICES: usize = 64 << 20;
const MAX_MODELS: usize = 1000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Model {
    id: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    context: Option<u64>,
    // Dollars for a million tokens, in and out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    price: Option<(f64, f64)>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Server { name: String, base: String, models: Vec<Model> }
pub type Servers = BTreeMap<String, Server>;
type Prices = BTreeMap<String, (f64, f64)>;

impl Server {
    // What the engine needs besides the key.
    pub fn config(&self) -> Value {
        let models: serde_json::Map<String, Value> = self.models.iter().map(|m| {
            let mut entry = serde_json::json!({"name":m.name});
            if let Some(context) = m.context {
                entry["limit"] = serde_json::json!({"context":context,"output":(context / 4).clamp(1, 32_000)});
            }
            (m.id.clone(), entry)
        }).collect();
        serde_json::json!({"name":self.name,"npm":"@ai-sdk/openai-compatible","options":{"baseURL":self.base},"models":models})
    }
}

fn folder(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path().app_local_data_dir().map_err(|_| "storage".to_string())
}

fn read<T: serde::de::DeserializeOwned + Default>(file: &Path) -> T {
    fs::read(file).ok().and_then(|data| serde_json::from_slice(&data).ok()).unwrap_or_default()
}

fn write(file: &Path, value: &impl Serialize) -> Result<(), String> {
    let dir = file.parent().ok_or("storage")?;
    fs::create_dir_all(dir).map_err(|_| "storage")?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "storage")?;
    serde_json::to_writer(&mut temp, value).map_err(|_| "storage")?;
    temp.persist(file).map_err(|_| "storage")?;
    Ok(())
}

pub fn load(app: &tauri::AppHandle) -> Servers {
    folder(app).map(|dir| read(&dir.join("servers.json"))).unwrap_or_default()
}

fn change(app: &tauri::AppHandle, job: impl FnOnce(&mut Servers)) -> Result<(), String> {
    let _lock = STORAGE.lock().map_err(|_| "storage")?;
    let file = folder(app)?.join("servers.json");
    let mut all: Servers = read(&file);
    let before = all.clone();
    job(&mut all);
    if all == before { return Ok(()); }
    write(&file, &all)
}

pub fn forget(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    change(app, |all| { all.remove(id); })
}

// This computer and private networks. Only there a key may travel without encryption.
fn nearby(host: &str) -> bool {
    let host = host.trim_matches(['[', ']']);
    if host.eq_ignore_ascii_case("localhost") { return true; }
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private() || (ip.octets()[0] == 100 && ip.octets()[1] & 0xc0 == 64),
        Ok(std::net::IpAddr::V6(ip)) => ip.is_loopback(),
        Err(_) => false,
    }
}

// People paste whatever the service shows: a bare host, a full request address or a line of an example.
fn address(text: &str) -> Result<Url, String> {
    let text = text.trim();
    let start = text.find("https://").or_else(|| text.find("http://"));
    let word = text[start.unwrap_or(0)..].split(|c: char| c.is_whitespace() || "\"'`<>,;\\".contains(c)).next().unwrap_or("");
    if word.is_empty() || word.len() > 500 { return Err("address".into()); }
    let mut url = if start.is_some() { Url::parse(word) } else {
        let bare = Url::parse(&format!("http://{word}")).map_err(|_| "address")?;
        if bare.host_str().is_some_and(nearby) { Ok(bare) } else { Url::parse(&format!("https://{word}")) }
    }.map_err(|_| "address")?;
    let host = url.host_str().ok_or("address")?.to_owned();
    if !nearby(&host) && (!host.contains('.') || host.ends_with('.')) { return Err("address".into()); }
    if !url.username().is_empty() || url.password().is_some() { return Err("address".into()); }
    if url.scheme() != "https" && !nearby(&host) { return Err("insecure".into()); }
    url.set_query(None);
    url.set_fragment(None);
    let mut path = url.path().trim_end_matches('/').to_owned();
    for tail in ["/chat/completions", "/completions", "/responses", "/messages", "/models"] {
        if let Some(rest) = path.strip_suffix(tail) { path = rest.trim_end_matches('/').to_owned(); break; }
    }
    url.set_path(&path);
    Ok(url)
}

// Most services answer under /v1 and people often leave it out.
fn bases(url: &Url) -> Vec<String> {
    let base = url.as_str().trim_end_matches('/').to_owned();
    let versioned = url.path().split('/').any(|part| part.strip_prefix('v').is_some_and(|v| v.starts_with(|c: char| c.is_ascii_digit())));
    if versioned { vec![base] } else { vec![format!("{base}/v1"), base] }
}

fn number(value: &Value) -> Option<f64> {
    value.as_f64().or_else(|| value.as_str()?.trim().parse().ok()).filter(|n| n.is_finite() && *n >= 0.0)
}

fn valid_model(id: &str) -> bool {
    (1..=200).contains(&id.len()) && id.chars().all(|c| c.is_ascii_graphic() && !"\"'\\{}".contains(c))
}

// Models that cannot hold a chat only get in the way.
fn chats(id: &str) -> bool {
    let id = id.to_lowercase();
    !["embed", "whisper", "tts", "transcribe", "rerank", "moderation", "dall-e", "image", "stable-diffusion", "flux", "sora", "veo-"]
        .iter().any(|word| id.contains(word))
}

fn models(list: &Value) -> Option<Vec<Model>> {
    let rows = list.as_array().or_else(|| list["data"].as_array()).or_else(|| list["models"].as_array())?;
    let mut seen = BTreeSet::new();
    Some(rows.iter().filter_map(|row| {
        let id = row.as_str().or_else(|| row["id"].as_str()).or_else(|| row["name"].as_str())?;
        if !valid_model(id) || !chats(id) || !seen.insert(id.to_owned()) { return None; }
        let name = row["display_name"].as_str().or_else(|| row["name"].as_str())
            .filter(|n| (1..=120).contains(&n.trim().len()) && !n.contains(char::is_control)).unwrap_or(id);
        let context = ["context_length", "context_window", "max_model_len"].iter()
            .find_map(|key| row[*key].as_u64()).filter(|n| (1024..=100_000_000).contains(n));
        // The common form of a price is dollars for one token.
        let price = number(&row["pricing"]["prompt"]).zip(number(&row["pricing"]["completion"]))
            .map(|(a, b)| (a * 1e6, b * 1e6)).filter(|(a, b)| *a < 10_000.0 && *b < 10_000.0);
        Some(Model { id: id.to_owned(), name: name.trim().to_owned(), context, price })
    }).take(MAX_MODELS).collect())
}

fn client(seconds: u64) -> Result<Client, String> {
    // A redirect could carry the key to another place.
    Client::builder().timeout(Duration::from_secs(seconds)).redirect(redirect::Policy::none())
        .user_agent("NeoVan").build().map_err(|_| "offline".into())
}

async fn body(mut res: reqwest::Response, limit: usize) -> Option<Value> {
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.ok()? {
        if data.len() + chunk.len() > limit { return None; }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data).ok()
}

async fn find(url: &Url, key: Option<&str>) -> Result<(String, Vec<Model>), String> {
    let client = client(15)?;
    let mut problem = "offline";
    for base in bases(url) {
        let mut ask = client.get(format!("{base}/models"));
        if let Some(key) = key { ask = ask.bearer_auth(key); }
        let Ok(res) = ask.send().await else { continue };
        let status = res.status().as_u16();
        let json = res.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|v| v.contains("json"));
        // Protection pages also answer 403, but they say nothing about the key.
        if status == 401 || (status == 403 && json) { return Err(if key.is_some() { "denied" } else { "needkey" }.into()); }
        problem = "list";
        if status != 200 { continue; }
        if let Some(found) = body(res, MAX_LIST).await.as_ref().and_then(models).filter(|m| !m.is_empty()) { return Ok((base, found)); }
    }
    Err(problem.into())
}

// The same address keeps its id. Another address on a known host gets the next one.
fn id_for(all: &Servers, url: &Url, base: &str) -> String {
    if let Some((id, _)) = all.iter().find(|(_, s)| s.base == base) { return id.clone(); }
    let mut host = url.host_str().unwrap_or("server").to_ascii_lowercase();
    if let Some(port) = url.port() { host = format!("{host}-{port}"); }
    let slug: String = host.chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' { c } else { '-' }).take(50).collect();
    let first = format!("my-{slug}");
    if !all.contains_key(&first) { return first; }
    (2..).map(|n| format!("{first}-{n}")).find(|id| !all.contains_key(id)).unwrap_or(first)
}

fn title(url: &Url) -> String {
    let host = url.host_str().unwrap_or("server");
    let host = host.strip_prefix("api.").or_else(|| host.strip_prefix("www.")).unwrap_or(host);
    url.port().map_or(host.to_owned(), |port| format!("{host}:{port}"))
}

// Checks the address and the key first, so nothing broken is ever stored.
#[tauri::command]
pub async fn server_add(
    app: tauri::AppHandle, engines: tauri::State<'_, crate::opencode::Local>, address: String, key: Option<String>, model: Option<String>,
) -> Result<usize, String> {
    let url = self::address(&address)?;
    let key = key.map(|k| k.trim().to_owned()).filter(|k| !k.is_empty());
    if key.as_ref().is_some_and(|k| !crate::providers::valid_key(k)) { return Err("key".into()); }
    let model = model.map(|m| m.trim().to_owned()).filter(|m| !m.is_empty());
    let (base, models) = match model {
        Some(id) if !valid_model(&id) => return Err("model".into()),
        Some(id) => (bases(&url).remove(0), vec![Model { name: id.clone(), id, context: None, price: None }]),
        None => find(&url, key.as_deref()).await?,
    };
    let count = models.len();
    let id = id_for(&load(&app), &url, &base);
    change(&app, |all| { all.insert(id.clone(), Server { name: title(&url), base, models }); })?;
    // The engine wants some key even where the server does not.
    if let Err(error) = crate::providers::store(&app, &id, key.as_deref().unwrap_or("local")) {
        let _ = forget(&app, &id);
        return Err(error);
    }
    engines.stop();
    Ok(count)
}

#[tauri::command]
pub async fn server_refresh(app: tauri::AppHandle, engines: tauri::State<'_, crate::opencode::Local>, id: String) -> Result<usize, String> {
    let server = load(&app).remove(&id).ok_or("address")?;
    let url = Url::parse(&server.base).map_err(|_| "address")?;
    let key = crate::providers::first_key(&app, &id);
    let (base, models) = find(&url, key.as_deref().filter(|k| *k != "local")).await?;
    let count = models.len();
    change(&app, |all| if let Some(server) = all.get_mut(&id) { server.base = base; server.models = models; })?;
    engines.stop();
    Ok(count)
}

#[derive(Serialize)]
pub struct Shown { name: String, base: String, models: usize }

#[tauri::command]
pub fn servers(app: tauri::AppHandle) -> BTreeMap<String, Shown> {
    load(&app).into_iter().map(|(id, s)| (id, Shown { name: s.name, base: s.base, models: s.models.len() })).collect()
}

fn catalog_prices(raw: &Value) -> Prices {
    let mut prices = Prices::new();
    for (provider, entry) in raw.as_object().into_iter().flatten() {
        for (model, info) in entry["models"].as_object().into_iter().flatten() {
            if let Some(price) = number(&info["cost"]["input"]).zip(number(&info["cost"]["output"])) {
                prices.insert(format!("{provider}/{model}"), price);
            }
        }
    }
    prices
}

// Prices of the connected providers. The public catalog is read at most once a day, without keys
// or names of the user's providers. "refresh: false" answers at once from the saved copy.
#[tauri::command]
pub async fn model_prices(app: tauri::AppHandle, refresh: bool) -> Result<Prices, String> {
    let file = folder(&app)?.join("prices.json");
    let fresh = fs::metadata(&file).and_then(|m| m.modified()).ok()
        .and_then(|at| SystemTime::now().duration_since(at).ok()).is_some_and(|age| age < Duration::from_secs(86_400));
    if refresh && !fresh {
        if let Ok(res) = client(90)?.get(PRICES).send().await {
            if res.status().is_success() {
                let prices = body(res, MAX_PRICES).await.map(|raw| catalog_prices(&raw)).unwrap_or_default();
                if !prices.is_empty() { write(&file, &prices)?; }
            }
        }
    }
    let mut ids = crate::providers::connected(&app);
    ids.insert("opencode".into());
    let mut prices: Prices = read(&file);
    prices.retain(|id, _| id.split_once('/').is_some_and(|(provider, _)| ids.contains(provider)));
    for (id, server) in load(&app) {
        prices.extend(server.models.into_iter().filter_map(|m| Some((format!("{id}/{}", m.id), m.price?))));
    }
    Ok(prices)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn any_pasted_form_of_an_address_is_understood() {
        let base = |text: &str| address(text).map(|url| bases(&url).remove(0));
        for text in ["https://api.demo.org/v1", " https://api.demo.org/v1/ ", "api.demo.org", "https://api.demo.org", "api.demo.org/v1/chat/completions",
            "https://api.demo.org/v1/models?x=1#y", "base_url=\"https://api.demo.org/v1\",", "curl https://api.demo.org/v1/chat/completions -H x"] {
            assert_eq!(base(text).unwrap(), "https://api.demo.org/v1", "{text}");
        }
        assert_eq!(base("localhost:1234").unwrap(), "http://localhost:1234/v1");
        assert_eq!(base("192.168.1.5:8080/v1").unwrap(), "http://192.168.1.5:8080/v1");
        assert_eq!(base("https://demo.org/paid/v1").unwrap(), "https://demo.org/paid/v1");
        assert_eq!(base("http://api.demo.org/v1").unwrap_err(), "insecure");
        for bad in ["", "hello", "https://", "https://me:pass@demo.org/v1", "my key is here"] { assert_eq!(base(bad).unwrap_err(), "address", "{bad}"); }
    }

    #[test]
    fn model_lists_of_different_servers_are_read() {
        let found = models(&json!({"data":[{"id":"a/chat","context_length":64000,"pricing":{"prompt":"0.0000002","completion":"0.000001"}},
            {"id":"a/chat"},{"id":"text-embedding-3"},{"id":"bad id"},{"id":"b","display_name":"B model","pricing":{"prompt":"-1","completion":"-1"}}]})).unwrap();
        assert_eq!(found.iter().map(|m| (m.id.as_str(), m.name.as_str())).collect::<Vec<_>>(), [("a/chat", "a/chat"), ("b", "B model")]);
        let (a, b) = found[0].price.unwrap();
        assert!((a - 0.2).abs() < 1e-9 && (b - 1.0).abs() < 1e-9 && found[1].price.is_none());
        assert_eq!(models(&json!({"models":[{"name":"llama"}]})).unwrap()[0].id, "llama");
        assert!(models(&json!({"error":"x"})).is_none());
        let config = Server { name: "Demo".into(), base: "https://demo.org/v1".into(), models: found }.config();
        assert_eq!(config["options"]["baseURL"], "https://demo.org/v1");
        assert_eq!(config["models"]["a/chat"]["limit"], json!({"context":64000,"output":16000}));
        assert!(config["models"]["b"].get("limit").is_none());
    }

    #[test]
    fn one_address_has_one_id() {
        let url = address("https://api.demo.org/v1").unwrap();
        let mut all = Servers::new();
        let id = id_for(&all, &url, "https://api.demo.org/v1");
        assert_eq!((id.as_str(), title(&url).as_str()), ("my-api.demo.org", "demo.org"));
        all.insert(id.clone(), Server { name: "x".into(), base: "https://api.demo.org/v1".into(), models: vec![] });
        assert_eq!(id_for(&all, &url, "https://api.demo.org/v1"), id);
        assert_eq!(id_for(&all, &url, "https://api.demo.org/paid/v1"), "my-api.demo.org-2");
        assert_eq!(id_for(&all, &address("localhost:1234").unwrap(), "http://localhost:1234/v1"), "my-localhost-1234");
    }

    #[test]
    fn prices_come_only_from_stated_numbers() {
        let prices = catalog_prices(&json!({"groq":{"models":{"a/b":{"cost":{"input":0.1,"output":0.2}},"c":{},"d":{"cost":{"input":0,"output":0}}}},"x":{}}));
        assert_eq!(prices, Prices::from([("groq/a/b".into(), (0.1, 0.2)), ("groq/d".into(), (0.0, 0.0))]));
    }

    #[test]
    fn a_server_is_checked_before_it_is_kept() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || for stream in listener.incoming().flatten() {
            let mut stream = stream;
            let mut data = [0; 4096];
            let n = stream.read(&mut data).unwrap_or(0);
            let ask = String::from_utf8_lossy(&data[..n]).to_lowercase();
            let (status, body) = if !ask.starts_with("get /v1/models ") { ("404 Not Found", "{}") }
                else if ask.contains("authorization: bearer good") { ("200 OK", r#"{"data":[{"id":"one"}]}"#) }
                else { ("401 Unauthorized", "{}") };
            let _ = write!(stream, "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        });
        let url = address(&format!("localhost:{port}")).unwrap();
        let find = |url: &Url, key| tauri::async_runtime::block_on(super::find(url, key));
        let (base, list) = find(&url, Some("good")).unwrap();
        assert_eq!((base, list[0].id.as_str()), (format!("http://localhost:{port}/v1"), "one"));
        assert_eq!(find(&url, Some("wrong")).unwrap_err(), "denied");
        assert_eq!(find(&url, None).unwrap_err(), "needkey");
        assert_eq!(find(&address(&format!("localhost:{port}/v9")).unwrap(), Some("good")).unwrap_err(), "list");
    }
}
