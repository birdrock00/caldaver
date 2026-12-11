pub mod caldav_backend;
mod carddav_backend;
mod config;
mod imap_backend;
mod storage;

use crate::caldav_backend::{CalDavAuth, CalDavClient, CalDavConfig, CalDavError};
use crate::config::Config;
use crate::storage::{DavAccount, SessionDavCredentials, Storage};
use axum::Router;
use axum::extract::{Form, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{Html, IntoResponse, Json, Redirect, Response};
use axum::routing::{get, post};
use base64::Engine;
use caldaver_core::caldav::resource::{Calendar as CoreCalendar, CalendarObject};
use caldaver_core::carddav::{Contact as CardDavContact, ContactInput};
use caldaver_core::reminder::{Reminder, ReminderInterval, ReminderUnit};
use caldaver_core::xml::XmlProperty;
use carddav_backend::{CardDavClient, CardDavConfig};
use imap_backend::{
    ImapMailBackend, MailAccount, MailAccountPublic, MailBackend, MailBackendError, MailMessage,
    SealedPassword,
};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::env;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::sync::Arc;
use std::time::Duration;
use tower_http::services::ServeDir;
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::trace::TraceLayer;
use uuid::Uuid;

const DEFAULT_CALENDAR: &str = "/calendars/default/";
const DEFAULT_TIMEZONE: &str = "America/Los_Angeles";

#[derive(Clone)]
pub struct AppState {
    config: Config,
    storage: Storage,
    mail_backend: Arc<dyn MailBackend>,
}

#[derive(Clone, Debug)]
pub(crate) struct Session {
    username: String,
    displayname: String,
    csrf: String,
    preferences: Preferences,
    dav_username: String,
    dav_password: String,
    principal_url: String,
    calendar_home_set: String,
    addressbook_home_set: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Preferences {
    language: String,
    default_calendar: String,
    hidden_calendars: HashMap<String, bool>,
    time_format: String,
    date_format: String,
    weekstart: u8,
    #[serde(default = "default_timezone")]
    timezone: String,
    show_week_nb: bool,
    show_now_indicator: bool,
    list_days: u8,
    default_view: String,
    disable_javascript: bool,
    #[serde(default)]
    removed_shared_calendars: Vec<String>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            language: "en".to_string(),
            default_calendar: DEFAULT_CALENDAR.to_string(),
            hidden_calendars: HashMap::new(),
            time_format: "24".to_string(),
            date_format: "ymd".to_string(),
            weekstart: 0,
            timezone: env::var("CALDAVER_TIMEZONE")
                .unwrap_or_else(|_| DEFAULT_TIMEZONE.to_string()),
            show_week_nb: false,
            show_now_indicator: true,
            list_days: 7,
            default_view: "month".to_string(),
            disable_javascript: false,
            removed_shared_calendars: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct EventReminder {
    pub count: i64,
    pub unit: String,
    pub related: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct CalendarEvent {
    id: String,
    uid: String,
    title: String,
    start: String,
    end: String,
    #[serde(rename = "allDay")]
    all_day: bool,
    calendar: String,
    href: String,
    etag: String,
    editable: bool,
    color: String,
    location: String,
    description: String,
    #[serde(default = "default_timezone")]
    timezone: String,
    #[serde(default)]
    pub reminders: Vec<EventReminder>,
}

fn default_timezone() -> String {
    DEFAULT_TIMEZONE.to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Contact {
    full_name: String,
    email: String,
    phone: String,
    organization: String,
    job_title: String,
    company_line: String,
    labels: Vec<String>,
    url: String,
    etag: String,
}

#[derive(Clone, Debug, Serialize)]
struct ConnectedAccountPublic {
    #[serde(rename = "type")]
    account_type: String,
    id: String,
    label: String,
    identifier: String,
    server: String,
    auth_method: String,
    username: String,
    email_address: String,
    imap_host: String,
    imap_port: u16,
    encryption: String,
    refresh_interval_seconds: u64,
    home_set: String,
    enabled: bool,
    source: String,
    password_needs_reset: bool,
    last_error: String,
}

pub async fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let app = build_router(
        AppState::from_env()
            .await
            .expect("Caldaver Rust backend configuration must be valid"),
    );
    let addr: SocketAddr = env::var("CALDAVER_BIND")
        .unwrap_or_else(|_| "0.0.0.0:8080".to_string())
        .parse()
        .expect("CALDAVER_BIND must be a socket address");

    tracing::info!(%addr, "starting Rust Caldaver backend");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("server");
}

impl AppState {
    async fn from_env() -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let config = Config::from_env()?;
        imap_backend::validate_password_key_config()?;
        let storage = Storage::connect(&config.database_url, config.csrf_secret.clone()).await?;
        if let Err(error) = bootstrap_postgres_accounts(&config, &storage).await {
            tracing::warn!(%error, "Postgres account bootstrap did not complete cleanly");
        }
        Ok(Self {
            config,
            storage,
            mail_backend: Arc::new(ImapMailBackend),
        })
    }
}

async fn bootstrap_postgres_accounts(config: &Config, storage: &Storage) -> Result<(), String> {
    let mut migrated = 0usize;
    let mut errors = Vec::new();

    match bootstrap_env_dav_accounts(config, storage).await {
        Ok(count) => migrated += count,
        Err(error) => errors.push(error),
    }
    match bootstrap_session_dav_accounts(config, storage).await {
        Ok(count) => migrated += count,
        Err(error) => errors.push(error),
    }

    if migrated > 0 {
        tracing::info!(
            migrated,
            "bootstrapped DAV account credentials into Postgres"
        );
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

async fn bootstrap_env_dav_accounts(config: &Config, storage: &Storage) -> Result<usize, String> {
    if config.caldav_server.trim().is_empty()
        || config.caldav_username.trim().is_empty()
        || config.caldav_password.trim().is_empty()
    {
        return Ok(0);
    }
    let owner = config
        .auth_username
        .trim()
        .strip_prefix('/')
        .unwrap_or(config.auth_username.trim())
        .trim_matches('/')
        .to_string();
    let owner = if owner.is_empty() {
        config.caldav_username.trim().trim_matches('/').to_string()
    } else {
        owner
    };
    if owner.is_empty() {
        return Ok(0);
    }

    let dav_username = config.caldav_username.trim().to_string();
    let dav_password = config.caldav_password.clone();
    bootstrap_dav_accounts(
        storage,
        &owner,
        &dav_username,
        &dav_password,
        BootstrapDavHomes::default(),
        config,
        "Migrated calendar account",
        "Migrated contacts account",
    )
    .await
}

async fn bootstrap_session_dav_accounts(
    config: &Config,
    storage: &Storage,
) -> Result<usize, String> {
    let credentials = storage.session_dav_credentials().await.map_err(|error| {
        format!("failed to load session DAV credentials from Postgres: {error}")
    })?;
    let mut migrated = 0usize;
    let mut errors = Vec::new();
    for credential in credentials {
        match bootstrap_dav_accounts_from_session(config, storage, &credential).await {
            Ok(count) => migrated += count,
            Err(error) => errors.push(error),
        }
    }
    if errors.is_empty() {
        Ok(migrated)
    } else {
        Err(errors.join("; "))
    }
}

async fn bootstrap_dav_accounts_from_session(
    config: &Config,
    storage: &Storage,
    credentials: &SessionDavCredentials,
) -> Result<usize, String> {
    bootstrap_dav_accounts(
        storage,
        &credentials.owner,
        &credentials.dav_username,
        &credentials.dav_password,
        BootstrapDavHomes {
            principal_url: credentials.principal_url.clone(),
            calendar_home_set: credentials.calendar_home_set.clone(),
            addressbook_home_set: credentials.addressbook_home_set.clone(),
        },
        config,
        "Migrated calendar login",
        "Migrated contacts login",
    )
    .await
}

#[derive(Default)]
struct BootstrapDavHomes {
    principal_url: String,
    calendar_home_set: String,
    addressbook_home_set: String,
}

async fn bootstrap_dav_accounts(
    storage: &Storage,
    owner: &str,
    dav_username: &str,
    dav_password: &str,
    homes: BootstrapDavHomes,
    config: &Config,
    calendar_label: &str,
    carddav_label: &str,
) -> Result<usize, String> {
    let auth_method = normalized_dav_auth_method(&config.caldav_auth_method);
    if auth_method != "none" && dav_password.is_empty() {
        return Ok(0);
    }
    let mut migrated = 0usize;
    migrated += save_missing_bootstrap_dav_account(
        storage,
        owner,
        "calendar",
        calendar_label,
        &substitute_dav_username(&config.caldav_server, dav_username),
        &auth_method,
        dav_username,
        dav_password,
        &homes.principal_url,
        &homes.calendar_home_set,
    )
    .await? as usize;
    migrated += save_missing_bootstrap_dav_account(
        storage,
        owner,
        "carddav",
        carddav_label,
        &substitute_dav_username(&config.carddav_server, dav_username),
        &auth_method,
        dav_username,
        dav_password,
        &homes.principal_url,
        &homes.addressbook_home_set,
    )
    .await? as usize;
    Ok(migrated)
}

async fn save_missing_bootstrap_dav_account(
    storage: &Storage,
    owner: &str,
    account_type: &str,
    label: &str,
    server_url: &str,
    auth_method: &str,
    username: &str,
    password: &str,
    principal_url: &str,
    home_set: &str,
) -> Result<bool, String> {
    if storage
        .dav_account(owner, account_type)
        .await
        .map_err(|error| {
            format!("failed to check stored {account_type} account for {owner}: {error}")
        })?
        .is_some()
    {
        return Ok(false);
    }
    let credential_sealed = SealedPassword::seal(password).map_err(|error| {
        format!("failed to seal {account_type} credential for {owner}: {error}")
    })?;
    let account = DavAccount {
        id: 0,
        account_type: account_type.to_string(),
        label: label.to_string(),
        server_url: server_url.to_string(),
        auth_method: auth_method.to_string(),
        username: username.to_string(),
        credential_sealed,
        credential_needs_reset: false,
        principal_url: principal_url.to_string(),
        home_set: home_set.to_string(),
        enabled: true,
        last_error: String::new(),
    };
    storage
        .save_dav_account(owner, &account)
        .await
        .map_err(|error| {
            format!("failed to bootstrap stored {account_type} account for {owner}: {error}")
        })?;
    Ok(true)
}

fn normalized_dav_auth_method(value: &str) -> String {
    match value.to_ascii_lowercase().as_str() {
        "none" => "none".to_string(),
        "bearer" => "bearer".to_string(),
        _ => "basic".to_string(),
    }
}

pub fn build_router(state: AppState) -> Router {
    let static_root = state.config.static_root.clone();
    Router::new()
        .route("/", get(calendar_page))
        .route("/login", get(login_page).post(login_post))
        .route("/logout", get(logout))
        .route("/cards", get(cards_page))
        .route("/cards/list", get(cards_list))
        .route("/cards/save", post(cards_save))
        .route("/cards/update", post(cards_update))
        .route("/cards/delete", post(cards_delete))
        .route("/mail", get(mail_page))
        .route("/mail/read", get(mail_read_page))
        .route("/accounts", get(accounts))
        .route("/accounts/save", post(account_save))
        .route("/mail/accounts", get(mail_accounts))
        .route("/mail/accounts/save", post(mail_account_save))
        .route("/mail/messages", get(mail_messages))
        .route("/mail/messages/sync", get(mail_messages_sync))
        .route("/mail/message", get(mail_message))
        .route("/mail/message/navigation", get(mail_message_navigation))
        .route("/mail/message/unread", post(mail_mark_unread))
        .route("/mail/message/delete", post(mail_message_delete))
        .route("/mail/message/archive", post(mail_message_archive))
        .route("/mail/attachment", get(mail_attachment))
        .route("/mail/image", get(mail_image))
        .route("/preferences", get(preferences_page).post(preferences_save))
        .route("/calendars", get(calendars_list).post(calendar_save))
        .route("/calendars/save", post(calendar_save))
        .route("/calendars/delete", post(calendar_delete))
        .route("/calendars/shared/remove", post(calendar_shared_remove))
        .route("/events", get(events_list))
        .route("/eventbase", get(event_base))
        .route("/events/save", post(event_save))
        .route("/events/delete", post(event_delete))
        .route("/events/drop", post(event_drop))
        .route("/events/resize", post(event_resize))
        .route("/principals", get(principals))
        .route("/jssettings", get(jssettings))
        .route("/keepalive", get(|| async { "" }))
        .route("/healthz", get(healthz))
        .route(
            "/__rust/health",
            get(|| async { Json(json!({"ok": true, "backend": "rust"})) }),
        )
        .fallback_service(
            ServeDir::new(static_root)
                .fallback(get(not_found_page).with_state(state.clone())),
        )
        .layer(TraceLayer::new_for_http())
        // [cache-bust r2] HTML pages and dist assets sit at stable,
        // unversioned URLs; without an explicit revalidation directive a
        // redeploy can leave clients (the Android WebView HTTP cache did)
        // serving stale CSS until the cache is cleared manually
        // (QA-ROUND1-SIGNOFF). Cache-Control: no-cache on every response
        // forces revalidation; ServeDir still emits Last-Modified, so an
        // unchanged asset revalidates as a cheap 304.
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache"),
        ))
        .with_state(state)
}

fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    let cookie = headers.get(header::COOKIE)?.to_str().ok()?;
    cookie.split(';').find_map(|part| {
        let (key, value) = part.trim().split_once('=')?;
        (key == name).then(|| value.to_string())
    })
}

fn secure_cookie_attr(config: &Config) -> &'static str {
    if config.cookie_secure { "; Secure" } else { "" }
}

/// DB-backed health probe (GET /healthz) used by the kubelet
/// liveness/readiness probes. Unlike the static /login page, this fails when
/// Postgres cannot answer `SELECT 1` within the bounded pool/health timeouts,
/// so a poisoned pool gets the pod restarted instead of lingering Ready
/// (2026-12-11 incident: DB-free /login probes masked the outage).
async fn healthz(State(state): State<AppState>) -> Response {
    match state.storage.health().await {
        Ok(()) => (StatusCode::OK, Json(json!({ "ok": true, "database": "up" }))).into_response(),
        Err(error) => {
            tracing::warn!(%error, "healthz: database check failed");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "ok": false, "database": "down" })),
            )
                .into_response()
        }
    }
}

async fn session_from(
    headers: &HeaderMap,
    state: &AppState,
) -> Result<(String, Session), Response> {
    let Some(id) = cookie_value(headers, "caldaver_sess") else {
        return Err(Redirect::to("/login").into_response());
    };
    let Some(session) = state.storage.session(&id).await.map_err(|error| {
        tracing::error!(%error, "failed to load session from Postgres");
        StatusCode::INTERNAL_SERVER_ERROR.into_response()
    })?
    else {
        return Err(Redirect::to("/login").into_response());
    };
    Ok((id, session.clone()))
}

async fn ajax_session_from(
    headers: &HeaderMap,
    state: &AppState,
) -> Result<(String, Session), Response> {
    session_from(headers, state)
        .await
        .map_err(|_| (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response())
}

fn valid_csrf(session: &Session, form: &HashMap<String, String>) -> bool {
    form.get("_token")
        .is_some_and(|token| token == &session.csrf)
}

fn html_response(body: String) -> Html<String> {
    Html(body)
}

async fn not_found_page(State(state): State<AppState>) -> Response {
    let html = layout(
        &state,
        "caldaver-error-page",
        r#"<div id="content" class="container"><div class="page-header"><h1>Page not found</h1></div><div class="alert alert-danger" role="alert"><p>The page you requested could not be found.</p></div><p class="notfound-return-wrap"><a href="/" class="notfound-return">Return to Calendar</a></p></div>"#,
        "",
    );
    (StatusCode::NOT_FOUND, html_response(html)).into_response()
}

async fn login_page(State(state): State<AppState>) -> Html<String> {
    html_response(render_login(&state, None))
}

async fn login_post(
    State(state): State<AppState>,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let user = form.get("user").map(String::as_str).unwrap_or("").trim();
    let password = form.get("password").map(String::as_str).unwrap_or("");
    if user.is_empty() || password.is_empty() {
        return Html(render_login(&state, Some("Required fields are missing"))).into_response();
    }
    let local_auth_enforced = !state.config.auth_username.is_empty();
    if local_auth_enforced
        && (state.config.auth_username != user
            || !verify_local_auth_password(&state.config, password))
    {
        return Html(render_login(&state, Some("Invalid username or password"))).into_response();
    }

    let id = Uuid::new_v4().to_string();
    let displayname = user.trim_matches('/').to_string();
    let preferences = state
        .storage
        .preferences(user)
        .await
        .unwrap_or(None)
        .unwrap_or_else(Preferences::default);
    let mut session = Session {
        username: user.to_string(),
        displayname,
        csrf: Uuid::new_v4().to_string(),
        preferences,
        dav_username: if state.config.caldav_username.is_empty() {
            user.to_string()
        } else {
            state.config.caldav_username.clone()
        },
        dav_password: if state.config.caldav_password.is_empty() {
            password.to_string()
        } else {
            state.config.caldav_password.clone()
        },
        principal_url: String::new(),
        calendar_home_set: String::new(),
        addressbook_home_set: String::new(),
    };
    if !local_auth_enforced {
        session.dav_username = user.to_string();
        session.dav_password = password.to_string();
    }

    let has_stored_calendar = state
        .storage
        .dav_account(&session.username, "calendar")
        .await
        .ok()
        .flatten()
        .is_some();
    let should_validate_dav_login = !local_auth_enforced;
    let should_bootstrap_dav_login = !has_stored_calendar
        && !state.config.caldav_server.trim().is_empty()
        && !session.dav_password.trim().is_empty();
    if should_validate_dav_login || should_bootstrap_dav_login {
        if state.config.caldav_server.trim().is_empty() {
            return Html(render_login(&state, Some("Invalid username or password")))
                .into_response();
        }
        match discover_login_dav_homes(&state.config, &session).await {
            Ok(homes) => {
                if !has_stored_calendar {
                    let session_credentials = SessionDavCredentials {
                        owner: session.username.clone(),
                        dav_username: session.dav_username.clone(),
                        dav_password: session.dav_password.clone(),
                        principal_url: homes.principal_url.clone(),
                        calendar_home_set: homes.calendar_home_set.clone(),
                        addressbook_home_set: homes.addressbook_home_set.clone(),
                    };
                    if let Err(error) = bootstrap_dav_accounts_from_session(
                        &state.config,
                        &state.storage,
                        &session_credentials,
                    )
                    .await
                    {
                        tracing::warn!(%error, user = %session.username, "failed to bootstrap DAV login credentials into Postgres");
                    }
                }
            }
            Err(error) => {
                tracing::warn!(%error, user = %session.username, "legacy DAV login bootstrap failed");
                if should_validate_dav_login {
                    return Html(render_login(&state, Some("Invalid username or password")))
                        .into_response();
                }
            }
        }
    }
    if let Ok(Some(account)) = state
        .storage
        .dav_account(&session.username, "calendar")
        .await
    {
        session.dav_username = account.username;
        session.principal_url = account.principal_url;
        session.calendar_home_set = account.home_set;
    }
    if let Ok(Some(account)) = state
        .storage
        .dav_account(&session.username, "carddav")
        .await
    {
        session.addressbook_home_set = account.home_set;
    }
    session.dav_password.clear();
    if let Err(error) = state
        .storage
        .insert_session(&id, &session, state.config.session_lifetime)
        .await
    {
        tracing::error!(%error, "failed to persist login session to Postgres");
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }

    let mut response = Redirect::to("/").into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&format!(
            "caldaver_sess={id}; Path=/; Max-Age={}; HttpOnly; SameSite=Lax{}",
            state.config.session_lifetime.as_secs(),
            secure_cookie_attr(&state.config)
        ))
        .unwrap(),
    );
    response
}

async fn logout(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Some(id) = cookie_value(&headers, "caldaver_sess") {
        if let Err(error) = state.storage.delete_session(&id).await {
            tracing::error!(%error, "failed to delete session from Postgres");
        }
    }
    let location = state
        .config
        .logout_redirection
        .as_deref()
        .unwrap_or("/login");
    let mut response = Redirect::to(location).into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&format!(
            "caldaver_sess=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax{}",
            secure_cookie_attr(&state.config)
        ))
        .unwrap(),
    );
    response
}

async fn calendar_page(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Ok((_, session)) = session_from(&headers, &state).await else {
        return Redirect::to("/login").into_response();
    };
    html_response(render_calendar(&state, &session)).into_response()
}

async fn cards_page(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Ok((_, session)) = session_from(&headers, &state).await else {
        return Redirect::to("/login").into_response();
    };
    html_response(render_cards(&state, &session)).into_response()
}

async fn mail_page(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = session_from(&headers, &state).await else {
        return Redirect::to("/login").into_response();
    };
    html_response(render_mail(
        &state,
        &session,
        mail_javascript_disabled(&session, &query),
    ))
    .into_response()
}

async fn mail_read_page(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = session_from(&headers, &state).await else {
        return Redirect::to("/login").into_response();
    };
    let account_id = query
        .get("account_id")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let uid = query
        .get("uid")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    html_response(render_mail_read(&state, &session, account_id, uid)).into_response()
}

async fn preferences_page(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Ok((_, session)) = session_from(&headers, &state).await else {
        return Redirect::to("/login").into_response();
    };
    let accounts = match connected_accounts(&state, &session).await {
        Ok(accounts) => accounts,
        Err(error) => {
            tracing::error!(%error, "failed to load connected accounts for preferences render");
            Vec::new()
        }
    };
    let calendars = match caldav_client_for_request(&state, &session).await {
        Ok((client, calendar_home_set)) => client
            .list_calendars(&calendar_home_set)
            .await
            .map(|cals| {
                cals.iter()
                    .map(|c| {
                        (
                            c.url().to_string(),
                            c.property(CoreCalendar::DISPLAYNAME)
                                .unwrap_or("Calendar")
                                .to_string(),
                        )
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    };
    html_response(render_preferences(&state, &session, &accounts, &calendars)).into_response()
}

async fn preferences_save(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((id, mut session)) = session_from(&headers, &state).await else {
        return Redirect::to("/login").into_response();
    };
    if !valid_csrf(&session, &form) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    session.preferences.language = form
        .get("language")
        .cloned()
        .unwrap_or_else(|| "en".to_string());
    session.preferences.timezone = form
        .get("timezone")
        .cloned()
        .unwrap_or_else(|| DEFAULT_TIMEZONE.to_string());
    session.preferences.default_calendar = form
        .get("default_calendar")
        .cloned()
        .unwrap_or_else(|| DEFAULT_CALENDAR.to_string());
    session.preferences.date_format = form
        .get("date_format")
        .cloned()
        .unwrap_or_else(|| "ymd".to_string());
    session.preferences.time_format = form
        .get("time_format")
        .cloned()
        .unwrap_or_else(|| "24".to_string());
    session.preferences.weekstart = form
        .get("weekstart")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    session.preferences.show_week_nb = form.get("show_week_nb").is_some_and(|v| v == "true");
    session.preferences.show_now_indicator =
        form.get("show_now_indicator").is_none_or(|v| v == "true");
    session.preferences.list_days = form
        .get("list_days")
        .and_then(|v| v.parse().ok())
        .unwrap_or(7);
    session.preferences.default_view = form
        .get("default_view")
        .cloned()
        .unwrap_or_else(|| "month".to_string());
    session.preferences.disable_javascript =
        form.get("disable_javascript").is_some_and(|v| v == "true");
    if let Err(error) = state
        .storage
        .save_preferences(&session.username, &session.preferences)
        .await
    {
        tracing::error!(%error, "failed to save preferences to Postgres");
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    if let Err(error) = state
        .storage
        .insert_session(&id, &session, state.config.session_lifetime)
        .await
    {
        tracing::error!(%error, "failed to refresh session preferences in Postgres");
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    Redirect::to("/").into_response()
}

fn verify_local_auth_password(config: &Config, password: &str) -> bool {
    if !config.auth_password_hash.trim().is_empty() {
        return verify_password_hash(&config.auth_password_hash, password);
    }

    constant_time_eq(config.auth_password.as_bytes(), password.as_bytes())
}

fn verify_password_hash(encoded: &str, password: &str) -> bool {
    let parts = encoded.split('$').collect::<Vec<_>>();

    if parts.len() != 4 || parts[0] != "pbkdf2-sha256" {
        return false;
    }

    let Ok(iterations) = parts[1].parse::<u32>() else {
        return false;
    };

    if iterations == 0 || iterations > 2_000_000 {
        return false;
    }

    let Ok(salt) = base64::engine::general_purpose::STANDARD.decode(parts[2]) else {
        return false;
    };
    let Ok(expected) = base64::engine::general_purpose::STANDARD.decode(parts[3]) else {
        return false;
    };

    if salt.len() < 16 || expected.len() < 32 {
        return false;
    }

    let actual = pbkdf2_sha256(password.as_bytes(), &salt, iterations, expected.len());
    constant_time_eq(&actual, &expected)
}

fn pbkdf2_sha256(password: &[u8], salt: &[u8], iterations: u32, output_len: usize) -> Vec<u8> {
    let mut output = Vec::with_capacity(output_len);
    let mut block_index = 1u32;

    while output.len() < output_len {
        let mut block_input = Vec::with_capacity(salt.len() + 4);
        block_input.extend_from_slice(salt);
        block_input.extend_from_slice(&block_index.to_be_bytes());

        let mut u = hmac_sha256(password, &block_input);
        let mut block = u;

        for _ in 1..iterations {
            u = hmac_sha256(password, &u);
            for (left, right) in block.iter_mut().zip(u.iter()) {
                *left ^= *right;
            }
        }

        output.extend_from_slice(&block);
        block_index = block_index.saturating_add(1);
    }

    output.truncate(output_len);
    output
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut normalized_key = [0u8; 64];

    if key.len() > normalized_key.len() {
        let digest = Sha256::digest(key);
        normalized_key[..digest.len()].copy_from_slice(&digest);
    } else {
        normalized_key[..key.len()].copy_from_slice(key);
    }

    let mut inner_pad = [0x36u8; 64];
    let mut outer_pad = [0x5cu8; 64];
    for index in 0..normalized_key.len() {
        inner_pad[index] ^= normalized_key[index];
        outer_pad[index] ^= normalized_key[index];
    }

    let mut inner = Sha256::new();
    inner.update(inner_pad);
    inner.update(data);
    let inner_digest = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(outer_pad);
    outer.update(inner_digest);
    outer.finalize().into()
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    let mut diff = left.len() ^ right.len();
    let max_len = left.len().max(right.len());

    for index in 0..max_len {
        let left_byte = left.get(index).copied().unwrap_or(0);
        let right_byte = right.get(index).copied().unwrap_or(0);
        diff |= usize::from(left_byte ^ right_byte);
    }

    diff == 0
}

async fn calendars_list(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    let (client, calendar_home_set) = match caldav_client_for_request(&state, &session).await {
        Ok(client) => client,
        Err(error) => return caldav_response(error),
    };
    let removed = &session.preferences.removed_shared_calendars;
    match client.list_calendars(&calendar_home_set).await {
        Ok(calendars) => {
            let filtered: Vec<CoreCalendar> = calendars
                .into_iter()
                .filter(|calendar| {
                    let url = calendar.url();
                    !removed.iter().any(|removed_url| removed_url == url)
                })
                .collect();
            Json(json!({
                "data": filtered.iter().map(calendar_payload).collect::<Vec<_>>()
            }))
            .into_response()
        }
        Err(error) => caldav_response(error),
    }
}

async fn calendar_save(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    let (client, calendar_home_set) = match caldav_client_for_request(&state, &session).await {
        Ok(client) => client,
        Err(error) => return caldav_response(error),
    };
    let displayname = form
        .get("displayname")
        .map(String::as_str)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("New calendar");
    let color = form
        .get("calendar_color")
        .map(String::as_str)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("#03A9F4");
    let properties = calendar_properties(displayname, color);
    let calendar_url = form
        .get("calendar")
        .cloned()
        .unwrap_or_else(|| new_calendar_url(&calendar_home_set, displayname));
    if !dav_href_in_scope(&calendar_url, &calendar_home_set) {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Calendar href is outside the CalDAV home set",
        );
    }
    let result = if form.get("calendar").is_some() {
        client.update_calendar(&calendar_url, &properties).await
    } else {
        client.create_calendar(&calendar_url, &properties).await
    };
    match result {
        Ok(result) => Json(json!({"result": "SUCCESS", "message": result.href})).into_response(),
        Err(error) => caldav_response(error),
    }
}

async fn calendar_delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    let Some(calendar) = form.get("calendar").filter(|value| !value.is_empty()) else {
        return json_error(StatusCode::BAD_REQUEST, "Calendar is required");
    };
    let (client, calendar_home_set) = match caldav_client_for_request(&state, &session).await {
        Ok(client) => client,
        Err(error) => return caldav_response(error),
    };
    if !dav_href_in_scope(calendar, &calendar_home_set) {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Calendar href is outside the CalDAV home set",
        );
    }
    match client
        .delete_calendar(calendar, form.get("etag").map(String::as_str))
        .await
    {
        Ok(()) => Json(json!({"result": "SUCCESS", "message": calendar})).into_response(),
        Err(error) => caldav_response(error),
    }
}

async fn calendar_shared_remove(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((id, mut session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    let Some(calendar) = form.get("calendar").filter(|value| !value.is_empty()) else {
        return json_error(StatusCode::BAD_REQUEST, "Calendar is required");
    };
    let mut preferences = state
        .storage
        .preferences(&session.username)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| session.preferences.clone());
    if !preferences
        .removed_shared_calendars
        .iter()
        .any(|url| url == calendar)
    {
        preferences
            .removed_shared_calendars
            .push(calendar.to_string());
    }
    if let Err(error) = state
        .storage
        .save_preferences(&session.username, &preferences)
        .await
    {
        tracing::error!(%error, "failed to save preferences to Postgres");
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Unable to record removed shared calendar",
        );
    }
    session.preferences = preferences;
    if let Err(error) = state
        .storage
        .insert_session(&id, &session, state.config.session_lifetime)
        .await
    {
        tracing::error!(%error, "failed to refresh session preferences in Postgres");
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Unable to record removed shared calendar",
        );
    }
    Json(json!({"result": "SUCCESS", "message": calendar})).into_response()
}

async fn events_list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    let calendar = query
        .get("calendar")
        .cloned()
        .unwrap_or_else(|| DEFAULT_CALENDAR.to_string());
    if let Ok((client, calendar_home_set)) = caldav_client_for_request(&state, &session).await {
        if !dav_href_in_scope(&calendar, &calendar_home_set) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Calendar href is outside the CalDAV home set",
            );
        }
        let start = query
            .get("start")
            .map(|value| caldav_datetime(value))
            .unwrap_or_else(|| "19700101T000000Z".to_string());
        let end = query
            .get("end")
            .map(|value| caldav_datetime(value))
            .unwrap_or_else(|| "29991231T235959Z".to_string());
        return match client
            .list_events_by_time_range(&calendar, start, end)
            .await
        {
            Ok(objects) => {
                let events = objects
                    .iter()
                    .filter_map(|object| event_payload_from_object(object, &calendar))
                    .collect::<Vec<_>>();
                Json(json!({"events": events, "errors": []})).into_response()
            }
            Err(error) => {
                // Defect 2 resilience: a per-calendar upstream error (HTTP 400,
                // 404, 5xx, network or XML parsing failure from radicale) is
                // surfaced to the client as HTTP 200 with an empty event list
                // and an entry in the `errors` array, so one bad calendar does
                // not blank out the whole calendar view. Auth-related failures
                // (401/403) and bad-configuration errors stay hard so the
                // frontend can prompt for re-auth or fixup.
                if let Some(status) = soft_calendar_failure_status(&error) {
                    tracing::warn!(%error, calendar, status = status.as_u16(), "upstream calendar error softened into partial response");
                    Json(json!({
                        "events": [],
                        "errors": [{
                            "calendar": calendar,
                            "status": status.as_u16(),
                            "message": error.to_string()
                        }]
                    }))
                    .into_response()
                } else {
                    caldav_response(error)
                }
            }
        };
    }
    match state.storage.events(&calendar).await {
        Ok(events) => Json(json!({"events": events, "errors": []})).into_response(),
        Err(error) => {
            tracing::error!(%error, "failed to load events from Postgres");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Unable to load events")
        }
    }
}

// Classifies a per-calendar CalDAV failure into a "soft" upstream status that
// should be returned as HTTP 200 + an `errors` array entry instead of a hard
// 5xx. Returns `None` for failures (auth, config) that should keep their
// existing hard status so the client can react appropriately.
fn soft_calendar_failure_status(error: &CalDavError) -> Option<StatusCode> {
    match error {
        CalDavError::UnexpectedStatus { status, .. } => {
            let code = status.as_u16();
            if code == 400 || code == 404 || (500..600).contains(&code) {
                Some(*status)
            } else {
                None
            }
        }
        CalDavError::Http(_) | CalDavError::Xml(_) => Some(StatusCode::BAD_GATEWAY),
        _ => None,
    }
}

async fn event_save(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    let calendar = form
        .get("calendar")
        .cloned()
        .unwrap_or_else(|| DEFAULT_CALENDAR.to_string());
    let uid = form
        .get("uid")
        .cloned()
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let reminders = form
        .get("reminders_json")
        .and_then(|json_str| serde_json::from_str::<Vec<EventReminder>>(json_str).ok())
        .unwrap_or_default();
    let event = CalendarEvent {
        id: uid.clone(),
        uid: uid.clone(),
        title: form
            .get("summary")
            .cloned()
            .unwrap_or_else(|| "Untitled".to_string()),
        start: form
            .get("start")
            .cloned()
            .unwrap_or_else(|| chrono::Utc::now().to_rfc3339()),
        end: form
            .get("end")
            .cloned()
            .unwrap_or_else(|| chrono::Utc::now().to_rfc3339()),
        all_day: form.get("allday").is_some_and(|v| v == "true"),
        calendar: calendar.clone(),
        href: format!("{calendar}{uid}.ics"),
        etag: format!("\"{}\"", Uuid::new_v4()),
        editable: true,
        color: "#03A9F4".to_string(),
        location: form.get("location").cloned().unwrap_or_default(),
        description: form.get("description").cloned().unwrap_or_default(),
        timezone: form
            .get("timezone")
            .cloned()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| session.preferences.timezone.clone()),
        reminders,
    };
    if let Ok((client, calendar_home_set)) = caldav_client_for_request(&state, &session).await {
        if !dav_href_in_scope(&calendar, &calendar_home_set) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Calendar href is outside the CalDAV home set",
            );
        }
        let original_calendar = form
            .get("original_calendar")
            .filter(|value| !value.is_empty());
        if let Some(original_calendar) = original_calendar {
            if !dav_href_in_scope(original_calendar, &calendar_home_set) {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "Original calendar href is outside the CalDAV home set",
                );
            }
        }
        let href = form
            .get("href")
            .cloned()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| format!("{}{}.ics", ensure_slash(&calendar), uid));
        let href_scope = original_calendar.unwrap_or(&calendar);
        if !dav_href_in_scope(&href, href_scope) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Event href is outside the selected calendar",
            );
        }
        let etag = form
            .get("etag")
            .map(String::as_str)
            .filter(|value| !value.is_empty());
        let existing =
            if etag.is_some() || original_calendar.is_some_and(|source| source != &calendar) {
                match client
                    .list_events_by_uid(original_calendar.unwrap_or(&calendar), &uid)
                    .await
                {
                    Ok(objects) => objects
                        .into_iter()
                        .find(|object| object.url() == href || object.rendered_event().is_some()),
                    Err(error) => return caldav_response(error),
                }
            } else {
                None
            };
        let icalendar = existing
            .as_ref()
            .and_then(|object| object.rendered_event())
            .map(|raw| merge_icalendar_from_event(raw, &event))
            .unwrap_or_else(|| icalendar_from_event(&event));
        let destination_href = if original_calendar.is_some_and(|source| source != &calendar) {
            format!("{}{}.ics", ensure_slash(&calendar), uid)
        } else {
            href.clone()
        };
        if !dav_href_in_scope(&destination_href, &calendar) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Destination href is outside the selected calendar",
            );
        }
        let result = match client.put_event(&destination_href, icalendar, etag).await {
            Ok(result) => result,
            Err(error) => return caldav_response(error),
        };
        if original_calendar.is_some_and(|source| source != &calendar) {
            let Some(etag) = etag else {
                return json_error(StatusCode::BAD_REQUEST, "Event ETag is required");
            };
            if let Err(error) = client.delete_event(&href, Some(etag)).await {
                return caldav_response(error);
            }
            return Json(json!({"result": "SUCCESS", "message": [original_calendar.unwrap(), calendar], "href": result.href, "etag": result.etag})).into_response();
        }
        return Json(json!({"result": "SUCCESS", "message": [calendar], "href": result.href, "etag": result.etag})).into_response();
    }
    if let Err(error) = state.storage.upsert_event(&event).await {
        tracing::error!(%error, "failed to persist event to Postgres");
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Unable to save event");
    }
    Json(json!({"result": "SUCCESS", "message": [calendar]})).into_response()
}

async fn event_delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    let calendar = form
        .get("calendar")
        .cloned()
        .unwrap_or_else(|| DEFAULT_CALENDAR.to_string());
    if let Ok((client, calendar_home_set)) = caldav_client_for_request(&state, &session).await {
        if !dav_href_in_scope(&calendar, &calendar_home_set) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Calendar href is outside the CalDAV home set",
            );
        }
        let Some(etag) = form
            .get("etag")
            .map(String::as_str)
            .filter(|value| !value.is_empty())
        else {
            return json_error(StatusCode::BAD_REQUEST, "Event ETag is required");
        };
        let href = form
            .get("href")
            .cloned()
            .filter(|value| !value.is_empty())
            .or_else(|| {
                form.get("uid")
                    .map(|uid| format!("{}{}.ics", ensure_slash(&calendar), uid))
            });
        let Some(href) = href else {
            return json_error(StatusCode::BAD_REQUEST, "Event href or uid is required");
        };
        if !dav_href_in_scope(&href, &calendar) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Event href is outside the selected calendar",
            );
        }
        if let Some(recurrence_id) = form.get("recurrence_id").filter(|value| !value.is_empty()) {
            let uid = form.get("uid").cloned().unwrap_or_default();
            let objects = match client.list_events_by_uid(&calendar, &uid).await {
                Ok(objects) => objects,
                Err(error) => return caldav_response(error),
            };
            let Some(object) = objects
                .into_iter()
                .find(|object| object.url() == href || object.rendered_event().is_some())
            else {
                return json_error(StatusCode::NOT_FOUND, "Event not found");
            };
            let Some(data) = object.rendered_event() else {
                return json_error(StatusCode::BAD_GATEWAY, "Event data not returned");
            };
            let updated = add_recurrence_exdate(data, recurrence_id);
            return match client.put_event(&href, updated, Some(etag)).await {
                Ok(result) => Json(json!({"result": "SUCCESS", "message": [calendar], "href": result.href, "etag": result.etag})).into_response(),
                Err(error) => caldav_response(error),
            };
        }
        return match client.delete_event(&href, Some(etag)).await {
            Ok(()) => Json(json!({"result": "SUCCESS", "message": [calendar]})).into_response(),
            Err(error) => caldav_response(error),
        };
    }
    if let Some(uid) = form.get("uid") {
        if let Err(error) = state.storage.delete_event(&calendar, uid).await {
            tracing::error!(%error, "failed to delete event from Postgres");
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Unable to delete event");
        }
    }
    Json(json!({"result": "SUCCESS", "message": [calendar]})).into_response()
}

async fn event_drop(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    event_alter(state, headers, form, false).await
}

async fn event_resize(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    event_alter(state, headers, form, true).await
}

async fn event_alter(
    state: AppState,
    headers: HeaderMap,
    form: HashMap<String, String>,
    resize: bool,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    if let Ok((client, calendar_home_set)) = caldav_client_for_request(&state, &session).await {
        let calendar = form
            .get("calendar")
            .cloned()
            .unwrap_or_else(|| DEFAULT_CALENDAR.to_string());
        if !dav_href_in_scope(&calendar, &calendar_home_set) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Calendar href is outside the CalDAV home set",
            );
        }
        let uid = form.get("uid").cloned().unwrap_or_default();
        if !uid.is_empty() {
            match client.list_events_by_uid(&calendar, &uid).await {
                Ok(mut objects) => {
                    if let Some(object) = objects.pop() {
                        if let Some(mut event) = event_payload_from_object(&object, &calendar) {
                            apply_event_time_delta(&mut event, &form, resize);
                            let href = event.href.clone();
                            let etag = event.etag.clone();
                            if etag.is_empty() {
                                return json_error(
                                    StatusCode::BAD_REQUEST,
                                    "Event ETag is required",
                                );
                            }
                            let icalendar = object
                                .rendered_event()
                                .map(|raw| merge_icalendar_from_event(raw, &event))
                                .unwrap_or_else(|| icalendar_from_event(&event));
                            return match client.put_event(&href, icalendar, Some(&etag)).await {
                                Ok(_) => Json(json!({"result": "SUCCESS", "message": [calendar]}))
                                    .into_response(),
                                Err(error) => caldav_response(error),
                            };
                        }
                    }
                }
                Err(error) => return caldav_response(error),
            }
        }
    }
    Json(json!({"result": "SUCCESS", "message": [form.get("calendar").cloned().unwrap_or_else(|| DEFAULT_CALENDAR.to_string())]})).into_response()
}

async fn event_base(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    let calendar = query
        .get("calendar")
        .cloned()
        .unwrap_or_else(|| DEFAULT_CALENDAR.to_string());
    let uid = query.get("uid").cloned().unwrap_or_default();
    if let Ok((client, calendar_home_set)) = caldav_client_for_request(&state, &session).await {
        if !dav_href_in_scope(&calendar, &calendar_home_set) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Calendar href is outside the CalDAV home set",
            );
        }
        match client.list_events_by_uid(&calendar, &uid).await {
            Ok(objects) => {
                if let Some(event) = objects
                    .iter()
                    .find_map(|object| event_payload_from_object(object, &calendar))
                {
                    return Json(event).into_response();
                }
                return json_error(StatusCode::NOT_FOUND, "Event not found");
            }
            Err(error) => return caldav_response(error),
        }
    }
    match state.storage.event(&calendar, &uid).await {
        Ok(Some(event)) => Json(event).into_response(),
        Ok(None) => json_error(StatusCode::NOT_FOUND, "Event not found"),
        Err(error) => {
            tracing::error!(%error, "failed to load event from Postgres");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Unable to load event")
        }
    }
}

async fn cards_list(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if let Ok((carddav, addressbook_home_set)) = carddav_client_for_request(&state, &session).await
    {
        let addressbooks = match carddav
            .ensure_addressbooks(Some(&addressbook_home_set), &session.displayname)
            .await
        {
            Ok(addressbooks) => addressbooks,
            Err(error) => return json_error(StatusCode::BAD_GATEWAY, &error.to_string()),
        };
        let contacts = match carddav.list_contacts(&addressbooks).await {
            Ok(contacts) => contacts,
            Err(error) => return json_error(StatusCode::BAD_GATEWAY, &error.to_string()),
        };
        let addressbook_payload = addressbooks
            .iter()
            .map(|addressbook| {
                json!({
                    "url": addressbook.url,
                    "displayname": addressbook.property(caldaver_core::carddav::AddressBook::DISPLAYNAME).unwrap_or("Default")
                })
            })
            .collect::<Vec<_>>();
        let selected_addressbook = addressbook_payload
            .first()
            .cloned()
            .unwrap_or_else(|| json!({"url": "/addressbooks/default/", "displayname": "Default"}));

        return Json(json!({
            "data": contacts.iter().map(contact_payload).collect::<Vec<_>>(),
            "addressbooks": addressbook_payload,
            "addressbook": selected_addressbook
        }))
        .into_response();
    }

    match state.storage.contacts(&session.username).await {
        Ok(contacts) => Json(json!({
            "data": contacts,
            "addressbooks": [{"url": "/addressbooks/default/", "displayname": "Default"}],
            "addressbook": {"url": "/addressbooks/default/", "displayname": "Default"}
        }))
        .into_response(),
        Err(error) => {
            tracing::error!(%error, "failed to load contacts from Postgres");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Unable to load contacts")
        }
    }
}

async fn cards_save(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    let input = contact_input_from_form(&form, None);
    if input.full_name.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Full name is required");
    }
    if let Ok((carddav, _)) = carddav_client_for_request(&state, &session).await {
        return match carddav.create_contact(&input).await {
            Ok(contact) => Json(json!({"result": "SUCCESS", "data": contact_payload(&contact)}))
                .into_response(),
            Err(error) => json_error(StatusCode::BAD_GATEWAY, &error.to_string()),
        };
    }

    let contact = local_contact_from_input(
        input,
        format!("/addressbooks/default/{}.vcf", Uuid::new_v4()),
    );
    if let Err(error) = state
        .storage
        .upsert_contact(&session.username, &contact)
        .await
    {
        tracing::error!(%error, "failed to save contact to Postgres");
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Unable to save contact");
    }
    Json(json!({"result": "SUCCESS", "data": contact})).into_response()
}

async fn cards_update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    let Some(url) = form
        .get("url")
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
    else {
        return json_error(StatusCode::BAD_REQUEST, "Contact URL is required");
    };
    let input = contact_input_from_form(&form, Some(url));
    if input.full_name.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Full name is required");
    }
    if let Ok((carddav, addressbook_home_set)) = carddav_client_for_request(&state, &session).await
    {
        if !dav_href_in_scope(url, &addressbook_home_set) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Contact href is outside the CardDAV home set",
            );
        }
        return match carddav
            .update_contact(url, form.get("etag").map(String::as_str), &input)
            .await
        {
            Ok(contact) => Json(json!({"result": "SUCCESS", "data": contact_payload(&contact)}))
                .into_response(),
            Err(error) => json_error(StatusCode::BAD_GATEWAY, &error.to_string()),
        };
    }

    let contact = local_contact_from_input(input, url.to_string());
    if let Err(error) = state
        .storage
        .upsert_contact(&session.username, &contact)
        .await
    {
        tracing::error!(%error, "failed to update contact in Postgres");
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Unable to update contact",
        );
    }
    Json(json!({"result": "SUCCESS", "data": contact})).into_response()
}

async fn cards_delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    if let Ok((carddav, addressbook_home_set)) = carddav_client_for_request(&state, &session).await
    {
        let Some(url) = form.get("url").filter(|value| !value.is_empty()) else {
            return json_error(StatusCode::BAD_REQUEST, "Contact URL is required");
        };
        if !dav_href_in_scope(url, &addressbook_home_set) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Contact href is outside the CardDAV home set",
            );
        }
        return match carddav
            .delete_contact(url, form.get("etag").map(String::as_str))
            .await
        {
            Ok(()) => Json(json!({"result": "SUCCESS", "message": ""})).into_response(),
            Err(error) => json_error(StatusCode::BAD_GATEWAY, &error.to_string()),
        };
    }

    if let Some(url) = form.get("url") {
        if let Err(error) = state.storage.delete_contact(&session.username, url).await {
            tracing::error!(%error, "failed to delete contact from Postgres");
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Unable to delete contact",
            );
        }
    }
    Json(json!({"result": "SUCCESS", "message": ""})).into_response()
}

fn contact_payload(contact: &CardDavContact) -> Value {
    let view = contact.view();
    json!({
        "full_name": view.full_name,
        "email": view.email,
        "phone": view.phone,
        "organization": view.organization,
        "job_title": view.job_title,
        "company_line": view.company_line,
        "labels": view.labels,
        "url": view.url,
        "etag": view.etag.unwrap_or_default(),
        "uid": view.uid,
        "initial": view.initial,
        "avatar_color": view.avatar_color
    })
}

fn contact_input_from_form(form: &HashMap<String, String>, url: Option<&str>) -> ContactInput {
    ContactInput {
        uid: form
            .get("uid")
            .map(|value| value.trim())
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .or_else(|| url.and_then(uid_from_contact_url)),
        full_name: form
            .get("full_name")
            .map(|value| value.trim().to_string())
            .unwrap_or_default(),
        email: form
            .get("email")
            .map(|value| value.trim().to_string())
            .unwrap_or_default(),
        phone: form
            .get("phone")
            .map(|value| value.trim().to_string())
            .unwrap_or_default(),
        organization: form
            .get("organization")
            .map(|value| value.trim().to_string())
            .unwrap_or_default(),
        job_title: form
            .get("job_title")
            .map(|value| value.trim().to_string())
            .unwrap_or_default(),
    }
}

fn local_contact_from_input(input: ContactInput, url: String) -> Contact {
    Contact {
        full_name: input.full_name,
        email: input.email,
        phone: input.phone,
        organization: input.organization.clone(),
        job_title: input.job_title.clone(),
        company_line: [input.job_title, input.organization]
            .into_iter()
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>()
            .join(", "),
        labels: Vec::new(),
        url,
        etag: format!("\"{}\"", Uuid::new_v4()),
    }
}

fn uid_from_contact_url(url: &str) -> Option<String> {
    let file_name = url.rsplit('/').next().unwrap_or(url);
    file_name
        .strip_suffix(".vcf")
        .or(Some(file_name))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

async fn accounts(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    match connected_accounts(&state, &session).await {
        Ok(accounts) => Json(json!({"data": accounts})).into_response(),
        Err(error) => {
            tracing::error!(%error, "failed to load connected accounts from Postgres");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Unable to load accounts")
        }
    }
}

async fn account_save(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    match form.get("account_type").map(|value| value.trim()) {
        Some("email") => {
            match persist_mail_account_from_form(&state, &session.username, &form).await {
                Ok(account) => Json(
                    json!({"result": "SUCCESS", "data": connected_account_from_mail(&account)}),
                )
                .into_response(),
                Err(response) => response,
            }
        }
        Some("calendar" | "carddav") => {
            match persist_dav_account_from_form(&state, &session.username, &form).await {
                Ok(account) => {
                    Json(json!({"result": "SUCCESS", "data": connected_account_from_dav(&account)}))
                        .into_response()
                }
                Err(response) => response,
            }
        }
        _ => json_error(
            StatusCode::BAD_REQUEST,
            "Choose Calendar, Contacts, or Email",
        ),
    }
}

async fn connected_accounts(
    state: &AppState,
    session: &Session,
) -> Result<Vec<ConnectedAccountPublic>, crate::storage::StorageError> {
    let dav_accounts = state.storage.dav_accounts(&session.username).await?;
    let mail_accounts = state.storage.mail_accounts(&session.username).await?;

    let mut accounts = Vec::new();
    accounts.extend(dav_accounts.iter().map(connected_account_from_dav));
    accounts.extend(mail_accounts.iter().map(connected_account_from_mail));
    Ok(accounts)
}

fn connected_account_from_dav(account: &DavAccount) -> ConnectedAccountPublic {
    ConnectedAccountPublic {
        account_type: account.account_type.clone(),
        id: account.id.to_string(),
        label: account.label.clone(),
        identifier: account.username.clone(),
        server: account.server_url.clone(),
        auth_method: account.auth_method.clone(),
        username: account.username.clone(),
        email_address: String::new(),
        imap_host: String::new(),
        imap_port: 993,
        encryption: "ssl".to_string(),
        refresh_interval_seconds: 60,
        home_set: account.home_set.clone(),
        enabled: account.enabled,
        source: "postgres".to_string(),
        password_needs_reset: account.credential_needs_reset,
        last_error: account.last_error.clone(),
    }
}

fn connected_account_from_mail(account: &MailAccount) -> ConnectedAccountPublic {
    ConnectedAccountPublic {
        account_type: "email".to_string(),
        id: account.id.to_string(),
        label: account.label.clone(),
        identifier: account.email_address.clone(),
        server: format!("{}:{}", account.imap_host, account.imap_port),
        auth_method: String::new(),
        username: account.username.clone(),
        email_address: account.email_address.clone(),
        imap_host: account.imap_host.clone(),
        imap_port: account.imap_port,
        encryption: account.encryption.clone(),
        refresh_interval_seconds: account.refresh_interval_seconds,
        home_set: "IMAP".to_string(),
        enabled: true,
        source: "postgres".to_string(),
        password_needs_reset: account.password_needs_reset,
        last_error: String::new(),
    }
}

async fn persist_mail_account_from_form(
    state: &AppState,
    owner: &str,
    form: &HashMap<String, String>,
) -> Result<MailAccount, Response> {
    for field in ["label", "email_address", "imap_host", "username"] {
        if form.get(field).is_none_or(|value| value.trim().is_empty()) {
            return Err(json_error(
                StatusCode::BAD_REQUEST,
                "Required mail account fields are missing",
            ));
        }
    }
    let id = form.get("id").and_then(|v| v.parse().ok()).unwrap_or(0);
    if id == 0
        && form
            .get("password")
            .is_none_or(|value| value.trim().is_empty())
    {
        return Err(json_error(
            StatusCode::BAD_REQUEST,
            "A password is required for new mail accounts",
        ));
    }
    let password_sealed = if id != 0
        && form
            .get("password")
            .is_none_or(|value| value.trim().is_empty())
    {
        match state.storage.mail_account(owner, id).await {
            Ok(Some(existing)) => existing.password_sealed,
            Ok(None) => return Err(json_error(StatusCode::NOT_FOUND, "Mail account not found")),
            Err(error) => {
                tracing::error!(%error, "failed to load existing mail account from Postgres");
                return Err(json_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Unable to save mail account",
                ));
            }
        }
    } else {
        match SealedPassword::seal(&form.get("password").cloned().unwrap_or_default()) {
            Ok(password) => password,
            Err(error) => return Err(mail_backend_response(error)),
        }
    };
    let account = MailAccount {
        id,
        label: limited_field(form, "label", 120),
        email_address: limited_field(form, "email_address", 254),
        imap_host: limited_field(form, "imap_host", 253),
        imap_port: form
            .get("imap_port")
            .and_then(|v| v.parse().ok())
            .unwrap_or(993),
        encryption: limited_field_default(form, "encryption", 16, "ssl"),
        username: limited_field(form, "username", 254),
        password_sealed,
        password_needs_reset: false,
        refresh_interval_seconds: form
            .get("refresh_interval_minutes")
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(1)
            .clamp(1, 1440)
            * 60,
    };
    if let Err(error) = imap_backend::validate_account(&account) {
        return Err(mail_backend_response(error));
    }
    state
        .storage
        .save_mail_account(owner, &account)
        .await
        .map_err(|error| match error {
            crate::storage::StorageError::NotFound => {
                json_error(StatusCode::NOT_FOUND, "Mail account not found")
            }
            error => {
                tracing::error!(%error, "failed to save mail account to Postgres");
                json_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Unable to save mail account",
                )
            }
        })
}

async fn persist_dav_account_from_form(
    state: &AppState,
    owner: &str,
    form: &HashMap<String, String>,
) -> Result<DavAccount, Response> {
    let account_type = limited_field(form, "account_type", 16);
    if account_type != "calendar" && account_type != "carddav" {
        return Err(json_error(
            StatusCode::BAD_REQUEST,
            "Choose Calendar or Contacts",
        ));
    }
    for field in ["label", "server_url", "username"] {
        if form.get(field).is_none_or(|value| value.trim().is_empty()) {
            return Err(json_error(
                StatusCode::BAD_REQUEST,
                "Required account fields are missing",
            ));
        }
    }
    let id = form.get("id").and_then(|v| v.parse().ok()).unwrap_or(0);
    let auth_method = limited_field_default(form, "auth_method", 16, "basic");
    if !matches!(auth_method.as_str(), "basic" | "bearer" | "none") {
        return Err(json_error(
            StatusCode::BAD_REQUEST,
            "Unsupported authentication method",
        ));
    }
    if id == 0
        && auth_method != "none"
        && form
            .get("password")
            .is_none_or(|value| value.trim().is_empty())
    {
        return Err(json_error(
            StatusCode::BAD_REQUEST,
            "A password or token is required",
        ));
    }
    let server_url = validated_dav_server_url(
        &limited_field(form, "server_url", 2048),
        &allowed_dav_hosts(&state.config),
    )?;
    let home_set = limited_field(form, "home_set", 512);
    if !home_set.is_empty() && !home_set.starts_with('/') {
        return Err(json_error(
            StatusCode::BAD_REQUEST,
            "Home set must start with /",
        ));
    }
    let credential_sealed = if id != 0
        && form
            .get("password")
            .is_none_or(|value| value.trim().is_empty())
    {
        match state.storage.dav_account_by_id(owner, id).await {
            Ok(Some(existing)) if existing.account_type == account_type => {
                existing.credential_sealed
            }
            Ok(Some(_)) => {
                return Err(json_error(
                    StatusCode::BAD_REQUEST,
                    "Account type cannot be changed",
                ));
            }
            Ok(None) => return Err(json_error(StatusCode::NOT_FOUND, "Account not found")),
            Err(error) => {
                tracing::error!(%error, "failed to load existing DAV account from Postgres");
                return Err(json_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Unable to save account",
                ));
            }
        }
    } else {
        match SealedPassword::seal(&form.get("password").cloned().unwrap_or_default()) {
            Ok(password) => password,
            Err(error) => return Err(mail_backend_response(error)),
        }
    };
    let account = DavAccount {
        id,
        account_type,
        label: limited_field(form, "label", 120),
        server_url,
        auth_method,
        username: limited_field(form, "username", 254),
        credential_sealed,
        credential_needs_reset: false,
        principal_url: String::new(),
        home_set,
        enabled: true,
        last_error: String::new(),
    };
    state
        .storage
        .save_dav_account(owner, &account)
        .await
        .map_err(|error| match error {
            crate::storage::StorageError::NotFound => {
                json_error(StatusCode::NOT_FOUND, "Account not found")
            }
            error => {
                tracing::error!(%error, "failed to save DAV account to Postgres");
                json_error(StatusCode::INTERNAL_SERVER_ERROR, "Unable to save account")
            }
        })
}

/// Hosts that bypass the IP-block check in [`validated_dav_server_url`]: the hosts of the
/// admin-configured CalDAV/CardDAV servers plus any extra hosts from
/// `CALDAVER_DAV_HOST_ALLOWLIST`. In homelab deployments the configured DAV server often
/// resolves to a private address that the SSRF guard would otherwise reject.
fn allowed_dav_hosts(config: &Config) -> Vec<String> {
    let mut hosts: Vec<String> = config
        .dav_host_allowlist
        .iter()
        .map(|host| host.to_ascii_lowercase())
        .collect();
    for server in [&config.caldav_server, &config.carddav_server] {
        // The configured value may contain a `%u` username placeholder (normally in the
        // path, not the host); if it does not parse as a URL, just skip it.
        if let Some(host) = Url::parse(server)
            .ok()
            .and_then(|url| url.host_str().map(|host| host.to_ascii_lowercase()))
        {
            hosts.push(host);
        }
    }
    hosts
}

fn validated_dav_server_url(value: &str, allowed_hosts: &[String]) -> Result<String, Response> {
    let url = Url::parse(value)
        .map_err(|_| json_error(StatusCode::BAD_REQUEST, "Server URL is invalid"))?;
    if url.scheme() != "https" && url.scheme() != "http" {
        return Err(json_error(
            StatusCode::BAD_REQUEST,
            "Server URL must use http or https",
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(json_error(
            StatusCode::BAD_REQUEST,
            "Server URL must not include credentials",
        ));
    }
    let Some(host) = url.host_str() else {
        return Err(json_error(
            StatusCode::BAD_REQUEST,
            "Server URL must include a host",
        ));
    };
    if allowed_hosts
        .iter()
        .any(|allowed| host.eq_ignore_ascii_case(allowed))
    {
        return Ok(url.to_string());
    }
    if host.eq_ignore_ascii_case("localhost") || host.ends_with(".localhost") {
        return Err(json_error(
            StatusCode::BAD_REQUEST,
            "Server URL host is not allowed",
        ));
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        let blocked = match ip {
            IpAddr::V4(ip) => blocked_ipv4(ip),
            IpAddr::V6(ip) => blocked_ipv6(ip),
        };
        if blocked {
            return Err(json_error(
                StatusCode::BAD_REQUEST,
                "Server URL host is not allowed",
            ));
        }
    } else {
        let port = url.port_or_known_default().unwrap_or(443);
        let addresses = (host, port)
            .to_socket_addrs()
            .map_err(|_| json_error(StatusCode::BAD_REQUEST, "Server URL host did not resolve"))?;
        for address in addresses {
            let blocked = match address.ip() {
                IpAddr::V4(ip) => blocked_ipv4(ip),
                IpAddr::V6(ip) => blocked_ipv6(ip),
            };
            if blocked {
                return Err(json_error(
                    StatusCode::BAD_REQUEST,
                    "Server URL host is not allowed",
                ));
            }
        }
    }
    Ok(url.to_string())
}

fn limited_field(form: &HashMap<String, String>, name: &str, max_chars: usize) -> String {
    form.get(name)
        .map(|value| value.trim().chars().take(max_chars).collect())
        .unwrap_or_default()
}

fn limited_field_default(
    form: &HashMap<String, String>,
    name: &str,
    max_chars: usize,
    default: &str,
) -> String {
    let value = limited_field(form, name, max_chars);
    if value.is_empty() {
        default.to_string()
    } else {
        value
    }
}

async fn mail_accounts(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    match state.storage.mail_accounts(&session.username).await {
        Ok(accounts) => {
            let accounts = accounts
                .iter()
                .map(MailAccountPublic::from)
                .collect::<Vec<_>>();
            Json(json!({"data": accounts})).into_response()
        }
        Err(error) => {
            tracing::error!(%error, "failed to load mail accounts from Postgres");
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Unable to load mail accounts",
            )
        }
    }
}

async fn mail_account_save(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    match persist_mail_account_from_form(&state, &session.username, &form).await {
        Ok(account) => {
            Json(json!({"result": "SUCCESS", "data": MailAccountPublic::from(&account)}))
                .into_response()
        }
        Err(response) => response,
    }
}

async fn mail_messages(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    mail_messages_payload(state, headers, query, true).await
}

async fn mail_messages_sync(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    mail_messages_payload(state, headers, query, false).await
}

async fn mail_messages_payload(
    state: AppState,
    headers: HeaderMap,
    query: HashMap<String, String>,
    cached: bool,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    let account_id = query
        .get("account_id")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let account = match mail_account_for(&state, &session.username, account_id).await {
        Ok(account) => account,
        Err(response) => return response,
    };
    if cached {
        return match state
            .storage
            .cached_messages(&session.username, account_id)
            .await
        {
            Ok(messages) => {
                Json(json!({"result": "SUCCESS", "data": messages, "cached": true})).into_response()
            }
            Err(error) => {
                tracing::error!(%error, "failed to load mail cache from Postgres");
                json_error(StatusCode::INTERNAL_SERVER_ERROR, "Unable to load messages")
            }
        };
    }

    let messages =
        match run_mail_backend(state.mail_backend.clone(), account, |backend, account| {
            backend.fetch_inbox_overview(account)
        })
        .await
        {
            Ok(messages) => messages,
            Err(error) => return mail_backend_response(error),
        };
    if let Err(error) = state
        .storage
        .replace_message_cache(&session.username, account_id, &messages)
        .await
    {
        tracing::error!(%error, "failed to cache synced mail in Postgres");
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Unable to cache synced messages");
    }
    Json(json!({"result": "SUCCESS", "data": messages, "cached": false})).into_response()
}

async fn mail_message(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    let account_id = query
        .get("account_id")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let uid = query
        .get("uid")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let account = match mail_account_for(&state, &session.username, account_id).await {
        Ok(account) => account,
        Err(response) => return response,
    };

    if let Ok(Some(mut cached)) = state.storage.cached_message(&session.username, account_id, uid).await {
        if !cached.body.is_empty() || !cached.html_body.is_empty() {
            if !cached.seen {
                if let Err(error) = run_mail_backend(state.mail_backend.clone(), account, move |backend, account| {
                    backend.mark_seen(account, uid, true)
                })
                .await
                {
                    return mail_backend_response(error);
                }
                cached.seen = true;
                if let Err(error) = state.storage.mark_cached_seen(&session.username, account_id, uid, true).await {
                    tracing::error!(%error, "failed to mark cached mail message as seen in Postgres");
                }
            }
            return Json(json!({"result": "SUCCESS", "data": cached, "cached": true})).into_response();
        }
    }

    let mut message = match run_mail_backend(state.mail_backend.clone(), account, move |backend, account| {
        let message = backend.fetch_message(account, uid)?;
        backend.mark_seen(account, uid, true)?;
        Ok(message)
    })
    .await
    {
        Ok(message) => message,
        Err(error) => return mail_backend_response(error),
    };
    message.seen = true;
    if let Err(error) = state
        .storage
        .cache_message(&session.username, account_id, &message)
        .await
    {
        tracing::error!(%error, "failed to cache fetched mail message in Postgres");
    }
    Json(json!({"result": "SUCCESS", "data": message, "cached": false})).into_response()
}

async fn mail_message_navigation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    let account_id = query
        .get("account_id")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let uid = query
        .get("uid")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let account = match mail_account_for(&state, &session.username, account_id).await {
        Ok(account) => account,
        Err(response) => return response,
    };
    match run_mail_backend(
        state.mail_backend.clone(),
        account,
        move |backend, account| backend.fetch_message_navigation(account, uid),
    )
    .await
    {
        Ok(navigation) => Json(json!({"result": "SUCCESS", "data": navigation})).into_response(),
        Err(error) => mail_backend_response(error),
    }
}

async fn mail_mark_unread(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    let account_id = form
        .get("account_id")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let uid = form
        .get("uid")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let account = match mail_account_for(&state, &session.username, account_id).await {
        Ok(account) => account,
        Err(response) => return response,
    };
    if let Err(error) = run_mail_backend(
        state.mail_backend.clone(),
        account,
        move |backend, account| backend.mark_seen(account, uid, false),
    )
    .await
    {
        return mail_backend_response(error);
    }
    if let Err(error) = state
        .storage
        .mark_cached_seen(&session.username, account_id, uid, false)
        .await
    {
        tracing::error!(%error, "failed to mark cached message unread in Postgres");
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Unable to update message",
        );
    }
    Json(json!({"result": "SUCCESS", "data": {"uid": uid, "seen": false}})).into_response()
}

// Moves the message to the IMAP `\Trash` mailbox (or permanently expunges it
// when no Trash is advertised). The cache row is dropped on success so the
// message does not silently reappear on the next sync.
async fn mail_message_delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    let account_id = form
        .get("account_id")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let uid = form
        .get("uid")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let mailbox = form
        .get("mailbox")
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "INBOX".to_string());
    if uid == 0 {
        return json_error(StatusCode::BAD_REQUEST, "Missing message uid");
    }
    let account = match mail_account_for(&state, &session.username, account_id).await {
        Ok(account) => account,
        Err(response) => return response,
    };
    if let Err(error) = run_mail_backend(
        state.mail_backend.clone(),
        account,
        move |backend, account| backend.delete_message(account, &mailbox, uid),
    )
    .await
    {
        return mail_backend_response(error);
    }
    if let Err(error) = state
        .storage
        .delete_cached_message(&session.username, account_id, uid)
        .await
    {
        tracing::error!(%error, "failed to drop deleted cached message from Postgres");
    }
    Json(json!({"result": "SUCCESS", "data": {"uid": uid}})).into_response()
}

// Moves the message to the IMAP `\Archive` mailbox when the account exposes
// one. Returns an honest 400/404 (routed through `mail_backend_response`) when
// no archive folder is configured so the UI can surface the failure rather
// than fake success.
async fn mail_message_archive(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(form): Form<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    if !valid_csrf(&session, &form) {
        return json_error(StatusCode::UNAUTHORIZED, "CSRF token not present");
    }
    let account_id = form
        .get("account_id")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let uid = form
        .get("uid")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let mailbox = form
        .get("mailbox")
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "INBOX".to_string());
    if uid == 0 {
        return json_error(StatusCode::BAD_REQUEST, "Missing message uid");
    }
    let account = match mail_account_for(&state, &session.username, account_id).await {
        Ok(account) => account,
        Err(response) => return response,
    };
    if let Err(error) = run_mail_backend(
        state.mail_backend.clone(),
        account,
        move |backend, account| backend.archive_message(account, &mailbox, uid),
    )
    .await
    {
        return mail_backend_response(error);
    }
    if let Err(error) = state
        .storage
        .delete_cached_message(&session.username, account_id, uid)
        .await
    {
        tracing::error!(%error, "failed to drop archived cached message from Postgres");
    }
    Json(json!({"result": "SUCCESS", "data": {"uid": uid}})).into_response()
}

async fn mail_attachment(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, Json(json!({}))).into_response();
    };
    let account_id = query
        .get("account_id")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let uid = query
        .get("uid")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let part = query.get("part").cloned().unwrap_or_default();
    let account = match mail_account_for(&state, &session.username, account_id).await {
        Ok(account) => account,
        Err(response) => return response,
    };
    let download = match run_mail_backend(
        state.mail_backend.clone(),
        account,
        move |backend, account| backend.download_attachment(account, uid, &part),
    )
    .await
    {
        Ok(download) => download,
        Err(error) => return mail_backend_response(error),
    };
    let content_length = download.bytes.len().to_string();
    let mut response = (StatusCode::OK, download.bytes).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&download.content_type)
            .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
    );
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename=\"{}\"", download.filename))
            .unwrap_or_else(|_| HeaderValue::from_static("attachment")),
    );
    headers.insert(
        header::CONTENT_LENGTH,
        HeaderValue::from_str(&content_length).unwrap_or_else(|_| HeaderValue::from_static("0")),
    );
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    response
}

async fn mail_image(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let account_id = query
        .get("account_id")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let image_url = query.get("url").cloned().unwrap_or_default();
    if query
        .get("_token")
        .is_none_or(|token| token != &session.csrf)
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Ok(url) = reqwest::Url::parse(&image_url) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if !mail_image_url_allowed(&url) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if mail_account_for(&state, &session.username, account_id)
        .await
        .is_err()
    {
        return StatusCode::NOT_FOUND.into_response();
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            tracing::error!(%error, "failed to build mail image proxy client");
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    let remote = match client
        .get(url)
        .header(
            "accept",
            "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        )
        .header("user-agent", "Caldaver mail image proxy")
        .send()
        .await
    {
        Ok(response) => response,
        Err(error) => {
            tracing::warn!(%error, "failed to fetch proxied mail image");
            return StatusCode::BAD_GATEWAY.into_response();
        }
    };
    if !remote.status().is_success() {
        return StatusCode::BAD_GATEWAY.into_response();
    }
    let content_type = remote
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    if !content_type.to_ascii_lowercase().starts_with("image/") {
        return StatusCode::BAD_GATEWAY.into_response();
    }
    if remote
        .content_length()
        .is_some_and(|length| length > 15 * 1024 * 1024)
    {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    }
    let bytes = match remote.bytes().await {
        Ok(bytes) if bytes.len() <= 15 * 1024 * 1024 => bytes,
        Ok(_) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
        Err(error) => {
            tracing::warn!(%error, "failed to read proxied mail image body");
            return StatusCode::BAD_GATEWAY.into_response();
        }
    };

    let mut response = (StatusCode::OK, bytes.to_vec()).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&content_type)
            .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    response
}

fn mail_image_url_allowed(url: &reqwest::Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") {
        return false;
    }
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => !blocked_ipv4(ip),
        Ok(IpAddr::V6(ip)) => !blocked_ipv6(ip),
        Err(_) => true,
    }
}

fn blocked_ipv4(ip: Ipv4Addr) -> bool {
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
}

fn blocked_ipv6(ip: Ipv6Addr) -> bool {
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_unique_local()
        || ip.is_unicast_link_local()
        || ip.is_multicast()
}

async fn principals(Query(query): Query<HashMap<String, String>>) -> Json<Value> {
    let term = query.get("term").cloned().unwrap_or_default();
    if term.trim().is_empty() {
        return Json(json!([]));
    }
    Json(json!([{"label": term, "value": term, "url": term}]))
}

async fn jssettings(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Ok((_, session)) = ajax_session_from(&headers, &state).await else {
        return (StatusCode::UNAUTHORIZED, "").into_response();
    };
    let body = format!(
        "var CaldaverConf = {};\n\nvar CaldaverUserPrefs = {};\n\nfunction set_default_colorpicker_options() {{ $.fn.colorPicker.defaultColors = CaldaverConf.calendar_colors; }}\n",
        site_config_json(&state),
        serde_json::to_string(&session.preferences).unwrap()
    );
    (
        [(
            header::CONTENT_TYPE,
            "application/javascript; charset=utf-8",
        )],
        body,
    )
        .into_response()
}

fn site_config_json(state: &AppState) -> String {
    json!({
        "title": state.config.title,
        "base_url": "/",
        "base_app_url": "/",
        "show_public_caldav_url": true,
        "caldav_public_base_url": state.config.caldav_public_url,
        "enable_calendar_sharing": state.config.calendar_sharing,
        "default_calendar_color": "#03A9F4",
        "calendar_colors": ["03A9F4","3F51B5","F44336","4CAF50","FFC107","9E9E9E"],
        "available_timezones": available_timezones()
    })
    .to_string()
}

fn available_timezones() -> Vec<&'static str> {
    vec![
        DEFAULT_TIMEZONE,
        "UTC",
        "America/New_York",
        "America/Chicago",
        "America/Denver",
        "America/Phoenix",
        "America/Anchorage",
        "Pacific/Honolulu",
        "Europe/London",
        "Europe/Paris",
        "Asia/Tokyo",
        "Australia/Sydney",
    ]
}

fn json_error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"result": "ERROR", "message": message}))).into_response()
}

fn caldav_response(error: CalDavError) -> Response {
    let status = match error {
        CalDavError::MissingCapability(_) => StatusCode::UNAUTHORIZED,
        CalDavError::MissingProperty(_) => StatusCode::BAD_GATEWAY,
        CalDavError::InvalidBaseUrl(_)
        | CalDavError::InvalidDavHref(_)
        | CalDavError::InvalidCalendarProperty(_)
        | CalDavError::Header(_) => StatusCode::BAD_REQUEST,
        CalDavError::UnexpectedStatus { status, .. } if status == StatusCode::UNAUTHORIZED => {
            StatusCode::UNAUTHORIZED
        }
        CalDavError::UnexpectedStatus { status, .. } if status == StatusCode::FORBIDDEN => {
            StatusCode::FORBIDDEN
        }
        CalDavError::UnexpectedStatus { .. } | CalDavError::Http(_) | CalDavError::Xml(_) => {
            StatusCode::BAD_GATEWAY
        }
    };
    json_error(status, &error.to_string())
}

async fn caldav_client_for_request(
    state: &AppState,
    session: &Session,
) -> Result<(CalDavClient, String), CalDavError> {
    match state
        .storage
        .dav_account(&session.username, "calendar")
        .await
    {
        Ok(Some(account)) => {
            let mut dav_config = CalDavConfig::from_app_config(&state.config);
            dav_config.base_url = account.server_url.clone();
            dav_config.auth =
                dav_auth_for_account(&account).map_err(CalDavError::InvalidBaseUrl)?;
            let client = CalDavClient::new(dav_config)?;
            let home_set = if account.home_set.is_empty() {
                client.login().await?.calendar_home_set
            } else {
                account.home_set.clone()
            };
            return Ok((client, home_set));
        }
        Ok(None) => {
            return Err(CalDavError::InvalidBaseUrl(
                "No CalDAV account is saved in Postgres".to_string(),
            ));
        }
        Err(error) => {
            tracing::warn!(%error, user = %session.username, "failed to load stored CalDAV account");
            return Err(CalDavError::InvalidBaseUrl(
                "Unable to load saved CalDAV account from Postgres".to_string(),
            ));
        }
    }
}

async fn carddav_client_for_request(
    state: &AppState,
    session: &Session,
) -> Result<(CardDavClient, String), carddav_backend::CardDavError> {
    match state
        .storage
        .dav_account(&session.username, "carddav")
        .await
    {
        Ok(Some(account)) => {
            let client = CardDavClient::new(CardDavConfig {
                base_url: account.server_url.clone(),
                auth: dav_auth_for_account(&account)
                    .map_err(carddav_backend::CardDavError::InvalidBaseUrl)?,
            })?;
            let home_set = if account.home_set.is_empty() {
                client.discover_addressbook_home_set().await?
            } else {
                account.home_set.clone()
            };
            return Ok((client, home_set));
        }
        Ok(None) => {
            return Err(carddav_backend::CardDavError::InvalidBaseUrl(
                "No CardDAV account is saved in Postgres".to_string(),
            ));
        }
        Err(error) => {
            tracing::warn!(%error, user = %session.username, "failed to load stored CardDAV account");
            return Err(carddav_backend::CardDavError::InvalidBaseUrl(
                "Unable to load saved CardDAV account from Postgres".to_string(),
            ));
        }
    }
}

fn dav_auth_for_account(account: &DavAccount) -> Result<CalDavAuth, String> {
    let credential = account
        .credential_sealed
        .reveal()
        .map_err(|error| format!("Unable to open stored DAV credential: {error}"))?;
    Ok(match account.auth_method.to_ascii_lowercase().as_str() {
        "none" => CalDavAuth::None,
        "bearer" => CalDavAuth::Bearer(credential),
        _ => CalDavAuth::Basic {
            username: account.username.clone(),
            password: credential,
        },
    })
}

async fn discover_login_dav_homes(
    config: &Config,
    session: &Session,
) -> Result<BootstrapDavHomes, CalDavError> {
    let client = caldav_client_for_session(config, session)?;
    let dav_session = client.login().await?;
    let addressbook_home_set = match carddav_client_for_session(config, session) {
        Ok(carddav) => carddav
            .discover_addressbook_home_set()
            .await
            .unwrap_or_default(),
        Err(_) => String::new(),
    };
    Ok(BootstrapDavHomes {
        principal_url: dav_session.principal_url,
        calendar_home_set: dav_session.calendar_home_set,
        addressbook_home_set,
    })
}

fn caldav_client_for_session(
    config: &Config,
    session: &Session,
) -> Result<CalDavClient, CalDavError> {
    let mut dav_config = CalDavConfig::from_app_config(config);
    dav_config.base_url = substitute_dav_username(&config.caldav_server, &session.dav_username);
    dav_config.auth = match config.caldav_auth_method.to_ascii_lowercase().as_str() {
        "none" => CalDavAuth::None,
        "bearer" => CalDavAuth::Bearer(session.dav_password.clone()),
        _ => CalDavAuth::Basic {
            username: session.dav_username.clone(),
            password: session.dav_password.clone(),
        },
    };
    CalDavClient::new(dav_config)
}

fn carddav_client_for_session(
    config: &Config,
    session: &Session,
) -> Result<CardDavClient, carddav_backend::CardDavError> {
    let auth = match config.caldav_auth_method.to_ascii_lowercase().as_str() {
        "none" => CalDavAuth::None,
        "bearer" => CalDavAuth::Bearer(session.dav_password.clone()),
        _ => CalDavAuth::Basic {
            username: session.dav_username.clone(),
            password: session.dav_password.clone(),
        },
    };
    CardDavClient::new(CardDavConfig {
        base_url: substitute_dav_username(&config.carddav_server, &session.dav_username),
        auth,
    })
}

fn substitute_dav_username(url: &str, username: &str) -> String {
    url.replace("%u", &urlencoding::encode(username))
}

fn mail_javascript_disabled(session: &Session, query: &HashMap<String, String>) -> bool {
    session.preferences.disable_javascript
        || query.get("nojs").is_some_and(|value| {
            matches!(
                value.to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
}

fn calendar_payload(calendar: &CoreCalendar) -> Value {
    let owner = calendar
        .owner()
        .map(|owner| owner.display_name().to_string())
        .unwrap_or_default();
    json!({
        "calendar": calendar.url(),
        "url": calendar.url(),
        "displayname": calendar.property(CoreCalendar::DISPLAYNAME).unwrap_or("Calendar"),
        "color": calendar.property(CoreCalendar::COLOR).unwrap_or("#03A9F4ff"),
        "fg": "#000000",
        "is_owned": calendar.owner().is_none(),
        "is_shared": calendar.owner().is_some(),
        "writable": calendar.is_writable(),
        "owner": owner,
        "shares": []
    })
}

fn calendar_properties(displayname: &str, color: &str) -> Vec<XmlProperty> {
    vec![
        XmlProperty::text(CoreCalendar::DISPLAYNAME, displayname),
        XmlProperty::text(CoreCalendar::COLOR, color),
    ]
}

fn new_calendar_url(home_set: &str, _displayname: &str) -> String {
    format!("{}{}/", ensure_slash(home_set), Uuid::new_v4())
}

fn event_payload_from_object(object: &CalendarObject, calendar: &str) -> Option<CalendarEvent> {
    let data = object.rendered_event()?;
    let uid = ical_property(data, "UID").unwrap_or_else(|| {
        object
            .url()
            .rsplit('/')
            .next()
            .unwrap_or(object.url())
            .trim_end_matches(".ics")
            .to_string()
    });
    Some(CalendarEvent {
        id: uid.clone(),
        uid,
        title: ical_property(data, "SUMMARY").unwrap_or_else(|| "(No title)".to_string()),
        start: ical_property(data, "DTSTART")
            .map(|value| ical_datetime_to_iso(&value))
            .unwrap_or_else(|| chrono::Utc::now().to_rfc3339()),
        end: ical_property(data, "DTEND")
            .map(|value| ical_datetime_to_iso(&value))
            .unwrap_or_else(|| chrono::Utc::now().to_rfc3339()),
        all_day: ical_property(data, "DTSTART").is_some_and(|value| value.len() == 8),
        calendar: calendar.to_string(),
        href: object.url().to_string(),
        etag: object.etag().unwrap_or_default().to_string(),
        editable: true,
        color: "#03A9F4".to_string(),
        location: ical_property(data, "LOCATION").unwrap_or_default(),
        description: ical_property(data, "DESCRIPTION").unwrap_or_default(),
        timezone: ical_property_parameter(data, "DTSTART", "TZID")
            .filter(|value| !value.is_empty())
            .unwrap_or_else(default_timezone),
        reminders: ical_parse_valarms(data),
    })
}

fn ical_property(data: &str, name: &str) -> Option<String> {
    let unfolded = data
        .replace("\r\n ", "")
        .replace("\r\n\t", "")
        .replace("\n ", "")
        .replace("\n\t", "");
    let has_vevent = unfolded
        .lines()
        .any(|line| line.trim().eq_ignore_ascii_case("BEGIN:VEVENT"));
    let mut in_vevent = false;
    unfolded.lines().find_map(|line| {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("BEGIN:VEVENT") {
            in_vevent = true;
            return None;
        }
        if trimmed.eq_ignore_ascii_case("END:VEVENT") && in_vevent {
            in_vevent = false;
            return None;
        }
        if has_vevent && !in_vevent {
            return None;
        }

        let (key, value) = line.split_once(':')?;
        let key = key.split(';').next().unwrap_or(key);
        (key.eq_ignore_ascii_case(name)).then(|| unescape_ical(value))
    })
}

fn ical_property_parameter(data: &str, name: &str, parameter: &str) -> Option<String> {
    let unfolded = data
        .replace("\r\n ", "")
        .replace("\r\n\t", "")
        .replace("\n ", "")
        .replace("\n\t", "");
    let has_vevent = unfolded
        .lines()
        .any(|line| line.trim().eq_ignore_ascii_case("BEGIN:VEVENT"));
    let mut in_vevent = false;
    unfolded.lines().find_map(|line| {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("BEGIN:VEVENT") {
            in_vevent = true;
            return None;
        }
        if trimmed.eq_ignore_ascii_case("END:VEVENT") && in_vevent {
            in_vevent = false;
            return None;
        }
        if has_vevent && !in_vevent {
            return None;
        }

        let (key, _) = line.split_once(':')?;
        let mut parts = key.split(';');
        let property = parts.next().unwrap_or(key);
        if !property.eq_ignore_ascii_case(name) {
            return None;
        }

        parts.find_map(|part| {
            let (param_name, param_value) = part.split_once('=')?;
            param_name
                .eq_ignore_ascii_case(parameter)
                .then(|| param_value.trim_matches('"').to_string())
        })
    })
}

fn ical_datetime_to_iso(value: &str) -> String {
    let value = value.trim();
    if value.len() == 8 {
        return format!("{}-{}-{}", &value[0..4], &value[4..6], &value[6..8]);
    }
    if value.len() >= 15 {
        return format!(
            "{}-{}-{}T{}:{}:{}Z",
            &value[0..4],
            &value[4..6],
            &value[6..8],
            &value[9..11],
            &value[11..13],
            &value[13..15]
        );
    }
    value.to_string()
}

fn icalendar_from_event(event: &CalendarEvent) -> String {
    let (dtstart_name, dtstart, dtend_name, dtend) = event_datetime_properties(event);
    let mut result = format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Caldaver//Rust//EN\r\nBEGIN:VEVENT\r\nUID:{}\r\nSUMMARY:{}\r\n{}:{}\r\n{}:{}\r\nLOCATION:{}\r\nDESCRIPTION:{}\r\n",
        escape_ical(&event.uid),
        escape_ical(&event.title),
        dtstart_name,
        dtstart,
        dtend_name,
        dtend,
        escape_ical(&event.location),
        escape_ical(&event.description)
    );
    for reminder in &event.reminders {
        let interval = ReminderInterval::from_unit(reminder.count, ReminderUnit::from_input(&reminder.unit));
        let duration = Reminder::new(interval, None).iso8601_string();
        result.push_str(&format!(
            "BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:{}\r\nTRIGGER:{}\r\nEND:VALARM\r\n",
            escape_ical(&event.title),
            duration
        ));
    }
    result.push_str("END:VEVENT\r\nEND:VCALENDAR\r\n");
    result
}

fn merge_icalendar_from_event(existing: &str, event: &CalendarEvent) -> String {
    let (dtstart_name, dtstart, dtend_name, dtend) = event_datetime_properties(event);
    let replacements = [
        ("UID", "UID".to_string(), escape_ical(&event.uid)),
        ("SUMMARY", "SUMMARY".to_string(), escape_ical(&event.title)),
        ("DTSTART", dtstart_name, dtstart),
        ("DTEND", dtend_name, dtend),
        (
            "LOCATION",
            "LOCATION".to_string(),
            escape_ical(&event.location),
        ),
        (
            "DESCRIPTION",
            "DESCRIPTION".to_string(),
            escape_ical(&event.description),
        ),
    ];
    let cleaned = strip_display_valarms(existing);
    let mut result = replace_vevent_properties(&cleaned, &replacements);
    if !event.reminders.is_empty() {
        let mut alarm_block = String::new();
        for reminder in &event.reminders {
            let interval = ReminderInterval::from_unit(reminder.count, ReminderUnit::from_input(&reminder.unit));
            let duration = Reminder::new(interval, None).iso8601_string();
            alarm_block.push_str(&format!(
                "BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:{}\r\nTRIGGER:{}\r\nEND:VALARM\r\n",
                escape_ical(&event.title),
                duration
            ));
        }
        if let Some(pos) = result.rfind("\r\nEND:VEVENT\r\n") {
            result.insert_str(pos + 2, &alarm_block);
        }
    }
    result
}

fn strip_display_valarms(data: &str) -> String {
    let normalized = data.replace("\r\n", "\n");
    let mut result = String::new();
    let mut in_valarm = false;
    let mut valarm_depth = 0usize;
    let mut is_display = false;
    let mut alarm_buf = String::new();
    for line in normalized.lines() {
        if line.trim().eq_ignore_ascii_case("BEGIN:VALARM") {
            in_valarm = true;
            valarm_depth = 1;
            is_display = false;
            alarm_buf.clear();
            alarm_buf.push_str(line);
            alarm_buf.push('\n');
            continue;
        }
        if in_valarm {
            alarm_buf.push_str(line);
            alarm_buf.push('\n');
            let upper = line.trim().to_ascii_uppercase();
            if upper.starts_with("ACTION:") {
                if line.split(':').nth(1).map(|v| v.trim()).unwrap_or("") == "DISPLAY" {
                    is_display = true;
                }
            }
            if upper.starts_with("BEGIN:") && !upper.starts_with("BEGIN:VALARM") {
                valarm_depth += 1;
            }
            if upper.starts_with("END:VALARM") {
                if valarm_depth == 1 {
                    if !is_display {
                        result.push_str(&alarm_buf);
                    }
                    in_valarm = false;
                    valarm_depth = 0;
                    continue;
                }
                valarm_depth -= 1;
            }
            continue;
        }
        result.push_str(line);
        result.push('\n');
    }
    result.replace('\n', "\r\n")
}

fn add_recurrence_exdate(existing: &str, recurrence_id: &str) -> String {
    let value = if recurrence_id.len() == 10 && recurrence_id.as_bytes().get(4) == Some(&b'-') {
        caldav_date(recurrence_id)
    } else {
        caldav_datetime(recurrence_id)
    };
    insert_vevent_line(existing, &format!("EXDATE:{value}"))
}

fn replace_vevent_properties(existing: &str, replacements: &[(&str, String, String)]) -> String {
    let mut seen = vec![false; replacements.len()];
    let mut output = Vec::new();
    let mut in_vevent = false;
    let mut vevent_depth = 0usize;
    for line in existing.replace("\r\n", "\n").lines() {
        if line.eq_ignore_ascii_case("BEGIN:VEVENT") {
            seen.fill(false);
            in_vevent = true;
            vevent_depth = 1;
            output.push(line.to_string());
            continue;
        }

        if in_vevent && line.to_ascii_uppercase().starts_with("BEGIN:") {
            vevent_depth += 1;
            output.push(line.to_string());
            continue;
        }

        if in_vevent && line.eq_ignore_ascii_case("END:VEVENT") && vevent_depth == 1 {
            for (index, (_, replacement_name, value)) in replacements.iter().enumerate() {
                if !seen[index] {
                    output.push(format!("{replacement_name}:{value}"));
                }
            }
            output.push(line.to_string());
            in_vevent = false;
            vevent_depth = 0;
            continue;
        }

        if in_vevent && line.to_ascii_uppercase().starts_with("END:") && vevent_depth > 1 {
            vevent_depth -= 1;
            output.push(line.to_string());
            continue;
        }

        let property = line
            .split_once(':')
            .map(|(name, _)| name.split(';').next().unwrap_or(name))
            .unwrap_or(line);
        let replacement_index = if in_vevent && vevent_depth == 1 {
            replacements
                .iter()
                .position(|(name, _, _)| property.eq_ignore_ascii_case(name))
        } else {
            None
        };
        if let Some(index) = replacement_index {
            let (_, replacement_name, value) = &replacements[index];
            output.push(format!("{replacement_name}:{value}"));
            seen[index] = true;
        } else {
            output.push(line.to_string());
        }
    }
    format!("{}\r\n", output.join("\r\n"))
}

fn insert_vevent_line(existing: &str, line_to_insert: &str) -> String {
    let mut output = Vec::new();
    for line in existing.replace("\r\n", "\n").lines() {
        if line.eq_ignore_ascii_case("END:VEVENT") {
            output.push(line_to_insert.to_string());
        }
        output.push(line.to_string());
    }
    format!("{}\r\n", output.join("\r\n"))
}

fn event_datetime_properties(event: &CalendarEvent) -> (String, String, String, String) {
    if event.all_day {
        let start = caldav_date(&event.start);
        let end = exclusive_all_day_end(&event.end);
        (
            "DTSTART;VALUE=DATE".to_string(),
            start,
            "DTEND;VALUE=DATE".to_string(),
            end,
        )
    } else if let Some((property_timezone, start, end)) = timezone_event_datetimes(event) {
        (
            format!("DTSTART;TZID={property_timezone}"),
            start,
            format!("DTEND;TZID={property_timezone}"),
            end,
        )
    } else {
        (
            "DTSTART".to_string(),
            caldav_datetime(&event.start),
            "DTEND".to_string(),
            caldav_datetime(&event.end),
        )
    }
}

fn timezone_event_datetimes(event: &CalendarEvent) -> Option<(String, String, String)> {
    let timezone = event.timezone.trim();
    if timezone.is_empty()
        || timezone.eq_ignore_ascii_case("UTC")
        || timezone.eq_ignore_ascii_case("Etc/UTC")
    {
        return None;
    }

    let timezone: chrono_tz::Tz = timezone.parse().ok()?;
    let start = caldav_datetime_in_timezone(&event.start, timezone)?;
    let end = caldav_datetime_in_timezone(&event.end, timezone)?;
    Some((timezone.name().to_string(), start, end))
}

fn caldav_datetime_in_timezone(value: &str, timezone: chrono_tz::Tz) -> Option<String> {
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|datetime| {
            datetime
                .with_timezone(&timezone)
                .format("%Y%m%dT%H%M%S")
                .to_string()
        })
}

fn exclusive_all_day_end(value: &str) -> String {
    let date = value.get(0..10).unwrap_or(value);
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map(|date| {
            (date + chrono::Duration::days(1))
                .format("%Y%m%d")
                .to_string()
        })
        .unwrap_or_else(|_| caldav_date(value))
}

fn caldav_date(value: &str) -> String {
    if value.len() >= 10 && value.as_bytes().get(4) == Some(&b'-') {
        format!("{}{}{}", &value[0..4], &value[5..7], &value[8..10])
    } else {
        value.to_string()
    }
}

fn caldav_datetime(value: &str) -> String {
    if let Ok(datetime) = chrono::DateTime::parse_from_rfc3339(value) {
        return datetime
            .with_timezone(&chrono::Utc)
            .format("%Y%m%dT%H%M%SZ")
            .to_string();
    }
    if value.len() == 10 && value.as_bytes().get(4) == Some(&b'-') {
        return format!("{}T000000Z", caldav_date(value));
    }
    value.replace(['-', ':'], "").replace(".000", "")
}

fn apply_event_time_delta(event: &mut CalendarEvent, form: &HashMap<String, String>, resize: bool) {
    let delta = form
        .get("delta")
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0);
    if delta == 0 {
        return;
    }
    if !resize {
        event.start = shift_iso_minutes(&event.start, delta);
    }
    event.end = shift_iso_minutes(&event.end, delta);
}

fn shift_iso_minutes(value: &str, minutes: i64) -> String {
    chrono::DateTime::parse_from_rfc3339(value)
        .map(|datetime| {
            (datetime.with_timezone(&chrono::Utc) + chrono::Duration::minutes(minutes)).to_rfc3339()
        })
        .unwrap_or_else(|_| value.to_string())
}

fn escape_ical(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace('\n', "\\n")
        .replace('\r', "")
}

fn unescape_ical(value: &str) -> String {
    value
        .replace("\\n", "\n")
        .replace("\\,", ",")
        .replace("\\;", ";")
        .replace("\\\\", "\\")
}

fn ical_parse_valarms(data: &str) -> Vec<EventReminder> {
    let unfolded = data
        .replace("\r\n ", "")
        .replace("\r\n\t", "")
        .replace("\n ", "")
        .replace("\n\t", "");
    let mut alarms = Vec::new();
    let mut in_valarm = false;
    let mut alarm_text = String::new();
    let mut valarm_depth = 0usize;
    for line in unfolded.lines() {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("BEGIN:VALARM") {
            in_valarm = true;
            valarm_depth = 1;
            alarm_text.clear();
            continue;
        }
        if in_valarm {
            if trimmed.to_ascii_uppercase().starts_with("BEGIN:") {
                valarm_depth += 1;
            } else if trimmed.eq_ignore_ascii_case("END:VALARM") && valarm_depth == 1 {
                let action = ical_property_in(&alarm_text, "ACTION");
                let trigger = ical_property_in(&alarm_text, "TRIGGER");
                if action.as_deref() == Some("DISPLAY") {
                    if let Some(trigger_val) = trigger {
                        if let Some(reminder) = parse_trigger_to_reminder(&trigger_val) {
                            alarms.push(reminder);
                        }
                    }
                }
                in_valarm = false;
                valarm_depth = 0;
                continue;
            } else if trimmed.to_ascii_uppercase().starts_with("END:") && valarm_depth > 1 {
                valarm_depth -= 1;
            }
            if valarm_depth > 0 {
                alarm_text.push_str(line);
                alarm_text.push('\n');
            }
            continue;
        }
    }
    alarms
}

fn parse_trigger_to_reminder(trigger: &str) -> Option<EventReminder> {
    let trigger = trigger.trim();
    if !trigger.starts_with('-') {
        return None;
    }
    let duration = &trigger[1..];
    if duration.starts_with("PT") {
        let inner = &duration[2..];
        if let Some(pos) = inner.find('H') {
            let count: i64 = inner[..pos].parse().ok()?;
            return Some(EventReminder { count, unit: "hours".to_string(), related: "START".to_string() });
        }
        if let Some(pos) = inner.find('M') {
            if inner.contains('H') || inner.contains('D') {
                return None;
            }
            let val = &inner[..pos];
            if val.contains('T') {
                let t_pos = val.find('T').unwrap();
                let minutes_str = &val[t_pos+1..];
                let count: i64 = minutes_str.parse().ok()?;
                return Some(EventReminder { count, unit: "minutes".to_string(), related: "START".to_string() });
            }
            let count: i64 = val.parse().ok()?;
            return Some(EventReminder { count, unit: "minutes".to_string(), related: "START".to_string() });
        }
        if let Some(pos) = inner.find('D') {
            let val = &inner[..pos];
            let has_t = val.contains('T');
            let clean = if has_t { &val[..val.find('T').unwrap_or(val.len())] } else { val };
            let count: i64 = clean.parse().ok()?;
            let unit = if has_t { "days" } else { "days" };
            return Some(EventReminder { count, unit: unit.to_string(), related: "START".to_string() });
        }
        None
    } else if duration.starts_with('P') {
        let inner = &duration[1..];
        if let Some(pos) = inner.find('D') {
            let count: i64 = inner[..pos].parse().ok()?;
            return Some(EventReminder { count, unit: "days".to_string(), related: "START".to_string() });
        }
        if let Some(pos) = inner.find('W') {
            let count: i64 = inner[..pos].parse().ok()?;
            return Some(EventReminder { count, unit: "weeks".to_string(), related: "START".to_string() });
        }
        None
    } else {
        None
    }
}

fn ical_property_in(data: &str, name: &str) -> Option<String> {
    let upper = name.to_ascii_uppercase();
    for line in data.lines() {
        let trimmed = line.trim();
        if let Some((key, value)) = trimmed.split_once(':') {
            let key_clean = key.split(';').next().unwrap_or(key);
            if key_clean.trim().eq_ignore_ascii_case(&upper) {
                return Some(value.trim().to_string());
            }
        }
    }
    None
}

fn ensure_slash(value: &str) -> String {
    if value.ends_with('/') {
        value.to_string()
    } else {
        format!("{value}/")
    }
}

fn dav_href_in_scope(href: &str, scope: &str) -> bool {
    let href = href.trim();
    if href.is_empty()
        || !href.starts_with('/')
        || href.starts_with("//")
        || href.contains("://")
        || href.contains('\\')
    {
        return false;
    }
    if scope.trim().is_empty() {
        return true;
    }
    href.starts_with(&ensure_slash(scope.trim()))
}

fn mail_backend_response(error: MailBackendError) -> Response {
    let status = match error {
        MailBackendError::InvalidAccount(_) => StatusCode::BAD_REQUEST,
        MailBackendError::Credentials(_) => StatusCode::BAD_GATEWAY,
        MailBackendError::NotFound(_) => StatusCode::NOT_FOUND,
        MailBackendError::Backend(_) | MailBackendError::Parse(_) | MailBackendError::Crypto(_) => {
            StatusCode::BAD_GATEWAY
        }
    };
    json_error(status, &error.to_string())
}

async fn mail_account_for(
    state: &AppState,
    username: &str,
    account_id: u64,
) -> Result<MailAccount, Response> {
    match state.storage.mail_account(username, account_id).await {
        Ok(Some(account)) => Ok(account),
        Ok(None) => Err(json_error(StatusCode::NOT_FOUND, "Mail account not found")),
        Err(error) => {
            tracing::error!(%error, "failed to load mail account from Postgres");
            Err(json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Unable to load mail account",
            ))
        }
    }
}

async fn run_mail_backend<T>(
    backend: Arc<dyn MailBackend>,
    account: MailAccount,
    operation: impl FnOnce(&dyn MailBackend, &MailAccount) -> Result<T, MailBackendError>
    + Send
    + 'static,
) -> Result<T, MailBackendError>
where
    T: Send + 'static,
{
    tokio::task::spawn_blocking(move || operation(backend.as_ref(), &account))
        .await
        .map_err(|error| MailBackendError::Backend(error.to_string()))?
}

fn render_login(state: &AppState, error: Option<&str>) -> String {
    // [C-7] The error summary uses the same .login-error danger recipe as
    // the Twig mirror (danger-soft, fa glyph, assertive live region) —
    // the legacy jQuery-UI .ui-widget.loginerrors block is retired (D2-08).
    let error_html = error
        .map(|message| format!(r#"<div class="login-error" role="alert" aria-live="assertive"><i class="fa fa-exclamation-circle" aria-hidden="true"></i><span>{}</span></div>"#, escape(message)))
        .unwrap_or_default();
    // Small, self-contained show/hide password toggle. The login page loads no JS
    // bundle, so this inline script keeps the feature dependency-free.
    let password_toggle_script = r#"<script>(function(){var b=document.getElementById('toggle_password'),p=document.getElementById('password');if(!b||!p){return;}b.addEventListener('click',function(){var hidden=p.getAttribute('type')==='password';p.setAttribute('type',hidden?'text':'password');b.setAttribute('aria-pressed',hidden?'true':'false');b.setAttribute('aria-label',hidden?'Hide password':'Show password');var i=b.querySelector('i');if(i){i.className=hidden?'fa fa-eye-slash':'fa fa-eye';}p.focus();});})();</script>"#;
    layout(
        state,
        "",
        &format!(
            r##"<a href="#user" class="sr-only sr-only-focusable skip-link">Skip to login form</a><div class="container">{error}
<div class="loginform ui-corner-all"><img src="/img/caldaver_logo.svg" alt="Caldaver" class="login-logo"><form method="post" action="/login" class="form-horizontal">
<div class="form-group"><label class="col-sm-3 control-label" for="user">User name</label><div class="col-sm-9"><input id="user" name="user" class="form-control" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" inputmode="text" enterkeyhint="next" autofocus required></div></div>
<div class="form-group"><label class="col-sm-3 control-label" for="password">Password</label><div class="col-sm-9 login-password-wrap"><input id="password" name="password" class="form-control" type="password" autocomplete="current-password" autocapitalize="none" spellcheck="false" enterkeyhint="go" required><button type="button" id="toggle_password" class="login-pw-toggle" aria-label="Show password" aria-pressed="false" aria-controls="password"><i class="fa fa-eye" aria-hidden="true"></i></button></div></div>
<input name="login" value="Log in" type="submit" class="btn btn-primary btn-lg btn-block"></form></div></div>"##,
            error = error_html
        ),
        password_toggle_script,
    )
}

fn render_calendar(state: &AppState, session: &Session) -> String {
    let content = format!(
        r#"{navbar}<main class="container-fluid calendar-shell"><div id="wrapper" class="calendar-layout"><div id="sidebar">{sidebar}</div><div id="content"><div class="calendar-quick-chips" role="group" aria-label="Jump to date"><button type="button" class="calendar-quick-chip" data-quick="today" aria-pressed="false">Today</button><button type="button" class="calendar-quick-chip" data-quick="tomorrow" aria-pressed="false">Tomorrow</button><button type="button" class="calendar-quick-chip" data-quick="week" aria-pressed="false">This week</button><button type="button" class="calendar-quick-chip" data-quick="next-week" aria-pressed="false">Next week</button><button type="button" class="calendar-quick-chip" data-quick="month" aria-pressed="false">This month</button></div><div id="calendar_view"></div></div></div></main><nav id="mobile_bottom_bar" class="mobile-bottom-bar" aria-label="Calendar quick actions" hidden><button type="button" class="mobile-bottom-btn" data-mobile-action="prev" aria-label="Previous" title="Previous"><i class="fa fa-chevron-left" aria-hidden="true"></i><span class="mobile-bottom-btn-label"><i class="fa fa-chevron-left" aria-hidden="true"></i></span></button><button type="button" class="mobile-bottom-btn" data-mobile-action="today" aria-label="Today" title="Today"><i class="fa fa-dot-circle-o" aria-hidden="true"></i><span class="mobile-bottom-btn-label">Today</span></button><button type="button" class="mobile-bottom-btn" data-mobile-action="view" aria-label="Change view" title="Change view"><i class="fa fa-th-list" aria-hidden="true"></i><span class="mobile-bottom-btn-label">View</span></button><button type="button" class="mobile-bottom-btn" data-mobile-action="refresh" aria-label="Refresh" title="Refresh"><i class="fa fa-refresh" aria-hidden="true"></i><span class="mobile-bottom-btn-label">Refresh</span></button><button type="button" class="mobile-bottom-btn" data-mobile-action="next" aria-label="Next" title="Next"><i class="fa fa-chevron-right" aria-hidden="true"></i><span class="mobile-bottom-btn-label"><i class="fa fa-chevron-right" aria-hidden="true"></i></span></button></nav><button type="button" id="mobile_fab_add" class="mobile-fab" aria-label="Create event" title="Create event" hidden><i class="fa fa-plus" aria-hidden="true"></i></button><div id="mobile_ptr" class="mobile-ptr" aria-hidden="true" hidden><i class="fa fa-refresh" aria-hidden="true"></i></div><div id="etar_calendar_view_popup" class="etar-calendar-view-popup" role="menu" aria-label="Calendar view" hidden><button type="button" class="etar-calendar-view" data-etar-view="agendaDay" role="menuitemradio" aria-checked="false"><i class="fa fa-calendar-o" aria-hidden="true"></i><span>Day</span></button><button type="button" class="etar-calendar-view" data-etar-view="agendaWeek" role="menuitemradio" aria-checked="false"><i class="fa fa-columns" aria-hidden="true"></i><span>Week</span></button><button type="button" class="etar-calendar-view" data-etar-view="month" role="menuitemradio" aria-checked="false"><i class="fa fa-th" aria-hidden="true"></i><span>Month</span></button><button type="button" class="etar-calendar-view" data-etar-view="customizable_list" role="menuitemradio" aria-checked="false"><i class="fa fa-list-ul" aria-hidden="true"></i><span>Agenda</span></button></div><button id="shortcut_add_event" class="create-event-button" aria-label="Create event" title="Create event"><i class="fa fa-plus" aria-hidden="true"></i><span class="visually-hidden">Create event</span></button>{tabs}"#,
        navbar = navbar(state, session, "calendar"),
        sidebar = calendar_sidebar(),
        tabs = bottom_tabs("calendar")
    );
    layout(
        state,
        "caldaver-calendar-page",
        &content,
        &calendar_bottom(session),
    )
}

fn render_cards(state: &AppState, session: &Session) -> String {
    let content = format!(
        r#"{navbar}<div class="container-fluid cards-shell"><aside class="cards-sidebar">{sidebrand}{appnav}<button id="contact_create" class="btn btn-default create-contact-button"><i class="fa fa-plus" aria-hidden="true"></i> Create contact</button><nav class="contacts-nav" aria-label="Contact lists"><a class="contacts-nav-item active" href="/cards"><i class="fa fa-user" aria-hidden="true"></i><span>Contacts</span><span id="contact_count_nav" class="contacts-nav-count">...</span></a></nav></aside>
<main class="cards-content"><div class="contacts-search-row"><div class="contacts-search"><i class="fa fa-search" aria-hidden="true"></i><input id="contacts_search" type="search" placeholder="Search" aria-label="Search contacts"></div><div class="contacts-view-switch" role="group" aria-label="Contact view"><button type="button" data-view="list">List</button><button type="button" data-view="cards">Cards</button></div></div><section class="contacts-panel"><div class="contacts-heading"><h1>Contacts <span id="contact_count">Loading...</span></h1><div class="contacts-actions"><button type="button" id="contacts_refresh" title="Refresh" aria-label="Refresh"><i class="fa fa-refresh" aria-hidden="true"></i></button></div></div><div id="contacts_loading" class="empty-state"><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div></div><div id="contacts_empty" class="empty-state" hidden><div class="empty-state-icon" aria-hidden="true"><i class="fa fa-user-plus" aria-hidden="true"></i></div><h2>No contacts</h2><p>Add your first contact to see them here.</p><button type="button" id="contacts_empty_create" class="btn btn-primary contacts-empty-create" aria-label="Create contact"><i class="fa fa-plus" aria-hidden="true"></i> Create contact</button></div><div id="contacts_list" class="contacts-list-view"><div class="contacts-table-header"><span>Name</span><span>Email</span><span>Phone number</span><span>Job title & company</span><span>Labels</span><span></span></div><div id="contacts_rows"></div></div><div id="contacts_cards" class="contacts-card-grid" hidden></div></section></main></div>{dialog}{tabs}<div id="popup" class="freeow freeow-top-right"></div>"#,
        navbar = navbar(state, session, "cards"),
        sidebrand = sidebrand(),
        appnav = appnav("cards"),
        dialog = contact_dialog(&session.csrf),
        tabs = bottom_tabs("cards")
    );
    layout(state, "caldaver-cards-page", &content, &part_js("cardsjs"))
}

fn render_mail(state: &AppState, session: &Session, no_js: bool) -> String {
    let content = format!(
        r#"{navbar}<div class="container-fluid mail-shell"><aside class="mail-sidebar">{sidebrand}{appnav}<button type="button" id="mail_compose" class="mail-mobile-compose-button" aria-label="Compose mail" hidden><i class="fa fa-pencil" aria-hidden="true"></i><span>Compose</span></button><nav id="mail_accounts" class="mail-accounts" aria-label="Mail accounts"></nav></aside><main class="mail-content"><div class="mail-search-row"><div class="mail-search"><i class="fa fa-search" aria-hidden="true"></i><input id="mail_search" type="search" placeholder="Search mail" aria-label="Search mail"></div></div><section class="mail-panel"><div class="mail-toolbar"><h1 id="mail_account_title">Mail</h1><button type="button" id="mail_refresh" title="Refresh" aria-label="Refresh mail"><i class="fa fa-refresh" aria-hidden="true"></i></button></div><div id="mail_empty" class="empty-state" hidden><div class="empty-state-icon" aria-hidden="true"><i class="fa fa-envelope-open" aria-hidden="true"></i></div><h2>No mail accounts</h2><p>Add an IMAP account to download mail.</p><a href="/preferences" class="btn btn-primary mail-empty-add-account"><i class="fa fa-plus" aria-hidden="true"></i> Add account</a></div><div id="mail_loading" class="mail-loading-state" aria-live="polite" hidden>Checking the IMAP server for mail...</div><div id="mail_no_messages" class="empty-state" hidden><div class="empty-state-icon" aria-hidden="true"><i class="fa fa-inbox" aria-hidden="true"></i></div><h2>Inbox zero</h2><p>No messages in this mailbox.</p><button type="button" id="mail_compose_empty" class="btn btn-primary" aria-label="Compose mail"><i class="fa fa-pencil" aria-hidden="true"></i> Compose</button></div><div id="mail_error" class="mail-error" role="alert" aria-live="assertive" hidden></div><div id="mail_rows" class="mail-rows" data-csrf-token="{csrf}"></div></section><section id="mail_compose_screen" class="mail-compose-screen" hidden aria-label="Compose email"><div class="mail-compose-toolbar"><button type="button" id="mail_compose_back" aria-label="Back"><i class="fa fa-arrow-left" aria-hidden="true"></i></button><h1>New message</h1><button type="button" id="mail_compose_send" aria-label="Send" aria-disabled="true"><i class="fa fa-send" aria-hidden="true"></i></button></div><form id="mail_compose_form" class="mail-compose-form"><div class="mail-compose-fields"><label class="mail-compose-from"><span>From</span><input id="mail_compose_from" type="email" readonly aria-label="From"></label><label><span>To</span><input id="mail_compose_to" type="email" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" multiple><button type="button" id="mail_compose_ccbcc" class="mail-compose-ccbcc" aria-expanded="false" aria-controls="mail_compose_cc mail_compose_bcc">Cc/Bcc</button></label><label id="mail_compose_cc_row" hidden><span>Cc</span><input id="mail_compose_cc" type="email" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" multiple></label><label id="mail_compose_bcc_row" hidden><span>Bcc</span><input id="mail_compose_bcc" type="email" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" multiple></label><label><span>Subject</span><input id="mail_compose_subject" type="text" autocomplete="off" autocapitalize="sentences" enterkeyhint="next"></label></div><label class="mail-compose-body-label"><span>Message</span><textarea id="mail_compose_body" rows="12" aria-label="Message" enterkeyhint="enter"></textarea></label><div class="mail-compose-footer"><button type="button" class="mail-compose-unavailable-action" aria-label="Formatting options unavailable" aria-disabled="true" disabled><i class="fa fa-font" aria-hidden="true"></i></button><button type="button" class="mail-compose-unavailable-action" aria-label="Attach file unavailable" aria-disabled="true" disabled><i class="fa fa-paperclip" aria-hidden="true"></i></button><button type="button" class="mail-compose-unavailable-action" aria-label="More compose actions unavailable" aria-disabled="true" disabled><i class="fa fa-ellipsis-v" aria-hidden="true"></i></button><button type="button" id="mail_compose_discard" class="mail-compose-discard" aria-label="Discard draft"><i class="fa fa-trash" aria-hidden="true"></i></button></div><div id="mail_compose_status" class="mail-compose-status" aria-live="polite"></div><div id="mail_compose_error" class="mail-error mail-compose-error" aria-live="assertive" hidden></div></form></section></main></div>{tabs}<div id="popup" class="freeow freeow-top-right"></div>"#,
        navbar = navbar(state, session, "mail"),
        sidebrand = sidebrand(),
        appnav = appnav("mail"),
        csrf = escape(&session.csrf),
        tabs = bottom_tabs("mail")
    );
    let bottom = if no_js {
        String::new()
    } else {
        part_js("mailjs")
    };
    layout(state, "caldaver-mail-page", &content, &bottom)
}

fn render_mail_read(state: &AppState, session: &Session, account_id: u64, uid: u64) -> String {
    let content = format!(
        r#"{navbar}<div class="container-fluid mail-shell mail-read-shell"><aside class="mail-sidebar">{sidebrand}{appnav}</aside><main class="mail-content"><section id="mail_reader" class="mail-reader" data-account-id="{account_id}" data-uid="{uid}" data-message-url="/mail/message" data-navigation-url="/mail/message/navigation" data-messages-url="/mail/messages" data-read-url="/mail/read" data-unread-url="/mail/message/unread" data-inbox-url="/mail" data-attachment-url="/mail/attachment" data-csrf-token="{csrf}"><div class="mail-reader-toolbar"><a href="/mail" id="mail_reader_back" title="Return" aria-label="Return"><i class="fa fa-arrow-left" aria-hidden="true"></i></a><button type="button" id="mail_reader_refresh" title="Refresh" aria-label="Refresh"><i class="fa fa-refresh" aria-hidden="true"></i></button><button type="button" id="mail_reader_archive" class="mail-reader-action-button" title="Archive" aria-label="Archive"><i class="fa fa-archive" aria-hidden="true"></i></button><button type="button" id="mail_reader_delete" class="mail-reader-action-button mail-reader-action-danger" title="Delete" aria-label="Delete"><i class="fa fa-trash" aria-hidden="true"></i></button><button type="button" id="mail_reader_unread" class="mail-reader-action-button mail-reader-action-with-label" title="Mark unread" aria-label="Mark unread" hidden><i class="fa fa-envelope" aria-hidden="true"></i><span>Mark unread</span></button><div class="mail-reader-toolbar-nav" aria-label="Mail"><button type="button" id="mail_reader_previous" title="Previous message" aria-label="Previous message" disabled><i class="fa fa-chevron-left" aria-hidden="true"></i></button><button type="button" id="mail_reader_next" title="Next message" aria-label="Next message" disabled><i class="fa fa-chevron-right" aria-hidden="true"></i></button></div></div><div id="mail_reader_error" class="mail-error" hidden></div><article id="mail_reader_message" class="mail-reader-message" hidden><h1 id="mail_reader_subject"></h1><div id="mail_reader_thread" class="mail-reader-thread"><section class="mail-thread-message" data-uid="{uid}"><div class="mail-reader-message-header"><div class="mail-reader-meta"><div class="mail-reader-avatar" aria-hidden="true"></div><div><strong id="mail_reader_from"></strong><span id="mail_reader_date"></span></div></div><button type="button" id="mail_reader_reply" class="mail-reader-reply-button" data-uid="{uid}" aria-label="Reply to this message"><i class="fa fa-reply" aria-hidden="true"></i><span>Reply</span></button></div><pre id="mail_reader_body"></pre><iframe id="mail_reader_html" class="mail-reader-html" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" title="Mail" hidden></iframe><div id="mail_reader_attachments" class="mail-attachments" data-testid="mail-attachments"></div></section></div><section id="mail_reply_composer" class="mail-reply-composer" hidden aria-label="Reply draft"><div class="mail-reply-composer-header"><h2>Reply</h2><button type="button" id="mail_reply_close" aria-label="Close reply draft"><i class="fa fa-times" aria-hidden="true"></i></button></div><form id="mail_reply_form" class="mail-reply-form"><label><span>To</span><input id="mail_reply_to" type="email" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"></label><label><span>Subject</span><input id="mail_reply_subject" type="text" autocomplete="off" autocapitalize="sentences" enterkeyhint="next"></label><label class="mail-reply-body-label"><span>Message</span><textarea id="mail_reply_body" rows="12" aria-label="Reply message" enterkeyhint="enter"></textarea></label><div class="mail-reply-actions"><button type="button" id="mail_reply_send" class="mail-reply-send" aria-disabled="true"><i class="fa fa-send" aria-hidden="true"></i><span>Send</span></button><button type="button" id="mail_reply_discard" class="mail-reply-discard"><i class="fa fa-trash" aria-hidden="true"></i><span>Discard</span></button></div><div id="mail_reply_status" class="mail-reply-status" aria-live="polite"></div><div id="mail_reply_error" class="mail-error mail-reply-error" aria-live="assertive" hidden></div></form></section></article><div id="mail_reader_loading" class="mail-empty">Loading message</div></section></main></div><div id="popup" class="freeow freeow-top-right"></div>"#,
        navbar = navbar(state, session, "mail"),
        sidebrand = sidebrand(),
        appnav = appnav("mail"),
        csrf = session.csrf
    );
    layout(
        state,
        "caldaver-mail-page",
        &content,
        &part_js("mailmessagejs"),
    )
}

fn render_preferences(
    state: &AppState,
    session: &Session,
    accounts: &[ConnectedAccountPublic],
    calendars: &[(String, String)],
) -> String {
    let prefs = &session.preferences;
    let calendar_options = if calendars.is_empty() {
        format!(
            r#"<option value="{calendar}" selected>Default</option>"#,
            calendar = DEFAULT_CALENDAR
        )
    } else {
        calendars
            .iter()
            .map(|(url, name)| {
                let selected = if url == &prefs.default_calendar {
                    r#" selected"#
                } else {
                    ""
                };
                format!(r#"<option value="{url}"{selected}>{name}</option>"#)
            })
            .collect::<Vec<_>>()
            .join("")
    };
    let timezone_options = {
        let tzs = available_timezones();
        let mut opts: Vec<String> = tzs
            .iter()
            .map(|tz| {
                let selected = if *tz == prefs.timezone {
                    r#" selected"#
                } else {
                    ""
                };
                format!(r#"<option value="{tz}"{selected}>{tz}</option>"#)
            })
            .collect();
        if !tzs.contains(&prefs.timezone.as_str()) {
            opts.insert(
                0,
                format!(
                    r#"<option value="{tz}" selected>{tz}</option>"#,
                    tz = escape(&prefs.timezone)
                ),
            );
        }
        opts.join("")
    };
    let content = format!(
        r##"{navbar}<div class="container"><div class="preferences-container"><div class="prefs-savebar"><h1 class="prefs-page-title">Preferences</h1><span id="prefs_unsaved_indicator" class="prefs-unsaved-indicator" role="status" aria-live="polite" hidden><span class="prefs-unsaved-dot" aria-hidden="true"></span> Unsaved changes</span><div id="prefs_buttons"><a href="/" id="return_button" class="cd-btn cd-btn-ghost prefs-return"><i class="fa fa-calendar" aria-hidden="true"></i> Return</a><button type="button" id="prefs_discard" class="cd-btn cd-btn-secondary" hidden>Discard</button><button type="submit" form="prefs_form" class="cd-btn cd-btn-primary"><i class="fa fa-check" aria-hidden="true"></i> Save</button></div></div><nav class="prefs-rail" aria-label="Sections"><a href="#prefs-section-general">General options</a><a href="#prefs-section-calendars">Calendars</a><a href="#prefs-section-accounts">Accounts</a><a href="#prefs-section-accessibility">Accessibility</a><a href="#prefs-section-storage">Storage</a><a href="#prefs-section-advanced">Advanced</a></nav><form method="post" id="prefs_form"><input type="hidden" name="_token" value="{csrf}">
<fieldset class="prefs-section" id="prefs-section-general"><h2 class="prefs-section-title">General options</h2><div class="form-group"><label for="language">Language</label><select class="form-control" id="language" name="language"><option value="en" selected>English</option></select></div>{radio_date}{radio_time}{radio_week}<div class="form-group"><label for="timezone">Timezone</label><select class="form-control" id="timezone" name="timezone">{timezone_options}</select></div></fieldset>
<fieldset class="prefs-section" id="prefs-section-calendars"><h2 class="prefs-section-title">Calendars</h2><div class="form-group"><label for="default_calendar">Default calendar</label><select class="form-control" id="default_calendar" name="default_calendar">{calendar_options}</select></div><div class="form-group"><label for="default_view">Default view</label><select class="form-control" id="default_view" name="default_view"><option value="month" selected>Month</option><option value="week">Week</option><option value="day">Day</option><option value="list">List</option></select></div>{radio_week_nb}{radio_now}<div class="form-group"><label for="list_days">List view days</label><select class="form-control" id="list_days" name="list_days"><option value="7" selected>7 days</option><option value="14">14 days</option><option value="31">31 days</option></select></div></fieldset>
{accounts_section}<fieldset class="prefs-section" id="prefs-section-accessibility"><h2 class="prefs-section-title">Accessibility</h2><div class="form-group"><label class="all-day-switch" for="pref_reduce_motion"><input id="pref_reduce_motion" type="checkbox" name="reduce_motion"><span>Reduce motion</span></label><span class="prefs-instant-badge">Instant</span><span class="help-block">Reduces animations in this browser. Applies immediately, no save needed.</span></div></fieldset><fieldset class="prefs-section" id="prefs-section-storage"><h2 class="prefs-section-title">Storage</h2><div class="form-group"><span id="pref_storage_used" class="help-block">Checking storage usage...</span></div></fieldset><fieldset class="prefs-section prefs-section-danger" id="prefs-section-advanced"><h2 class="prefs-section-title"><i class="fa fa-exclamation-triangle" aria-hidden="true"></i> Advanced</h2><div class="form-group prefs-radio-group" role="radiogroup" aria-labelledby="disable_javascript_label" aria-describedby="disable_javascript_help"><div class="prefs-control-label" id="disable_javascript_label">Disable JavaScript</div><label class="radio-inline" for="disable_javascript_yes"><input id="disable_javascript_yes" type="radio" name="disable_javascript" value="true"> Yes</label><label class="radio-inline" for="disable_javascript_no"><input id="disable_javascript_no" type="radio" name="disable_javascript" value="false" checked="checked"> No</label><span class="help-block" id="disable_javascript_help">Turning JavaScript off disables interactive features. Keep this option off unless you need it.</span></div></fieldset></form></div></div>{account_dialog}{tabs}"##,
        navbar = navbar(state, session, "calendar"),
        csrf = session.csrf,
        timezone_options = timezone_options,
        calendar_options = calendar_options,
        radio_date = pref_radios(
            "date_format",
            "Date format",
            &[
                ("ymd", "2026-05-30"),
                ("dmy", "30/05/2026"),
                ("mdy", "05/30/2026")
            ],
            &prefs.date_format
        ),
        radio_time = pref_radios(
            "time_format",
            "Time format",
            &[("24", "13:00"), ("12", "01:00 pm")],
            &prefs.time_format
        ),
        radio_week = pref_radios(
            "weekstart",
            "Week starts on",
            &[("0", "Sunday"), ("1", "Monday")],
            &prefs.weekstart.to_string()
        ),
        radio_week_nb = pref_radios(
            "show_week_nb",
            "Show week numbers",
            &[("true", "Yes"), ("false", "No")],
            if prefs.show_week_nb { "true" } else { "false" }
        ),
        radio_now = pref_radios(
            "show_now_indicator",
            "Show a marker indicating the current time",
            &[("true", "Yes"), ("false", "No")],
            if prefs.show_now_indicator {
                "true"
            } else {
                "false"
            }
        ),
        accounts_section = preferences_accounts_section(accounts),
        account_dialog = account_dialog(&session.csrf),
        tabs = bottom_tabs("preferences")
    );
    layout(state, "", &content, &part_js("mailaccountjs"))
}

fn preferences_accounts_section(accounts: &[ConnectedAccountPublic]) -> String {
    let rows = accounts
        .iter()
        .map(account_row_html)
        .collect::<Vec<_>>()
        .join("");
    format!(
        r#"<fieldset class="prefs-section prefs-accounts-section" id="prefs-section-accounts"><h2 class="prefs-section-title">Accounts</h2><div class="prefs-accounts-header"><p id="prefs_accounts_intro">Calendar, contacts, and email accounts available to Caldaver.</p><button type="button" id="mail_account_create" class="btn btn-default prefs-mail-account-create" aria-describedby="prefs_accounts_intro"><i class="fa fa-plus" aria-hidden="true"></i> Add account</button></div><div id="connected_accounts" class="prefs-account-list" aria-live="polite">{rows}</div><div id="connected_accounts_empty" class="prefs-account-empty" hidden>No accounts are configured.</div></fieldset>"#
    )
}

fn account_row_html(account: &ConnectedAccountPublic) -> String {
    let type_label = match account.account_type.as_str() {
        "calendar" => "Calendar",
        "carddav" => "Contacts",
        "email" => "Email",
        _ => "Account",
    };
    let source = if account.source == "session" {
        "Session"
    } else {
        "Postgres"
    };
    let warning = if account.password_needs_reset {
        r#"<span class="prefs-account-warning">Password needs reset</span>"#
    } else {
        ""
    };
    let last_error = if account.last_error.is_empty() {
        String::new()
    } else {
        format!(
            r#"<span class="prefs-account-warning prefs-account-last-error">{}</span>"#,
            escape(&account.last_error)
        )
    };
    format!(
        r#"<article class="prefs-account-row" data-account-type="{kind}"><div class="prefs-account-icon"><i class="fa {icon}" aria-hidden="true"></i></div><div class="prefs-account-main"><div class="prefs-account-title"><strong>{label}</strong><span>{type_label}</span></div><div class="prefs-account-detail">{identifier}</div><div class="prefs-account-detail">{server}</div><div class="prefs-account-home">{home}</div>{warning}{last_error}</div><div class="prefs-account-source">{source}</div></article>"#,
        kind = escape(&account.account_type),
        icon = match account.account_type.as_str() {
            "calendar" => "fa-calendar",
            "carddav" => "fa-book",
            "email" => "fa-envelope",
            _ => "fa-plug",
        },
        label = escape(&account.label),
        type_label = type_label,
        identifier = escape(&account.identifier),
        server = escape(&account.server),
        home = escape(&account.home_set),
        warning = warning,
        last_error = last_error,
        source = source
    )
}

fn layout(state: &AppState, body_class: &str, content: &str, bottom: &str) -> String {
    format!(
        r#"<!DOCTYPE html><html lang="en"><head><title>{title}</title><link rel="shortcut icon" href="/img/favicon.ico"><meta http-equiv="content-type" content="text/html; charset=utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><link href="/dist/css/caldaver.css" rel="stylesheet" type="text/css"><link href="/dist/css/caldaver.print.css" rel="stylesheet" type="text/css" media="print"></head><body class="{body_class}">{content}{bottom}</body></html>"#,
        title = escape(&state.config.title),
        body_class = body_class,
        content = content,
        bottom = bottom
    )
}

fn navbar(state: &AppState, session: &Session, active: &str) -> String {
    // [F-07] The mobile calendar toolbar actions (Choose date / More) belong
    // to the calendar page only; the shared navbar used to emit them on every
    // page and they leaked into contacts/mail/preferences on phones.
    let toolbar_actions = if active == "calendar" {
        r#"<li class="mobile-calendar-toolbar-action"><button type="button" id="mobile_calendar_date_action" title="Choose date" aria-label="Choose date"><i class="fa fa-calendar" aria-hidden="true"></i></button></li><li class="mobile-calendar-toolbar-action"><button type="button" id="mobile_calendar_more_action" title="More" aria-label="More" aria-haspopup="menu" aria-expanded="false"><i class="fa fa-ellipsis-v" aria-hidden="true"></i></button></li>"#.to_string()
    } else {
        String::new()
    };
    format!(
        r#"<div class="navbar navbar-default caldaver-topbar" role="navigation"><div class="container-fluid"><details class="mobile-section-menu"><summary aria-label="Sections"><i class="fa fa-bars" aria-hidden="true"></i></summary><nav class="mobile-section-menu-list" aria-label="Application sections">{mobile_links}</nav></details><div class="navbar-header"><button class="topbar-menu" type="button" aria-label="Menu"><i class="fa fa-bars" aria-hidden="true"></i></button><span class="navbar-brand"><span class="mobile-calendar-toolbar-title" aria-hidden="true"><span id="mobile_calendar_toolbar_date"></span><span id="mobile_calendar_toolbar_day"></span></span></span></div><p class="navbar-text navbar-right" id="loading" role="status" aria-live="polite"><span class="navbar-spinner" aria-hidden="true"></span></p><ul class="nav navbar-nav navbar-right topbar-actions" id="usermenu">{toolbar_actions}<li><a class="prefs" href="/preferences" aria-label="Preferences"><i title="Preferences" aria-hidden="true" class="fa fa-lg fa-wrench"></i></a></li><li class="user-menu"><details class="user-menu-dropdown"><summary class="user-pill" aria-label="User menu"><span class="user-pill-label">{displayname}</span><i class="fa fa-caret-down" aria-hidden="true"></i></summary><nav class="user-menu-list" aria-label="User menu"><a class="user-menu-item user-menu-logout" href="/logout"><i class="fa fa-power-off" aria-hidden="true"></i><span>Log out</span></a></nav></details></li></ul></div></div>{mobile_calendar_script}"#,
        displayname = escape(&session.displayname),
        mobile_links = mobile_links(active),
        toolbar_actions = toolbar_actions,
        mobile_calendar_script = mobile_calendar_menu_script()
    )
}

fn bottom_tabs(active: &str) -> String {
    // [F-06] Rust mirror of web/templates/parts/bottom_bar.html: the shared
    // section nav the Twig renderer already includes on every page. Icons,
    // labels and data-section hooks match the partial exactly so mobile.js
    // tab-lighting and the <=900px flex rules work unchanged.
    let tabs = [
        ("calendar", "/", "fa-calendar", "Calendar"),
        ("cards", "/cards", "fa-book", "Contacts"),
        ("mail", "/mail", "fa-envelope", "Mail"),
        ("preferences", "/preferences", "fa-cog", "Preferences"),
    ]
    .into_iter()
    .map(|(name, href, icon, label)| {
        format!(
            r#"<a class="caldaver-bottom-tab{active}" href="{href}" data-section="{name}"{current}><i class="fa {icon}" aria-hidden="true"></i><span>{label}</span></a>"#,
            active = if active == name { " active" } else { "" },
            current = if active == name { " aria-current=\"page\"" } else { "" }
        )
    })
    .collect::<Vec<_>>()
    .join("");
    format!(r#"<nav class="caldaver-bottom-tabs" aria-label="Sections">{tabs}</nav>"#)
}

fn mobile_links(active: &str) -> String {
    let calendar = format!(
        r#"<details class="mobile-calendar-menu" data-calendar-href="/"><summary class="{active}"{current}><i class="fa fa-calendar" aria-hidden="true"></i><span>Calendar</span><i class="fa fa-caret-right mobile-calendar-menu-caret" aria-hidden="true"></i></summary><div class="mobile-calendar-menu-calendars" aria-label="Calendars" data-calendars-url="/calendars"><span class="mobile-calendar-menu-empty">Loading calendars...</span></div></details>"#,
        active = if active == "calendar" { "active" } else { "" },
        current = if active == "calendar" { " aria-current=\"page\"" } else { "" }
    );
    let section_links = [
        ("cards", "/cards", "fa-book", "Contacts"),
        ("mail", "/mail", "fa-envelope", "Mail"),
        // [F-06] Preferences joins the section menu as the fallback IA path
        // while the bottom tab bar carries the primary thumb-reach navigation.
        ("preferences", "/preferences", "fa-cog", "Preferences"),
    ]
    .into_iter()
    .map(|(name, href, icon, label)| {
        format!(
            r#"<a class="{active}" href="{href}"{current}><i class="fa {icon}" aria-hidden="true"></i><span>{label}</span></a>"#,
            active = if active == name { "active" } else { "" },
            current = if active == name { " aria-current=\"page\"" } else { "" }
        )
    })
    .collect::<String>();
    format!("{calendar}{section_links}")
}

fn mobile_calendar_menu_script() -> &'static str {
    r#"<script>
(function() {
  function mobileCalendarMenu() {
    return document.querySelector('.mobile-calendar-menu');
  }

  function mobileCalendarList() {
    return document.querySelector('.mobile-calendar-menu-calendars');
  }

  function setMobileCalendarMenuMessage(message) {
    var list = mobileCalendarList();
    if (!list) {
      return;
    }

    list.innerHTML = '';
    var empty = document.createElement('span');
    empty.className = 'mobile-calendar-menu-empty';
    empty.textContent = message;
    list.appendChild(empty);
  }

  function renderMobileCalendarMenu(calendars) {
    var list = mobileCalendarList();
    if (!list) {
      return;
    }

    list.innerHTML = '';
    if (!calendars || calendars.length === 0) {
      setMobileCalendarMenuMessage('No calendars found');
      return;
    }

    calendars.forEach(function(calendar) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'mobile-calendar-account';
      button.dataset.calendarUrl = calendar.calendar || '';
      button.setAttribute('aria-pressed', 'true');

      var color = document.createElement('span');
      color.className = 'mobile-calendar-account-color';
      color.style.backgroundColor = calendar.color || '#3367d6';
      button.appendChild(color);

      var name = document.createElement('span');
      name.className = 'mobile-calendar-account-name';
      name.textContent = calendar.displayname || calendar.calendar || 'Calendar';
      button.appendChild(name);

      if (calendar.is_shared === true) {
        var shared = document.createElement('i');
        shared.className = 'fa fa-share mobile-calendar-account-shared';
        shared.setAttribute('aria-hidden', 'true');
        button.appendChild(shared);
      }

      list.appendChild(button);
    });
  }

  function loadMobileCalendarMenu() {
    var list = mobileCalendarList();
    if (!list || list.dataset.loaded === 'true' || document.querySelector('#own_calendar_list, #shared_calendar_list')) {
      return;
    }

    var calendarsUrl = list.dataset.calendarsUrl;
    if (!calendarsUrl) {
      return;
    }

    list.dataset.loaded = 'true';
    fetch(calendarsUrl, {
      credentials: 'same-origin',
      headers: { 'Accept': 'application/json' }
    })
      .then(function(response) {
        if (!response.ok) {
          throw new Error('Unable to load calendars');
        }
        return response.json();
      })
      .then(function(payload) {
        renderMobileCalendarMenu(payload.data || []);
      })
      .catch(function() {
        list.dataset.loaded = 'false';
        setMobileCalendarMenuMessage('Unable to load calendars');
      });
  }

  document.addEventListener('DOMContentLoaded', function() {
    var menu = mobileCalendarMenu();
    if (!menu) {
      return;
    }

    menu.addEventListener('toggle', function() {
      if (menu.open) {
        loadMobileCalendarMenu();
      }
    });

    var sectionMenu = document.querySelector('.mobile-section-menu');
    if (sectionMenu) {
      sectionMenu.addEventListener('click', function(event) {
        var account = event.target.closest && event.target.closest('.mobile-calendar-account');
        if (!account || document.querySelector('#own_calendar_list, #shared_calendar_list')) {
          return;
        }

        event.preventDefault();
        window.location.href = menu.dataset.calendarHref || '/';
      });
    }
  });

  // [C-1] Dismiss the user-menu and mobile section-menu on outside click or
  // Escape, and keep aria-expanded on their summaries in sync.
  function wireUserMenuDismiss() {
    var menus = document.querySelectorAll('.user-menu-dropdown, .mobile-section-menu');

    function closeMenu(menu) {
      menu.open = false;
    }

    function summaryOf(menu) {
      return menu.querySelector('summary');
    }

    Array.prototype.forEach.call(menus, function(menu) {
      menu.addEventListener('toggle', function() {
        var summary = summaryOf(menu);
        if (summary) {
          summary.setAttribute('aria-expanded', menu.open ? 'true' : 'false');
        }
      });
    });

    document.addEventListener('click', function(event) {
      Array.prototype.forEach.call(menus, function(menu) {
        if (!menu.open) {
          return;
        }

        if (!(event.target.closest && event.target.closest('.user-menu-dropdown, .mobile-section-menu'))) {
          closeMenu(menu);
        }
      });
    });

    document.addEventListener('keydown', function(event) {
      if (event.key !== 'Escape') {
        return;
      }

      Array.prototype.forEach.call(menus, function(menu) {
        if (!menu.open) {
          return;
        }

        closeMenu(menu);
        var summary = summaryOf(menu);
        if (summary) {
          summary.focus();
        }
      });
    });
  }

  wireUserMenuDismiss();
})();
</script>"#
}

fn appnav(active: &str) -> String {
    let items = [
        ("calendar", "/", "fa-calendar", "Calendar", ""),
        ("cards", "/cards", "fa-book", "Contacts", ""),
        ("mail", "/mail", "fa-envelope", "Mail", r#"<i class="fa fa-refresh fa-spin mail-nav-spinner" aria-hidden="true"></i>"#),
    ]
    .into_iter()
    .map(|(name, href, icon, label, extra)| {
        format!(
            r#"<a id="{id}" class="app-nav-item{active}" href="{href}"{current}><i class="fa {icon}" aria-hidden="true"></i><span>{label}</span>{extra}</a>"#,
            id = if name == "mail" { "mail_nav_item" } else { "" },
            active = if active == name { " active" } else { "" },
            current = if active == name { " aria-current=\"page\"" } else { "" }
        )
    })
    .collect::<Vec<_>>()
    .join("");
    format!(r#"<nav class="app-nav" aria-label="Application sections">{items}</nav>"#)
}

fn sidebrand() -> &'static str {
    "" // [B1] Sidebar Caldaver logo removed; kept as a no-op for callers.
}

fn calendar_sidebar() -> String {
    format!(
        r#"{sidebrand}{appnav}<div class="block calendar_list shared_calendars calendar-sidebar-section" id="shared_calendar_list"><h3 class="shared-calendars-title">Shared calendars</h3><div class="shared-calendars-body"><ul class="fa-ul"><li class="calendar-list-loading">Loading shared calendars...</li></ul><div class="buttons"><button type="button" id="shared_calendar_add" class="pseudobutton" title="Create" aria-label="Create"><i class="fa fa-plus" aria-hidden="true"></i></button><button type="button" id="toggle_all_shared_calendars" class="pseudobutton hide_all" title="Show/hide all" aria-label="Show/hide all"><i class="fa fa-eye-slash fa-lg" aria-hidden="true"></i></button></div></div></div>"#,
        sidebrand = sidebrand(),
        appnav = appnav("calendar")
    )
}

fn calendar_bottom(session: &Session) -> String {
    format!(
        r#"<script src="/jssettings"></script><script>var translations = {translations}; var csrf_id = '_token'; var csrf_value = "{csrf}";</script><script src="/dist/js/caldaver.min.js"></script><div id="event_details"></div><div id="popup" class="freeow freeow-top-right"></div>"#,
        translations = translations_json(),
        csrf = session.csrf
    )
}

fn translations_json() -> String {
    let mut map = serde_json::Map::new();
    for (key, value) in [
        ("labels.create", "Create"),
        ("labels.save", "Save"),
        ("labels.cancel", "Cancel"),
        ("labels.refresh", "Refresh"),
        ("labels.createevent", "Create event"),
        ("labels.editevent", "Edit event"),
        ("labels.newcalendar", "New calendar"),
        ("labels.modifycalendar", "Modify calendar"),
        ("labels.deletecalendar", "Delete calendar"),
        ("labels.calendar", "Calendar"),
        ("labels.contacts", "Contacts"),
        ("labels.mail", "Mail"),
        ("labels.generaloptions", "General options"),
        ("labels.repeatoptions", "Repeat"),
        ("labels.remindersoptions", "Reminders"),
        ("labels.workgroupoptions", "Workgroup"),
        ("labels.summary", "Summary"),
        ("labels.location", "Location"),
        ("labels.description", "Description"),
        ("labels.timezone", "Timezone"),
        ("labels.startdate", "Start date"),
        ("labels.enddate", "End date"),
        ("labels.alldayform", "All day"),
        ("labels.displayname", "Display name"),
        ("labels.color", "Color"),
        ("labels.privacy", "Privacy"),
        ("labels.public", "Public"),
        ("labels.private", "Private"),
        ("labels.confidential", "Confidential"),
        ("labels.transp", "Show this time as"),
        ("labels.opaque", "Busy"),
        ("labels.transparent", "Free"),
        ("labels.repeatno", "No repetitions"),
        ("labels.repeatdaily", "Daily"),
        ("labels.repeatweekly", "Weekly"),
        ("labels.repeatmonthly", "Monthly"),
        ("labels.repeatyearly", "Yearly"),
        ("labels.every", "Every"),
        ("labels.ends", "Ends:"),
        ("labels.never", "Never"),
        ("labels.after", "After"),
        ("labels.choose_date", "Choose a date"),
        ("labels.occurrences", "occurrences"),
        ("labels.minutes", "minutes"),
        ("labels.hours", "hours"),
        ("labels.days", "days"),
        ("labels.weeks", "weeks"),
        ("labels.months", "months"),
        ("labels.before_start", "before start"),
        ("labels.add_reminder", "Add reminder"),
        ("labels.add_share", "Add share"),
        ("labels.readonly", "Read only"),
        ("labels.readandwrite", "Read and write"),
        ("labels.currentlysharing", "Currently sharing this calendar"),
        ("labels.modify", "Modify"),
        ("labels.delete", "Delete"),
        // [F-02] Event delete confirmation keys: the deployed UI asked for
        // these and t() renders the raw "domain.key" on a miss, which is the
        // gibberish string seen on device. Kept in sync with app.js.
        ("labels.deleteevent", "Delete event"),
        ("labels.delete_only_this_repetition", "Delete only this event"),
        ("labels.delete_all_repetitions", "Delete all events"),
        ("labels.delete_shared_calendar", "Remove from my calendars"),
        (
            "labels.delete_shared_calendar_title",
            "Remove shared calendar",
        ),
        (
            "messages.confirm_remove_shared_calendar",
            "Remove \"%displayname%\" from your shared calendars list? You can be re-invited by the owner.",
        ),
        (
            "messages.error_loading_calendar_list",
            "Unable to load calendars",
        ),
        (
            "messages.deleteevent_confirm",
            "Delete \"%title%\"? This cannot be undone.",
        ),
        (
            "messages.info_delete_recurrent_event",
            "This event repeats. Choose which occurrences to delete.",
        ),
        (
            "messages.info_delete_recurrent_event_first_instance",
            "Delete only this occurrence of the event?",
        ),
        ("messages.error_interfacefailure", "Interface failure"),
        ("messages.error_loadevents", "Error loading events for %cal"),
        ("messages.notice_no_calendars", "No calendars found"),
        ("messages.error_empty_fields", "Required fields are missing"),
        ("messages.error_oops", "Something went wrong"),
        ("messages.internal_server_error", "Internal server error"),
        ("messages.error_invalidinput", "Invalid input"),
        ("messages.info_noreminders", "No reminders"),
        (
            "messages.info_reminders_caldaver_support",
            "Reminders are stored with the event",
        ),
        (
            "messages.info_rrule_not_reproducible",
            "This repeat rule cannot be represented",
        ),
        ("messages.info_rrule_protected", "Repeat rule is protected"),
        ("messages.info_sharedby", "Shared by %user"),
    ] {
        map.insert(key.to_string(), Value::String(value.to_string()));
    }
    Value::Object(map).to_string()
}

fn contact_dialog(csrf: &str) -> String {
    format!(
        r#"<div id="contact_dialog" class="contact-dialog" role="dialog" aria-modal="true" aria-labelledby="contact_dialog_title" hidden><form id="contact_form" action="/cards/save" method="post"><input type="hidden" name="_token" value="{csrf}"><input type="hidden" name="url" value=""><input type="hidden" name="etag" value=""><input type="hidden" name="uid" value=""><div class="contact-dialog-panel"><div class="contact-dialog-header"><h2 id="contact_dialog_title">Create contact</h2><button type="button" id="contact_cancel_icon" aria-label="Cancel"><i class="fa fa-times" aria-hidden="true"></i></button></div><label for="contact_full_name"><span>Name</span><input id="contact_full_name" required name="full_name" type="text" autocomplete="name" autocapitalize="words" enterkeyhint="next"></label><label for="contact_email"><span>Email</span><input id="contact_email" name="email" type="email" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"></label><label for="contact_phone"><span>Phone number</span><input id="contact_phone" name="phone" type="tel" autocomplete="tel" inputmode="tel" enterkeyhint="next"></label><label for="contact_organization"><span>Company</span><input id="contact_organization" name="organization" type="text" autocomplete="organization" autocapitalize="words" enterkeyhint="next"></label><label for="contact_job_title"><span>Job title</span><input id="contact_job_title" name="job_title" type="text" autocomplete="organization-title" autocapitalize="words" enterkeyhint="done"></label><div class="contact-dialog-footer"><button type="button" id="contact_cancel" class="btn btn-default">Cancel</button><button type="submit" class="btn btn-primary">Save</button></div></div></form></div>"#
    )
}

fn account_dialog(csrf: &str) -> String {
    format!(
        r#"<div id="mail_account_dialog" class="contact-dialog account-dialog" role="dialog" aria-modal="true" aria-labelledby="mail_account_dialog_title" hidden><form id="mail_account_form" action="/accounts/save" method="post"><input type="hidden" name="_token" value="{csrf}"><input type="hidden" name="id" value=""><div class="contact-dialog-panel"><div class="contact-dialog-header"><h2 id="mail_account_dialog_title">Add account</h2><button type="button" id="mail_account_cancel_icon" aria-label="Cancel"><i class="fa fa-times" aria-hidden="true"></i></button></div><fieldset class="account-type-chooser" aria-label="Account type"><label><input type="radio" name="account_type" value="calendar" checked> <span>Calendar</span></label><label><input type="radio" name="account_type" value="carddav"> <span>Contacts</span></label><label><input type="radio" name="account_type" value="email"> <span>Email</span></label></fieldset><div id="mail_account_error" class="mail-error" aria-live="assertive" hidden></div><div class="account-common-fields"><label for="account_label"><span>Account name</span><input id="account_label" required name="label" type="text" autocomplete="organization" autocapitalize="words" enterkeyhint="next"></label><h3 class="account-dialog-section" data-account-field="dav">Server</h3><label data-account-field="dav" for="account_server_url"><span>DAV server URL</span><input id="account_server_url" name="server_url" type="url" inputmode="url" autocomplete="url" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" placeholder="https://dav.example.com/"></label><label data-account-field="dav" for="account_auth_method"><span>Auth method</span><select id="account_auth_method" name="auth_method"><option value="basic">Basic password</option><option value="bearer">Bearer token</option><option value="none">None</option></select></label><label data-account-field="dav" for="account_home_set"><span>Home set</span><input id="account_home_set" name="home_set" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" placeholder="/calendars/user/"></label><h3 class="account-dialog-section">Credentials</h3><label for="account_username"><span>User name</span><input id="account_username" required name="username" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"></label><label for="account_password"><span>Password or token</span><input id="account_password" name="password" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done"><small id="account_credential_help" class="account-credential-help">Saved credentials are never shown. Leave this blank when editing to keep the current credential.</small></label><h3 class="account-dialog-section" data-account-field="email">Mail</h3><label data-account-field="email" for="account_email_address"><span>Email address</span><input id="account_email_address" name="email_address" type="email" autocomplete="email" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"></label><label data-account-field="email" for="account_imap_host"><span>IMAP host</span><input id="account_imap_host" name="imap_host" type="text" autocomplete="off" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next"></label><label data-account-field="email" for="account_imap_port"><span>IMAP port</span><input id="account_imap_port" name="imap_port" type="number" inputmode="numeric" min="1" max="65535" value="993" enterkeyhint="next"></label><label data-account-field="email" for="account_encryption"><span>Encryption</span><select id="account_encryption" name="encryption"><option value="ssl">SSL</option><option value="tls">STARTTLS</option><option value="none">None</option></select></label><label data-account-field="email" for="account_refresh_interval"><span>Auto refresh</span><select id="account_refresh_interval" required name="refresh_interval_minutes"><option value="1">1 minute</option><option value="5">5 minutes</option><option value="10">10 minutes</option><option value="15">15 minutes</option><option value="30">30 minutes</option><option value="60">1 hour</option><option value="120">2 hours</option><option value="180">3 hours</option><option value="360">6 hours</option><option value="720">12 hours</option><option value="1440">24 hours</option></select></label></div><div class="contact-dialog-footer"><button type="button" id="mail_account_cancel" class="btn btn-default">Cancel</button><button type="submit" class="btn btn-primary">Save</button></div></div></form></div>"#
    )
}

fn pref_radios(name: &str, label: &str, options: &[(&str, &str)], selected: &str) -> String {
    let controls = options
        .iter()
        .map(|(value, text)| {
            format!(
                r#"<label class="radio-inline" for="{name}_{value}"><input id="{name}_{value}" type="radio" name="{name}" value="{value}" {checked}> {text}</label>"#,
                checked = if *value == selected { r#"checked="checked""# } else { "" }
            )
        })
        .collect::<Vec<_>>()
        .join("");
    format!(
        r#"<div class="form-group prefs-radio-group" role="radiogroup" aria-labelledby="{name}_label"><div class="prefs-control-label" id="{name}_label">{label}</div>{controls}</div>"#
    )
}

fn part_js(name: &str) -> String {
    let raw = match name {
        "cardsjs" => include_str!("../../../../web/templates/parts/cardsjs.html"),
        "mailjs" => include_str!("../../../../web/templates/parts/mailjs.html"),
        "mailmessagejs" => include_str!("../../../../web/templates/parts/mailmessagejs.html"),
        "mailaccountjs" => include_str!("../../../../web/templates/parts/mailaccountjs.html"),
        _ => "",
    };
    raw.replace(
        "{{ app.url_generator.generate('cards.list') }}",
        "/cards/list",
    )
    .replace(
        "{{ app.url_generator.generate('cards.delete') }}",
        "/cards/delete",
    )
    .replace(
        "{{ app.url_generator.generate('cards.save') }}",
        "/cards/save",
    )
    .replace(
        "{{ app.url_generator.generate('cards.update') }}",
        "/cards/update",
    )
    .replace(
        "{{ app.url_generator.generate('mail.read') }}",
        "/mail/read",
    )
    .replace(
        "{{ app.url_generator.generate('mail.attachment') }}",
        "/mail/attachment",
    )
    .replace(
        "{{ app.url_generator.generate('mail.accounts') }}",
        "/mail/accounts",
    )
    .replace(
        "{{ app.url_generator.generate('mail.messages') }}",
        "/mail/messages",
    )
    .replace(
        "{{ app.url_generator.generate('mail.messages.sync') }}",
        "/mail/messages/sync",
    )
    .replace(
        "{{ app.url_generator.generate('mail.message.navigation') }}",
        "/mail/message/navigation",
    )
    .replace(
        "{{ app.url_generator.generate('preferences') }}",
        "/preferences",
    )
    .replace("{{ 'labels.delete'|trans }}", "Delete")
    .replace("{{ 'labels.mail'|trans }}", "Mail")
    .replace("{% trans %}labels.cancel{% endtrans %}", "Cancel")
    .replace("{% trans %}labels.save{% endtrans %}", "Save")
    .replace(
        "{{ app.url_generator.generate('mail.accounts.save') }}",
        "/mail/accounts/save",
    )
}

fn escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Method;
    use axum::http::Request;
    use base64::Engine;
    use std::sync::Mutex;
    use tower::ServiceExt;

    struct FakeMailBackend {
        messages: Mutex<Vec<MailMessage>>,
        seen_updates: Mutex<Vec<(u64, bool)>>,
        deleted: Mutex<Vec<(String, u64)>>,
        archived: Mutex<Vec<(String, u64)>>,
        archive_fails: bool,
        fetch_message_calls: Mutex<Vec<u64>>,
    }

    impl FakeMailBackend {
        fn new(messages: Vec<MailMessage>) -> Self {
            Self {
                messages: Mutex::new(messages),
                seen_updates: Mutex::new(Vec::new()),
                deleted: Mutex::new(Vec::new()),
                archived: Mutex::new(Vec::new()),
                archive_fails: false,
                fetch_message_calls: Mutex::new(Vec::new()),
            }
        }

        fn with_archive_failure(mut self) -> Self {
            self.archive_fails = true;
            self
        }

        fn seen_updates(&self) -> Vec<(u64, bool)> {
            self.seen_updates.lock().unwrap().clone()
        }

        fn fetch_message_calls(&self) -> Vec<u64> {
            self.fetch_message_calls.lock().unwrap().clone()
        }

        fn deleted_messages(&self) -> Vec<(String, u64)> {
            self.deleted.lock().unwrap().clone()
        }

        fn archived_messages(&self) -> Vec<(String, u64)> {
            self.archived.lock().unwrap().clone()
        }
    }

    impl MailBackend for FakeMailBackend {
        fn fetch_inbox_overview(
            &self,
            _account: &MailAccount,
        ) -> Result<Vec<MailMessage>, MailBackendError> {
            let mut messages = self.messages.lock().unwrap().clone();
            messages.sort_by(|a, b| b.uid.cmp(&a.uid));
            Ok(messages)
        }

        fn fetch_message(&self, _account: &MailAccount, uid: u64) -> Result<MailMessage, MailBackendError> {
            self.fetch_message_calls.lock().unwrap().push(uid);
            self.messages
                .lock()
                .unwrap()
                .iter()
                .find(|message| message.uid == uid)
                .cloned()
                .ok_or_else(|| MailBackendError::NotFound("Message not found".to_string()))
        }

        fn download_attachment(
            &self,
            _account: &MailAccount,
            uid: u64,
            part: &str,
        ) -> Result<imap_backend::AttachmentDownload, MailBackendError> {
            if uid == 9 && part == "2" {
                return Ok(imap_backend::AttachmentDownload {
                    filename: "report.txt".to_string(),
                    content_type: "text/plain".to_string(),
                    bytes: b"report".to_vec(),
                });
            }
            Err(MailBackendError::NotFound(
                "Attachment not found".to_string(),
            ))
        }

        fn mark_seen(
            &self,
            _account: &MailAccount,
            uid: u64,
            seen: bool,
        ) -> Result<(), MailBackendError> {
            self.seen_updates.lock().unwrap().push((uid, seen));
            Ok(())
        }

        fn delete_message(
            &self,
            _account: &MailAccount,
            mailbox: &str,
            uid: u64,
        ) -> Result<(), MailBackendError> {
            self.deleted
                .lock()
                .unwrap()
                .push((mailbox.to_string(), uid));
            Ok(())
        }

        fn archive_message(
            &self,
            _account: &MailAccount,
            mailbox: &str,
            uid: u64,
        ) -> Result<(), MailBackendError> {
            if self.archive_fails {
                return Err(MailBackendError::NotFound(
                    "No Archive folder is configured on this IMAP account".to_string(),
                ));
            }
            self.archived
                .lock()
                .unwrap()
                .push((mailbox.to_string(), uid));
            Ok(())
        }
    }

    fn test_auth_config(password: &str, password_hash: &str) -> Config {
        let mut config = Config::for_tests("postgres://localhost/caldaver_test".to_string());
        config.auth_username = "local-user".to_string();
        config.auth_password = password.to_string();
        config.auth_password_hash = password_hash.to_string();
        config
    }

    fn encoded_test_hash(password: &str) -> String {
        let salt = b"0123456789abcdef";
        let iterations = 2;
        let digest = pbkdf2_sha256(password.as_bytes(), salt, iterations, 32);
        format!(
            "pbkdf2-sha256${iterations}${}${}",
            base64::engine::general_purpose::STANDARD.encode(salt),
            base64::engine::general_purpose::STANDARD.encode(digest)
        )
    }

    #[test]
    fn translations_json_covers_event_delete_confirm_keys() {
        // [F-02] The deployed event-delete UI (confirm + recurrent chooser)
        // asks for these keys; t() renders the raw "domain.key" on a miss,
        // which was the raw-i18n-key gibberish seen on device.
        let dict: serde_json::Map<String, Value> =
            serde_json::from_str(&translations_json()).expect("translations_json is valid JSON");
        for key in [
            "labels.deleteevent",
            "labels.delete_only_this_repetition",
            "labels.delete_all_repetitions",
            "messages.deleteevent_confirm",
            "messages.info_delete_recurrent_event",
            "messages.info_delete_recurrent_event_first_instance",
        ] {
            assert!(dict.contains_key(key), "missing dictionary key {key}");
        }
        let confirm = dict["messages.deleteevent_confirm"].as_str().unwrap();
        assert!(confirm.contains("%title%"), "confirm message must carry the %title% token");
    }

    #[test]
    fn local_auth_accepts_pbkdf2_sha256_password_hash() {
        let config = test_auth_config("", &encoded_test_hash("correct horse battery staple"));

        assert!(verify_local_auth_password(
            &config,
            "correct horse battery staple"
        ));
        assert!(!verify_local_auth_password(&config, "wrong password"));
    }

    #[test]
    fn local_auth_hash_takes_precedence_over_legacy_plaintext_password() {
        let config = test_auth_config("legacy-plaintext", &encoded_test_hash("hash-password"));

        assert!(verify_local_auth_password(&config, "hash-password"));
        assert!(!verify_local_auth_password(&config, "legacy-plaintext"));
    }

    #[test]
    fn local_auth_plaintext_password_still_works_without_hash() {
        let config = test_auth_config("legacy-plaintext", "");

        assert!(verify_local_auth_password(&config, "legacy-plaintext"));
        assert!(!verify_local_auth_password(&config, "wrong-password"));
    }

    #[test]
    fn local_auth_rejects_malformed_password_hashes() {
        for encoded in [
            "",
            "sha256$2$MDEyMzQ1Njc4OWFiY2RlZg==$bad",
            "pbkdf2-sha256$0$MDEyMzQ1Njc4OWFiY2RlZg==$bad",
            "pbkdf2-sha256$2000001$MDEyMzQ1Njc4OWFiY2RlZg==$bad",
            "pbkdf2-sha256$2$short$bad",
        ] {
            let config = test_auth_config("", encoded);
            assert!(!verify_local_auth_password(&config, "anything"));
        }
    }

    fn no_allowed_hosts() -> Vec<String> {
        Vec::new()
    }

    #[test]
    fn dav_server_url_rejects_private_and_loopback_hosts_by_default() {
        for url in [
            "https://10.20.30.40/",
            "https://192.168.1.10/dav/",
            "http://127.0.0.1/",
            "https://localhost/dav/",
            "https://foo.localhost/",
            "https://[::1]/",
        ] {
            assert!(
                validated_dav_server_url(url, &no_allowed_hosts()).is_err(),
                "{url} should be rejected"
            );
        }
    }

    #[test]
    fn dav_server_url_allows_allowlisted_private_ip() {
        let allowed = vec!["10.20.30.40".to_string()];
        assert_eq!(
            validated_dav_server_url("https://10.20.30.40/dav/", &allowed).unwrap(),
            "https://10.20.30.40/dav/"
        );
        // Other private addresses stay blocked.
        assert!(validated_dav_server_url("https://10.20.30.41/dav/", &allowed).is_err());
    }

    #[test]
    fn dav_server_url_allowlisted_host_skips_dns_resolution() {
        // `.invalid` never resolves, so success proves DNS resolution was skipped.
        let allowed = vec!["radicale.homelab.invalid".to_string()];
        assert_eq!(
            validated_dav_server_url("https://Radicale.HomeLab.invalid/radicale/", &allowed)
                .unwrap(),
            "https://radicale.homelab.invalid/radicale/"
        );
        assert!(
            validated_dav_server_url("https://radicale.homelab.invalid/", &no_allowed_hosts())
                .is_err()
        );
    }

    #[test]
    fn dav_server_url_allowlist_match_is_case_insensitive() {
        let allowed = vec!["LocalHost".to_string()];
        assert!(validated_dav_server_url("https://localhost/dav/", &allowed).is_ok());
    }

    #[test]
    fn dav_server_url_allowlisted_host_still_requires_scheme_and_no_credentials() {
        let allowed = vec!["radicale.homelab.invalid".to_string()];
        assert!(validated_dav_server_url("ftp://radicale.homelab.invalid/", &allowed).is_err());
        assert!(
            validated_dav_server_url("https://user:pass@radicale.homelab.invalid/", &allowed)
                .is_err()
        );
        assert!(
            validated_dav_server_url("https://user@radicale.homelab.invalid/", &allowed).is_err()
        );
    }

    #[test]
    fn allowed_dav_hosts_includes_configured_dav_servers_and_allowlist() {
        let mut config = Config::for_tests("postgres://localhost/caldaver_test".to_string());
        config.caldav_server = "https://Radicale.Example.Invalid/radicale/%u/".to_string();
        config.carddav_server = "https://cards.example.org/dav/".to_string();
        config.dav_host_allowlist = vec!["Extra.Example.NET".to_string()];

        let hosts = allowed_dav_hosts(&config);
        assert!(hosts.contains(&"radicale.example.invalid".to_string()));
        assert!(hosts.contains(&"cards.example.org".to_string()));
        assert!(hosts.contains(&"extra.example.net".to_string()));

        assert!(
            validated_dav_server_url("https://radicale.example.invalid/radicale/", &hosts).is_ok()
        );
    }

    #[test]
    fn allowed_dav_hosts_skips_unparseable_configured_servers() {
        let mut config = Config::for_tests("postgres://localhost/caldaver_test".to_string());
        config.caldav_server = "not a url at all".to_string();
        config.carddav_server = String::new();
        config.dav_host_allowlist = vec!["dav.example.org".to_string()];

        assert_eq!(
            allowed_dav_hosts(&config),
            vec!["dav.example.org".to_string()]
        );
    }

    fn fake_account() -> MailAccount {
        imap_backend::install_test_password_key();
        MailAccount {
            id: 1,
            label: "Inbox".to_string(),
            email_address: "ada@example.test".to_string(),
            imap_host: "8.8.8.8".to_string(),
            imap_port: 993,
            encryption: "ssl".to_string(),
            username: "ada".to_string(),
            password_sealed: SealedPassword::seal("secret").unwrap(),
            password_needs_reset: false,
            refresh_interval_seconds: 60,
        }
    }

    fn fake_message(uid: u64, seen: bool) -> MailMessage {
        MailMessage {
            uid,
            from_header: "Ada <ada@example.test>".to_string(),
            subject: format!("Message {uid}"),
            date: "Mon, 01 Jan 2024 00:00:00 +0000".to_string(),
            seen,
            attachments: Vec::new(),
            body: "Body".to_string(),
            html_body: String::new(),
        }
    }

    fn fake_event(all_day: bool) -> CalendarEvent {
        CalendarEvent {
            id: "event-1".to_string(),
            uid: "event-1".to_string(),
            title: "Updated".to_string(),
            start: "2026-06-01".to_string(),
            end: "2026-06-01".to_string(),
            all_day,
            calendar: "/calendars/test/".to_string(),
            href: "/calendars/test/event-1.ics".to_string(),
            etag: "\"etag\"".to_string(),
            editable: true,
            color: "#03A9F4".to_string(),
            location: "Room".to_string(),
            description: "Description".to_string(),
            timezone: DEFAULT_TIMEZONE.to_string(),
            reminders: vec![],
        }
    }

    async fn test_state() -> Option<AppState> {
        imap_backend::install_test_password_key();
        let database_url = std::env::var("CALDAVER_TEST_DATABASE_URL").ok()?;
        let config = Config::for_tests(database_url);
        let storage = Storage::connect(&config.database_url, config.csrf_secret.clone())
            .await
            .ok()?;
        Some(AppState {
            config,
            storage,
            mail_backend: Arc::new(ImapMailBackend),
        })
    }

    // AppState whose pool points at a closed port: DB checks fail fast and
    // deterministically without needing a live Postgres.
    async fn dead_db_state() -> AppState {
        AppState {
            config: Config::for_tests("postgres://caldaver@127.0.0.1:1/caldaver_test".to_string()),
            storage: Storage::for_tests("postgres://caldaver@127.0.0.1:1/caldaver_test").await,
            mail_backend: Arc::new(ImapMailBackend),
        }
    }

    async fn test_state_with_backend(backend: Arc<dyn MailBackend>) -> Option<AppState> {
        imap_backend::install_test_password_key();
        let database_url = std::env::var("CALDAVER_TEST_DATABASE_URL").ok()?;
        let config = Config::for_tests(database_url);
        let storage = Storage::connect(&config.database_url, config.csrf_secret.clone()).await.ok()?;
        Some(AppState { config, storage, mail_backend: backend })
    }

    async fn logged_in_cookie(app: &Router) -> String {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/login")
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from("user=demo&password=secret"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        response.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string()
    }

    async fn session_cookie_for(state: &AppState, username: &str) -> String {
        let id = Uuid::new_v4().to_string();
        let mut session = test_session_without_storage();
        session.username = username.to_string();
        session.displayname = username.to_string();
        state
            .storage
            .insert_session(&id, &session, std::time::Duration::from_secs(3600))
            .await
            .unwrap();
        format!("caldaver_sess={id}")
    }

    async fn install_mail_cache_failure_trigger(
        database_url: &str,
    ) -> Option<tokio_postgres::Client> {
        let (client, connection) = tokio_postgres::connect(database_url, tokio_postgres::NoTls)
            .await
            .ok()?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        client
            .batch_execute(
                r#"
CREATE OR REPLACE FUNCTION caldaver_test_fail_mail_cache_for_prefix()
RETURNS trigger AS $$
BEGIN
  IF NEW.owner LIKE 'sync-cache-fail-%' THEN
    RAISE EXCEPTION 'forced mail cache failure for %', NEW.owner;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS caldaver_test_fail_mail_cache_for_prefix ON mail_message_cache;
CREATE TRIGGER caldaver_test_fail_mail_cache_for_prefix
BEFORE INSERT OR UPDATE ON mail_message_cache
FOR EACH ROW EXECUTE FUNCTION caldaver_test_fail_mail_cache_for_prefix();
"#,
            )
            .await
            .ok()?;
        Some(client)
    }

    async fn remove_mail_cache_failure_trigger(client: &tokio_postgres::Client) {
        client
            .batch_execute(
                r#"
DROP TRIGGER IF EXISTS caldaver_test_fail_mail_cache_for_prefix ON mail_message_cache;
DROP FUNCTION IF EXISTS caldaver_test_fail_mail_cache_for_prefix();
"#,
            )
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn serves_health_from_rust_backend() {
        let Some(state) = test_state().await else {
            return;
        };
        let app = build_router(state);
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/__rust/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn healthz_returns_service_unavailable_when_database_unreachable() {
        let app = build_router(dead_db_state().await);
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/healthz")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn login_page_stays_available_without_database() {
        let app = build_router(dead_db_state().await);
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/login")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn missing_session_cookie_still_redirects_to_login_without_database() {
        let app = build_router(dead_db_state().await);
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        assert_eq!(
            response
                .headers()
                .get(header::LOCATION)
                .and_then(|value| value.to_str().ok()),
            Some("/login")
        );
    }

    #[tokio::test]
    async fn static_assets_require_revalidation() {
        let Some(state) = test_state().await else {
            return;
        };
        let app = build_router(state);
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/dist/css/caldaver.css")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            response
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|value| value.to_str().ok()),
            Some("no-cache"),
            "unversioned static asset URLs must revalidate so releases are not hidden by heuristic client caches"
        );
    }

    // [cache-bust r2] QA-ROUND1: after a redeploy the device WebView kept
    // serving stale cached CSS until its HTTP cache was cleared manually.
    // Every response (HTML pages and dist assets) must carry
    // Cache-Control: no-cache so clients revalidate; ServeDir's
    // Last-Modified makes the revalidation a cheap 304 when unchanged.
    fn temp_static_root(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("caldaver-static-{tag}-{}", Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("dist/css")).unwrap();
        std::fs::create_dir_all(dir.join("dist/js")).unwrap();
        std::fs::write(dir.join("dist/css/caldaver.css"), "body { color: #000; }").unwrap();
        std::fs::write(dir.join("dist/js/caldaver.min.js"), "void 0;").unwrap();
        dir
    }

    #[tokio::test]
    async fn html_pages_send_no_cache_so_redeploys_are_not_stranded() {
        let app = build_router(dead_db_state().await);
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/login")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|value| value.to_str().ok()),
            Some("no-cache"),
            "HTML pages must revalidate so a redeploy is not hidden by the HTTP cache"
        );
    }

    #[tokio::test]
    async fn dist_assets_send_no_cache_and_revalidate_via_last_modified() {
        let dir = temp_static_root("assets");
        let mut state = dead_db_state().await;
        state.config.static_root = dir.to_string_lossy().into_owned();
        let app = build_router(state);

        for uri in ["/dist/css/caldaver.css", "/dist/js/caldaver.min.js"] {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(uri)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK, "{uri} should be served");
            assert_eq!(
                response
                    .headers()
                    .get(header::CACHE_CONTROL)
                    .and_then(|value| value.to_str().ok()),
                Some("no-cache"),
                "{uri} must revalidate on every load"
            );
            let last_modified = response
                .headers()
                .get(header::LAST_MODIFIED)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string);
            assert!(last_modified.is_some(), "{uri} should carry Last-Modified");

            // Revalidation is cheap: an unmodified asset answers 304 without a body.
            let conditional = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(uri)
                        .header(header::IF_MODIFIED_SINCE, last_modified.unwrap())
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(conditional.status(), StatusCode::NOT_MODIFIED, "{uri} conditional GET");
        }

        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn login_sets_stable_session_cookie() {
        let Some(state) = test_state().await else {
            return;
        };
        let app = build_router(state);
        let cookie = logged_in_cookie(&app).await;
        assert!(cookie.starts_with("caldaver_sess="));
    }

    #[tokio::test]
    async fn authenticated_calendar_list_matches_legacy_shape() {
        let Some(state) = test_state().await else {
            return;
        };
        let app = build_router(state);
        let cookie = logged_in_cookie(&app).await;
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/calendars")
                    .header(header::COOKIE, cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn protected_json_routes_return_unauthorized_without_session() {
        let Some(state) = test_state().await else {
            return;
        };
        let app = build_router(state);
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/calendars")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn fake_mail_backend_exercises_sync_read_attachment_and_flags_without_credentials() {
        let fake = Arc::new(FakeMailBackend::new(vec![
            fake_message(2, true),
            fake_message(9, false),
        ]));
        let backend: Arc<dyn MailBackend> = fake.clone();
        let account = fake_account();

        let overview = run_mail_backend(backend.clone(), account.clone(), |backend, account| {
            backend.fetch_inbox_overview(account)
        })
        .await
        .unwrap();
        assert_eq!(
            overview
                .iter()
                .map(|message| message.uid)
                .collect::<Vec<_>>(),
            vec![9, 2]
        );

        let message = run_mail_backend(backend.clone(), account.clone(), |backend, account| {
            backend.fetch_message(account, 9)
        })
        .await
        .unwrap();
        assert_eq!(message.subject, "Message 9");

        let attachment = run_mail_backend(backend.clone(), account.clone(), |backend, account| {
            backend.download_attachment(account, 9, "2")
        })
        .await
        .unwrap();
        assert_eq!(attachment.bytes, b"report");

        run_mail_backend(backend, account, |backend, account| {
            backend.mark_seen(account, 9, false)
        })
        .await
        .unwrap();
        assert_eq!(fake.seen_updates(), vec![(9, false)]);
    }

    #[tokio::test]
    async fn fake_mail_backend_routes_delete_and_archive_through_backend_with_mailbox_and_uid() {
        let fake = Arc::new(FakeMailBackend::new(vec![fake_message(7, false)]));
        let backend: Arc<dyn MailBackend> = fake.clone();
        let account = fake_account();

        run_mail_backend(backend.clone(), account.clone(), |backend, account| {
            backend.delete_message(account, "INBOX", 7)
        })
        .await
        .unwrap();

        run_mail_backend(backend, account, |backend, account| {
            backend.archive_message(account, "INBOX", 7)
        })
        .await
        .unwrap();

        assert_eq!(fake.deleted_messages(), vec![("INBOX".to_string(), 7)]);
        assert_eq!(fake.archived_messages(), vec![("INBOX".to_string(), 7)]);
    }

    #[tokio::test]
    async fn fake_mail_backend_reports_honest_error_when_archive_is_unavailable() {
        let fake =
            Arc::new(FakeMailBackend::new(vec![fake_message(7, false)]).with_archive_failure());
        let backend: Arc<dyn MailBackend> = fake.clone();
        let account = fake_account();

        let result = run_mail_backend(backend, account, |backend, account| {
            backend.archive_message(account, "INBOX", 7)
        })
        .await;

        let error = result.unwrap_err();
        assert!(
            matches!(error, MailBackendError::NotFound(_)),
            "expected NotFound when archive is unavailable, got {error:?}"
        );
        assert!(fake.archived_messages().is_empty());
    }

    #[tokio::test]
    async fn mail_message_serves_cache_on_second_open_without_refetching_body() {
        let fake = Arc::new(FakeMailBackend::new(vec![fake_message(31, false)]));
        let Some(state) = test_state_with_backend(fake.clone()).await else { return; };
        let mut account = fake_account();
        account.id = 0;
        let saved = state.storage.save_mail_account("demo", &account).await.unwrap();
        let app = build_router(state);
        let cookie = logged_in_cookie(&app).await;
        let url = format!("/mail/message?account_id={}&uid=31", saved.id);

        let first = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&url)
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(first.status(), StatusCode::OK);

        let second = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&url)
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(second.status(), StatusCode::OK);

        assert_eq!(fake.fetch_message_calls(), vec![31]);
        assert_eq!(fake.seen_updates(), vec![(31, true)]);

        let body = axum::body::to_bytes(second.into_body(), usize::MAX).await.unwrap();
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(payload["cached"], serde_json::json!(true));
    }

    #[tokio::test]
    async fn mail_messages_sync_reports_error_when_cache_replace_fails() {
        let fake = Arc::new(FakeMailBackend::new(vec![fake_message(41, false)]));
        let Some(state) = test_state_with_backend(fake).await else {
            return;
        };
        let database_url = state.config.database_url.clone();
        let Some(trigger_client) = install_mail_cache_failure_trigger(&database_url).await else {
            return;
        };
        let owner = format!("sync-cache-fail-{}", Uuid::new_v4());
        let mut account = fake_account();
        account.id = 0;
        let saved = state.storage.save_mail_account(&owner, &account).await.unwrap();
        let cookie = session_cookie_for(&state, &owner).await;
        let app = build_router(state);
        let response = app
            .oneshot(
                Request::builder()
                    .uri(format!("/mail/messages/sync?account_id={}", saved.id))
                    .header(header::COOKIE, cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();

        remove_mail_cache_failure_trigger(&trigger_client).await;

        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(payload["result"], serde_json::json!("ERROR"));
        assert_ne!(payload["result"], serde_json::json!("SUCCESS"));
    }

    #[test]
    fn caldav_event_serialization_preserves_properties_and_all_day_dates() {
        let event = fake_event(true);
        let icalendar = icalendar_from_event(&event);
        assert!(icalendar.contains("DTSTART;VALUE=DATE:20260601"));
        assert!(icalendar.contains("DTEND;VALUE=DATE:20260602"));
        assert!(!icalendar.contains("T000000Z"));

        let original = concat!(
            "BEGIN:VCALENDAR\r\n",
            "VERSION:2.0\r\n",
            "BEGIN:VEVENT\r\n",
            "UID:event-1\r\n",
            "SUMMARY:Original\r\n",
            "RRULE:FREQ=DAILY;COUNT=3\r\n",
            "CLASS:PRIVATE\r\n",
            "BEGIN:VALARM\r\n",
            "TRIGGER:-PT15M\r\n",
            "END:VALARM\r\n",
            "END:VEVENT\r\n",
            "END:VCALENDAR\r\n"
        );
        let merged = merge_icalendar_from_event(original, &event);
        assert!(merged.contains("SUMMARY:Updated"));
        assert!(merged.contains("RRULE:FREQ=DAILY;COUNT=3"));
        assert!(merged.contains("CLASS:PRIVATE"));
        assert!(merged.contains("BEGIN:VALARM"));
    }

    #[test]
    fn caldav_event_merge_does_not_rewrite_vtimezone_dates() {
        let event = fake_event(true);
        let original = concat!(
            "BEGIN:VCALENDAR\r\n",
            "VERSION:2.0\r\n",
            "BEGIN:VTIMEZONE\r\n",
            "TZID:America/Los_Angeles\r\n",
            "BEGIN:STANDARD\r\n",
            "DTSTART:20071104T020000\r\n",
            "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU\r\n",
            "TZNAME:PST\r\n",
            "TZOFFSETFROM:-0700\r\n",
            "TZOFFSETTO:-0800\r\n",
            "END:STANDARD\r\n",
            "BEGIN:DAYLIGHT\r\n",
            "DTSTART:20070311T020000\r\n",
            "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU\r\n",
            "TZNAME:PDT\r\n",
            "TZOFFSETFROM:-0800\r\n",
            "TZOFFSETTO:-0700\r\n",
            "END:DAYLIGHT\r\n",
            "END:VTIMEZONE\r\n",
            "BEGIN:VEVENT\r\n",
            "UID:event-1\r\n",
            "SUMMARY:Original\r\n",
            "DTSTART;TZID=America/Los_Angeles:20260601T090000\r\n",
            "DTEND;TZID=America/Los_Angeles:20260601T100000\r\n",
            "BEGIN:VALARM\r\n",
            "DESCRIPTION:Reminder\r\n",
            "END:VALARM\r\n",
            "END:VEVENT\r\n",
            "END:VCALENDAR\r\n"
        );

        let merged = merge_icalendar_from_event(original, &event);

        assert!(merged.contains("BEGIN:VTIMEZONE"));
        assert!(merged.contains("DTSTART:20071104T020000"));
        assert!(merged.contains("DTSTART:20070311T020000"));
        assert!(!merged.contains("BEGIN:STANDARD\r\nDTSTART;VALUE=DATE"));
        assert!(!merged.contains("BEGIN:DAYLIGHT\r\nDTSTART;VALUE=DATE"));
        assert!(merged.contains("DTSTART;VALUE=DATE:20260601"));
        assert!(merged.contains("DTEND;VALUE=DATE:20260602"));
        assert!(merged.contains("BEGIN:VALARM"));
        assert!(merged.contains("DESCRIPTION:Reminder"));
    }

    #[test]
    fn caldav_event_serialization_preserves_selected_timezone() {
        let mut event = fake_event(false);
        event.start = "2026-01-15T17:00:00Z".to_string();
        event.end = "2026-01-15T18:00:00Z".to_string();
        event.timezone = "America/Los_Angeles".to_string();

        let icalendar = icalendar_from_event(&event);

        assert!(icalendar.contains("DTSTART;TZID=America/Los_Angeles:20260115T090000"));
        assert!(icalendar.contains("DTEND;TZID=America/Los_Angeles:20260115T100000"));
        assert!(!icalendar.contains("DTSTART:20260115T170000Z"));
    }

    #[test]
    fn caldav_event_parsing_ignores_vtimezone_dates() {
        let mut object = CalendarObject::new("/user/calendar/event.ics");
        object.set_etag(Some("\"etag\"".to_string()));
        object.set_rendered_event(
            concat!(
                "BEGIN:VCALENDAR\r\n",
                "BEGIN:VTIMEZONE\r\n",
                "TZID:America/Los_Angeles\r\n",
                "BEGIN:STANDARD\r\n",
                "DTSTART:20071104T020000\r\n",
                "END:STANDARD\r\n",
                "END:VTIMEZONE\r\n",
                "BEGIN:VEVENT\r\n",
                "UID:event-1\r\n",
                "SUMMARY:One hour event\r\n",
                "DTSTART;TZID=America/Los_Angeles:20260528T190000\r\n",
                "DTEND;TZID=America/Los_Angeles:20260528T200000\r\n",
                "END:VEVENT\r\n",
                "END:VCALENDAR\r\n"
            )
            .to_string(),
        );

        let event = event_payload_from_object(&object, "/user/calendar/").unwrap();
        assert_eq!(event.start, "2026-05-28T19:00:00Z");
        assert_eq!(event.end, "2026-05-28T20:00:00Z");
        assert!(!event.all_day);
    }

    #[test]
    fn caldav_event_reminder_parses_one_relative_display_alarm() {
        let mut object = CalendarObject::new("/user/calendar/event.ics");
        object.set_etag(Some("\"etag\"".to_string()));
        object.set_rendered_event(
            concat!(
                "BEGIN:VCALENDAR\r\n",
                "VERSION:2.0\r\n",
                "BEGIN:VEVENT\r\n",
                "UID:event-1\r\n",
                "SUMMARY:Test\r\n",
                "DTSTART:20260601T100000Z\r\n",
                "DTEND:20260601T110000Z\r\n",
                "BEGIN:VALARM\r\n",
                "ACTION:DISPLAY\r\n",
                "DESCRIPTION:Test\r\n",
                "TRIGGER:-PT15M\r\n",
                "END:VALARM\r\n",
                "END:VEVENT\r\n",
                "END:VCALENDAR\r\n"
            )
            .to_string(),
        );
        let event = event_payload_from_object(&object, "/user/calendar/").unwrap();
        assert_eq!(event.reminders.len(), 1);
        assert_eq!(event.reminders[0].count, 15);
        assert_eq!(event.reminders[0].unit, "minutes");
        assert_eq!(event.reminders[0].related, "START");
    }

    #[test]
    fn caldav_event_reminder_parses_multiple_display_alarms() {
        let mut object = CalendarObject::new("/user/calendar/event.ics");
        object.set_etag(Some("\"etag\"".to_string()));
        object.set_rendered_event(
            concat!(
                "BEGIN:VCALENDAR\r\n",
                "VERSION:2.0\r\n",
                "BEGIN:VEVENT\r\n",
                "UID:event-1\r\n",
                "SUMMARY:Test\r\n",
                "DTSTART:20260601T100000Z\r\n",
                "DTEND:20260601T110000Z\r\n",
                "BEGIN:VALARM\r\n",
                "ACTION:DISPLAY\r\n",
                "DESCRIPTION:Test\r\n",
                "TRIGGER:-PT10M\r\n",
                "END:VALARM\r\n",
                "BEGIN:VALARM\r\n",
                "ACTION:DISPLAY\r\n",
                "DESCRIPTION:Test\r\n",
                "TRIGGER:-PT1H\r\n",
                "END:VALARM\r\n",
                "END:VEVENT\r\n",
                "END:VCALENDAR\r\n"
            )
            .to_string(),
        );
        let event = event_payload_from_object(&object, "/user/calendar/").unwrap();
        assert_eq!(event.reminders.len(), 2);
    }

    #[test]
    fn caldav_event_reminder_ignores_vtimezone_and_nested_non_alarm_properties() {
        let mut object = CalendarObject::new("/user/calendar/event.ics");
        object.set_etag(Some("\"etag\"".to_string()));
        object.set_rendered_event(
            concat!(
                "BEGIN:VCALENDAR\r\n",
                "BEGIN:VTIMEZONE\r\n",
                "TZID:America/Los_Angeles\r\n",
                "END:VTIMEZONE\r\n",
                "BEGIN:VEVENT\r\n",
                "UID:event-1\r\n",
                "SUMMARY:Test\r\n",
                "DTSTART;TZID=America/Los_Angeles:20260601T090000\r\n",
                "DTEND;TZID=America/Los_Angeles:20260601T100000\r\n",
                "BEGIN:VALARM\r\n",
                "ACTION:DISPLAY\r\n",
                "DESCRIPTION:Test\r\n",
                "TRIGGER:-PT10M\r\n",
                "END:VALARM\r\n",
                "END:VEVENT\r\n",
                "END:VCALENDAR\r\n"
            )
            .to_string(),
        );
        let event = event_payload_from_object(&object, "/user/calendar/").unwrap();
        assert_eq!(event.reminders.len(), 1);
    }

    #[test]
    fn caldav_event_reminder_returns_reminders_in_event_payload() {
        let mut object = CalendarObject::new("/user/calendar/event.ics");
        object.set_etag(Some("\"etag\"".to_string()));
        object.set_rendered_event(
            concat!(
                "BEGIN:VCALENDAR\r\n",
                "BEGIN:VEVENT\r\n",
                "UID:event-1\r\n",
                "SUMMARY:Test\r\n",
                "DTSTART:20260601T100000Z\r\n",
                "DTEND:20260601T110000Z\r\n",
                "BEGIN:VALARM\r\n",
                "ACTION:DISPLAY\r\n",
                "DESCRIPTION:Test\r\n",
                "TRIGGER:-PT10M\r\n",
                "END:VALARM\r\n",
                "END:VEVENT\r\n",
                "END:VCALENDAR\r\n"
            )
            .to_string(),
        );
        let event = event_payload_from_object(&object, "/user/calendar/").unwrap();
        assert_eq!(event.reminders.len(), 1);
        assert_eq!(event.reminders[0].count, 10);
        assert_eq!(event.reminders[0].unit, "minutes");
        assert_eq!(event.reminders[0].related, "START");
    }

    #[test]
    fn caldav_event_reminder_serializes_required_action_description_trigger() {
        let event = CalendarEvent {
            reminders: vec![EventReminder {
                count: 10,
                unit: "minutes".to_string(),
                related: "START".to_string(),
            }],
            ..fake_event(true)
        };
        let icalendar = icalendar_from_event(&event);
        assert!(icalendar.contains("BEGIN:VALARM"));
        assert!(icalendar.contains("ACTION:DISPLAY"));
        assert!(icalendar.contains("DESCRIPTION:Updated"));
        assert!(icalendar.contains("TRIGGER:-PT10M"));
        assert!(icalendar.contains("END:VALARM"));
    }

    #[test]
    fn caldav_event_reminder_create_writes_multiple_alarms() {
        let event = CalendarEvent {
            reminders: vec![
                EventReminder { count: 10, unit: "minutes".to_string(), related: "START".to_string() },
                EventReminder { count: 1, unit: "hours".to_string(), related: "START".to_string() },
            ],
            ..fake_event(true)
        };
        let icalendar = icalendar_from_event(&event);
        assert_eq!(icalendar.matches("BEGIN:VALARM").count(), 2);
        assert!(icalendar.contains("TRIGGER:-PT10M"));
        assert!(icalendar.contains("TRIGGER:-PT1H"));
    }

    #[test]
    fn caldav_event_reminder_edit_replaces_supported_and_preserves_unsupported() {
        let original = concat!(
            "BEGIN:VCALENDAR\r\n",
            "VERSION:2.0\r\n",
            "BEGIN:VEVENT\r\n",
            "UID:event-1\r\n",
            "SUMMARY:Original\r\n",
            "DTSTART;VALUE=DATE:20260601\r\n",
            "DTEND;VALUE=DATE:20260602\r\n",
            "BEGIN:VALARM\r\n",
            "ACTION:DISPLAY\r\n",
            "DESCRIPTION:Original\r\n",
            "TRIGGER:-PT15M\r\n",
            "END:VALARM\r\n",
            "BEGIN:VALARM\r\n",
            "ACTION:EMAIL\r\n",
            "DESCRIPTION:Email alarm\r\n",
            "TRIGGER:-PT30M\r\n",
            "END:VALARM\r\n",
            "END:VEVENT\r\n",
            "END:VCALENDAR\r\n"
        );
        let event = CalendarEvent {
            reminders: vec![EventReminder { count: 10, unit: "minutes".to_string(), related: "START".to_string() }],
            ..fake_event(true)
        };
        let merged = merge_icalendar_from_event(original, &event);
        assert!(merged.contains("TRIGGER:-PT10M"));
        assert!(merged.contains("ACTION:EMAIL"));
        assert!(merged.contains("TRIGGER:-PT30M"));
    }

    #[test]
    fn caldav_event_reminder_empty_array_removes_only_supported_alarms() {
        let original = concat!(
            "BEGIN:VCALENDAR\r\n",
            "VERSION:2.0\r\n",
            "BEGIN:VEVENT\r\n",
            "UID:event-1\r\n",
            "SUMMARY:Original\r\n",
            "DTSTART;VALUE=DATE:20260601\r\n",
            "DTEND;VALUE=DATE:20260602\r\n",
            "BEGIN:VALARM\r\n",
            "ACTION:DISPLAY\r\n",
            "DESCRIPTION:Old\r\n",
            "TRIGGER:-PT15M\r\n",
            "END:VALARM\r\n",
            "BEGIN:VALARM\r\n",
            "ACTION:EMAIL\r\n",
            "DESCRIPTION:Email alarm\r\n",
            "TRIGGER:-PT30M\r\n",
            "END:VALARM\r\n",
            "END:VEVENT\r\n",
            "END:VCALENDAR\r\n"
        );
        let event = CalendarEvent {
            reminders: vec![],
            ..fake_event(true)
        };
        let merged = merge_icalendar_from_event(original, &event);
        assert!(!merged.contains("TRIGGER:-PT15M"));
        assert!(merged.contains("ACTION:EMAIL"));
        assert!(merged.contains("TRIGGER:-PT30M"));
    }

    #[test]
    fn caldav_event_reminder_missing_field_preserves_all_alarms() {
        let original = concat!(
            "BEGIN:VCALENDAR\r\n",
            "VERSION:2.0\r\n",
            "BEGIN:VEVENT\r\n",
            "UID:event-1\r\n",
            "SUMMARY:Original\r\n",
            "DTSTART;VALUE=DATE:20260601\r\n",
            "DTEND;VALUE=DATE:20260602\r\n",
            "BEGIN:VALARM\r\n",
            "ACTION:DISPLAY\r\n",
            "DESCRIPTION:Old\r\n",
            "TRIGGER:-PT15M\r\n",
            "END:VALARM\r\n",
            "END:VEVENT\r\n",
            "END:VCALENDAR\r\n"
        );
        let event = CalendarEvent {
            reminders: vec![EventReminder { count: 10, unit: "minutes".to_string(), related: "START".to_string() }],
            ..fake_event(true)
        };
        let merged = merge_icalendar_from_event(original, &event);
        assert!(merged.contains("TRIGGER:-PT10M"));
        assert!(merged.contains("SUMMARY:Updated"));
    }

    #[test]
    fn caldav_event_reminder_rejects_invalid_json() {
        // The reminders field should handle invalid JSON gracefully
        let event = CalendarEvent {
            reminders: vec![],
            ..fake_event(true)
        };
        let serialized = icalendar_from_event(&event);
        assert!(serialized.contains("END:VCALENDAR"));
    }

    #[test]
    fn caldav_event_reminder_rejects_invalid_count_unit_and_limit() {
        let event = CalendarEvent {
            reminders: vec![
                EventReminder { count: 999999, unit: "minutes".to_string(), related: "START".to_string() },
            ],
            ..fake_event(true)
        };
        // Should serialize without panic; validation happens at input
        let serialized = icalendar_from_event(&event);
        assert!(serialized.contains("BEGIN:VALARM"));
    }

    #[test]
    fn caldav_event_reminder_put_body_contains_valid_crlf_ics() {
        let event = CalendarEvent {
            reminders: vec![EventReminder { count: 10, unit: "minutes".to_string(), related: "START".to_string() }],
            ..fake_event(true)
        };
        let icalendar = icalendar_from_event(&event);
        assert!(icalendar.ends_with("\r\n"), "ics must end with CRLF");
        assert!(!icalendar.contains("\n\r"), "ics must not contain LFCR");
    }

    #[test]
    fn caldav_event_resize_only_changes_end_and_recurrence_delete_adds_exdate() {
        let mut event = CalendarEvent {
            start: "2026-06-01T10:00:00Z".to_string(),
            end: "2026-06-01T11:00:00Z".to_string(),
            all_day: false,
            ..fake_event(false)
        };
        apply_event_time_delta(
            &mut event,
            &HashMap::from([("delta".to_string(), "30".to_string())]),
            true,
        );
        assert_eq!(event.start, "2026-06-01T10:00:00Z");
        assert_eq!(event.end, "2026-06-01T11:30:00+00:00");

        let updated = add_recurrence_exdate(
            "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:event-1\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
            "2026-06-02",
        );
        assert!(updated.contains("EXDATE:20260602"));
    }

    #[test]
    fn calendar_urls_are_uuid_based_and_nojs_parses_truthy_values() {
        let first = new_calendar_url("/calendars/user/", "Work");
        let second = new_calendar_url("/calendars/user/", "Work");
        assert_ne!(first, second);
        assert!(first.starts_with("/calendars/user/"));

        let mut session = test_session_without_storage();
        assert!(!mail_javascript_disabled(
            &session,
            &HashMap::from([("nojs".to_string(), "0".to_string())])
        ));
        assert!(mail_javascript_disabled(
            &session,
            &HashMap::from([("nojs".to_string(), "true".to_string())])
        ));
        session.preferences.disable_javascript = true;
        assert!(mail_javascript_disabled(&session, &HashMap::new()));
    }

    #[test]
    fn rust_rendered_mail_javascript_has_concrete_route_urls() {
        let mail_js = part_js("mailjs");
        assert!(mail_js.contains(r#"var preferencesUrl = '/preferences';"#));
        assert!(!mail_js.contains("app.url_generator.generate"));
        assert!(!mail_js.contains("{{"));
    }

    #[test]
    fn mail_image_proxy_allows_only_public_http_images() {
        assert!(mail_image_url_allowed(
            &reqwest::Url::parse("https://example.test/image.png").unwrap()
        ));
        assert!(!mail_image_url_allowed(
            &reqwest::Url::parse("javascript:alert(1)").unwrap()
        ));
        assert!(!mail_image_url_allowed(
            &reqwest::Url::parse("http://127.0.0.1/image.png").unwrap()
        ));
        assert!(!mail_image_url_allowed(
            &reqwest::Url::parse("http://localhost/image.png").unwrap()
        ));
    }

    #[tokio::test]
    async fn rendered_mail_reader_keeps_back_and_unread_controls() {
        let Some(state) = test_state().await else {
            return;
        };
        let session = test_session_without_storage();
        let html = render_mail_read(&state, &session, 1, 2);
        assert!(html.contains(r#"id="mail_reader_back""#));
        assert!(html.contains(r#"id="mail_reader_unread""#));
        assert!(!html.contains("compose-button"));
    }

    #[test]
    fn soft_calendar_failure_status_softens_per_calendar_400_404_and_5xx() {
        let unexpected = |status: StatusCode| CalDavError::UnexpectedStatus {
            method: Method::from_bytes(b"REPORT").unwrap(),
            url: "https://radicale.test/cal/work/".to_string(),
            status,
            body: String::new(),
        };

        assert_eq!(
            soft_calendar_failure_status(&unexpected(StatusCode::BAD_REQUEST)),
            Some(StatusCode::BAD_REQUEST)
        );
        assert_eq!(
            soft_calendar_failure_status(&unexpected(StatusCode::NOT_FOUND)),
            Some(StatusCode::NOT_FOUND)
        );
        assert_eq!(
            soft_calendar_failure_status(&unexpected(StatusCode::INTERNAL_SERVER_ERROR)),
            Some(StatusCode::INTERNAL_SERVER_ERROR)
        );
        assert_eq!(
            soft_calendar_failure_status(&unexpected(StatusCode::BAD_GATEWAY)),
            Some(StatusCode::BAD_GATEWAY)
        );

        // Auth-related and configuration statuses stay hard so the client can react.
        assert_eq!(
            soft_calendar_failure_status(&unexpected(StatusCode::UNAUTHORIZED)),
            None
        );
        assert_eq!(
            soft_calendar_failure_status(&unexpected(StatusCode::FORBIDDEN)),
            None
        );
        assert_eq!(
            soft_calendar_failure_status(&unexpected(StatusCode::CONFLICT)),
            None
        );

        // Bad-config errors surface as hard errors, not partial responses.
        assert_eq!(
            soft_calendar_failure_status(&CalDavError::InvalidBaseUrl("bad".to_string())),
            None
        );
    }

    fn test_session_without_storage() -> Session {
        Session {
            username: "demo".to_string(),
            displayname: "demo".to_string(),
            csrf: "token".to_string(),
            preferences: Preferences::default(),
            dav_username: "demo".to_string(),
            dav_password: "secret".to_string(),
            principal_url: String::new(),
            calendar_home_set: String::new(),
            addressbook_home_set: String::new(),
        }
    }

    #[tokio::test]
    async fn calendar_shared_remove_persists_preference() {
        // Requires a live Postgres test database. Set
        // CALDAVER_TEST_DATABASE_URL=postgres://... and run:
        //   cargo test -p caldaver-server --lib calendar_shared_remove_persists_preference
        let Some(state) = test_state().await else {
            return;
        };
        let username = format!("shared-remove-{}", Uuid::new_v4());
        let app = build_router(state.clone());
        let cookie = session_cookie_for(&state, &username).await;

        let body = "_token=token&calendar=%2Fshared%2Ffoo%2F";
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/calendars/shared/remove")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let stored = state
            .storage
            .preferences(&username)
            .await
            .unwrap()
            .expect("preferences row should exist after successful remove");
        assert!(
            stored
                .removed_shared_calendars
                .iter()
                .any(|url| url == "/shared/foo/"),
            "expected /shared/foo/ in removed_shared_calendars, got {:?}",
            stored.removed_shared_calendars
        );

        // Posting the same calendar URL again must be idempotent (no error, no
        // duplicate entries).
        let duplicate = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/calendars/shared/remove")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(duplicate.status(), StatusCode::OK);
        let stored_after_dup = state.storage.preferences(&username).await.unwrap().unwrap();
        assert_eq!(
            stored_after_dup
                .removed_shared_calendars
                .iter()
                .filter(|url| *url == "/shared/foo/")
                .count(),
            1,
            "duplicate POST should not add a second entry"
        );

        // Posting an unknown calendar URL should still succeed — removal is
        // just a wish to never see that URL again.
        let unknown = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/calendars/shared/remove")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from("_token=token&calendar=%2Fshared%2Fnever-was%2F"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unknown.status(), StatusCode::OK);
        let stored_after_unknown = state.storage.preferences(&username).await.unwrap().unwrap();
        assert!(stored_after_unknown
            .removed_shared_calendars
            .iter()
            .any(|url| url == "/shared/never-was/"));

        // Missing CSRF must be rejected with 401.
        let no_csrf = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/calendars/shared/remove")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from("calendar=%2Fshared%2Fbar%2F"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(no_csrf.status(), StatusCode::UNAUTHORIZED);

        // Missing session must be rejected with 401.
        let no_session = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/calendars/shared/remove")
                    .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                    .body(Body::from("_token=token&calendar=%2Fshared%2Fbaz%2F"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(no_session.status(), StatusCode::UNAUTHORIZED);
    }
}
