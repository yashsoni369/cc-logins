//! Generation-safe OAuth refresh coordination.
//!
//! Network I/O runs while holding only a per-account refresh lease. GUI vault
//! reads and compare-and-store writes happen in short critical sections owned
//! by the [`GenerationStore`] adapter.

use std::fmt;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;

use sha2::{Digest, Sha256};

use crate::oauth::{
    self, is_oauth_token_expired_at, OAuthNetwork, RefreshError, UsageError, UsageFetchError,
    UsageResult,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountIdentity {
    pub number: String,
    pub email: String,
    pub stable_key: String,
}

impl AccountIdentity {
    pub fn refresh_key(&self) -> String {
        refresh_key(&self.email, &self.stable_key)
    }
}

/// Key for the refresh lock, the dead-login record and the usage cache. Email
/// plus organisation, hashed: people in one organisation never share a record.
pub fn refresh_key(email: &str, stable_key: &str) -> String {
    let identity = format!("{}\n{stable_key}", email.trim().to_lowercase());
    format!(
        "acct:{}",
        crate::hex::lower(&Sha256::digest(identity.as_bytes()))
    )
}

#[derive(Clone, PartialEq, Eq)]
pub struct StoredGeneration {
    pub credentials: String,
    pub generation: String,
}

impl StoredGeneration {
    pub fn new(credentials: String) -> Self {
        let generation = credential_generation(&credentials);
        Self {
            credentials,
            generation,
        }
    }
}

/// Never prints the login.
impl fmt::Debug for StoredGeneration {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("StoredGeneration")
            .field("generation", &self.generation)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct ValidatedCredential {
    pub identity: AccountIdentity,
    pub credentials: String,
    pub generation: String,
}

/// Never prints the login or the email.
impl fmt::Debug for ValidatedCredential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ValidatedCredential")
            .field("account", &self.identity.number)
            .field("generation", &self.generation)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, PartialEq, Eq)]
pub enum CompareAndStore {
    Persisted(StoredGeneration),
    AlreadyCurrent(StoredGeneration),
    Superseded(StoredGeneration),
    Missing,
}

/// Never prints the login.
impl fmt::Debug for CompareAndStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Persisted(_) => "Persisted",
            Self::AlreadyCurrent(_) => "AlreadyCurrent",
            Self::Superseded(_) => "Superseded",
            Self::Missing => "Missing",
        })
    }
}

pub fn credential_generation(credentials: &str) -> String {
    format!(
        "sha256-full:{}",
        crate::hex::lower(&Sha256::digest(credentials.as_bytes()))
    )
}

pub trait GenerationStore: Send + Sync {
    fn read(&self, identity: &AccountIdentity) -> Result<Option<StoredGeneration>, String>;

    fn compare_and_store(
        &self,
        identity: &AccountIdentity,
        expected_generation: &str,
        successor: &str,
    ) -> Result<CompareAndStore, String>;

    fn is_rejected(&self, identity: &AccountIdentity, credentials: &str) -> Result<bool, String>;

    /// Atomically re-read and quarantine only when `expected_generation` is
    /// still current. Returns false when another writer already won.
    fn reject_if_current(
        &self,
        identity: &AccountIdentity,
        expected_generation: &str,
        credentials: &str,
    ) -> Result<bool, String>;

    /// Put a kept replacement login back into its slot when the slot still
    /// holds the login it replaces. An error means nobody knows: wait.
    fn adopt_stashed(&self, _identity: &AccountIdentity) -> Result<(), String> {
        Ok(())
    }

    /// Keep `successor` aside when it could not be saved over `spent`.
    fn stash_successor(
        &self,
        _identity: &AccountIdentity,
        _spent: &str,
        _successor: &str,
    ) -> Result<(), String> {
        Err("this store keeps no replacement logins".to_string())
    }

    /// Whether Claude is running on this saved login, so it does the renewing
    /// and here it is only read.
    fn only_claude_renews(&self, _identity: &AccountIdentity) -> bool {
        false
    }

    /// Keep Claude from renewing this login while it is renewed here. `None`
    /// when Claude is running on it.
    fn hold_for_renewal(
        &self,
        _identity: &AccountIdentity,
    ) -> Result<Option<Box<dyn Send>>, String> {
        Ok(Some(Box::new(())))
    }

    /// Whether Claude Code is using this same login right now. `None` when the
    /// live login can't be read for certain.
    fn live_login_holds(&self, _credentials: &str) -> Option<bool> {
        Some(false)
    }
}

// ---------------------------------------------------------------------------
// Renewals in progress. A login is used up the moment the request is sent, so
// the app must not exit between that and saving the replacement.
// ---------------------------------------------------------------------------

struct Renewals {
    running: usize,
    closing: bool,
}

static RENEWALS: Mutex<Renewals> = Mutex::new(Renewals {
    running: 0,
    closing: false,
});
static RENEWAL_ENDED: Condvar = Condvar::new();

/// Longest a quit waits: the request's own limit, plus time to save the reply.
pub const RENEWAL_WAIT: Duration = Duration::from_secs(35);

/// Held from just before the request until its reply is saved or kept aside.
pub(crate) struct RenewalPermit(());

impl RenewalPermit {
    /// `None` once the app is quitting: no new renewal may start.
    pub(crate) fn begin() -> Option<Self> {
        let mut renewals = RENEWALS.lock().unwrap_or_else(PoisonError::into_inner);
        if renewals.closing {
            return None;
        }
        renewals.running += 1;
        Some(Self(()))
    }
}

impl Drop for RenewalPermit {
    fn drop(&mut self) {
        let mut renewals = RENEWALS.lock().unwrap_or_else(PoisonError::into_inner);
        renewals.running -= 1;
        RENEWAL_ENDED.notify_all();
    }
}

/// The app is quitting: start no new renewal. Returns whether one is running.
pub fn stop_new_renewals() -> bool {
    let mut renewals = RENEWALS.lock().unwrap_or_else(PoisonError::into_inner);
    renewals.closing = true;
    renewals.running > 0
}

/// The app is staying open after all (an update failed): allow renewals again.
pub fn allow_renewals() {
    let mut renewals = RENEWALS.lock().unwrap_or_else(PoisonError::into_inner);
    renewals.closing = false;
}

/// Whether the app is on its way out, so nothing should be shown again.
pub fn is_quitting() -> bool {
    let renewals = RENEWALS.lock().unwrap_or_else(PoisonError::into_inner);
    renewals.closing
}

/// Block until no renewal is running, or `timeout` passes. Returns whether
/// they all ended.
pub fn wait_for_renewals(timeout: Duration) -> bool {
    let renewals = RENEWALS.lock().unwrap_or_else(PoisonError::into_inner);
    let (_renewals, result) = RENEWAL_ENDED
        .wait_timeout_while(renewals, timeout, |renewals| renewals.running > 0)
        .unwrap_or_else(PoisonError::into_inner);
    !result.timed_out()
}

/// Run `work` in its own task, so it finishes (and keeps its locks) even when
/// the caller is dropped. A panic comes back as an error, never as success.
pub(crate) async fn run_to_completion<T: Send + 'static>(
    work: impl std::future::Future<Output = T> + Send + 'static,
) -> Result<T, String> {
    tokio::spawn(work)
        .await
        .map_err(|_| "the refresh task ended unexpectedly".to_string())
}

pub trait LeaseGuard: Send {}
impl<T: Send> LeaseGuard for T {}

pub trait RefreshLeaseProvider: Send + Sync {
    fn acquire<'a>(
        &'a self,
        stable_key: &'a str,
    ) -> oauth::OAuthFuture<'a, Result<Box<dyn LeaseGuard>, String>>;
}

#[derive(Debug, Clone)]
pub struct FileRefreshLeases {
    root: PathBuf,
    timeout: Duration,
}

impl FileRefreshLeases {
    pub fn new(backup_root: PathBuf, timeout: Duration) -> Self {
        Self {
            root: backup_root.join("oauth-refresh-locks"),
            timeout,
        }
    }
}

impl RefreshLeaseProvider for FileRefreshLeases {
    fn acquire<'a>(
        &'a self,
        stable_key: &'a str,
    ) -> oauth::OAuthFuture<'a, Result<Box<dyn LeaseGuard>, String>> {
        let lock_name = format!(
            "{}.lock",
            crate::hex::lower(&Sha256::digest(stable_key.as_bytes()))
        );
        let path = self.root.join(lock_name);
        let timeout = self.timeout;
        Box::pin(async move {
            tokio::task::spawn_blocking(move || {
                crate::locking::acquire_or_err(path, timeout)
                    .map(|guard| Box::new(guard) as Box<dyn LeaseGuard>)
                    .map_err(|error| error.to_string())
            })
            .await
            .map_err(|error| format!("refresh lease task failed: {error}"))?
        })
    }
}

pub trait Clock: Send + Sync {
    fn now_ms(&self) -> f64;
}

#[derive(Debug, Clone, Copy, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> f64 {
        chrono::Utc::now().timestamp_millis() as f64
    }
}

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum RefreshCoordinatorError {
    #[error("account has no stored credential")]
    Missing,
    #[error("account requires re-login")]
    ReloginRequired,
    #[error("OAuth refresh could not be completed: {0:?}")]
    RefreshFailed(Option<RefreshError>),
    #[error("refreshed credentials could not be persisted: {0}")]
    PersistenceFailed(String),
    #[error("refresh lease could not be acquired: {0}")]
    Lease(String),
    #[error("usage fetch failed: {0:?}")]
    Usage(UsageError),
    #[error("stored OAuth credential is malformed")]
    InvalidCredential,
}

#[derive(Clone)]
pub struct RefreshCoordinator {
    network: Arc<dyn OAuthNetwork>,
    store: Arc<dyn GenerationStore>,
    leases: Arc<dyn RefreshLeaseProvider>,
    clock: Arc<dyn Clock>,
}

impl RefreshCoordinator {
    pub fn new(
        network: Arc<dyn OAuthNetwork>,
        store: Arc<dyn GenerationStore>,
        leases: Arc<dyn RefreshLeaseProvider>,
        clock: Arc<dyn Clock>,
    ) -> Self {
        Self {
            network,
            store,
            leases,
            clock,
        }
    }

    pub async fn freshen_for_activation(
        &self,
        identity: &AccountIdentity,
    ) -> Result<ValidatedCredential, RefreshCoordinatorError> {
        let stored = self.freshen(identity, None).await?;
        Ok(ValidatedCredential {
            identity: identity.clone(),
            credentials: stored.credentials,
            generation: stored.generation,
        })
    }

    pub async fn fetch_inactive_usage(
        &self,
        identity: &AccountIdentity,
    ) -> Result<UsageResult, RefreshCoordinatorError> {
        // Ask first and renew only when refused: a login that merely looks
        // expired here may still work, and a renewal always uses it up.
        self.on_store(identity, |store, identity| store.adopt_stashed(identity))
            .await?;
        let first = self.current(identity).await?;
        let token = access_token(&first.credentials)?;
        // Claude renews it on its next message; asking before that only fails.
        if credential_is_expired(&first.credentials, self.clock.now_ms())?
            && self
                .on_store(identity, |store, identity| {
                    Ok(store.only_claude_renews(identity))
                })
                .await?
        {
            return Err(RefreshCoordinatorError::RefreshFailed(Some(
                RefreshError::Transient,
            )));
        }
        match oauth::fetch_usage_for(self.network.as_ref(), &first.credentials).await {
            Ok(data) => normalize_usage(data),
            Err(UsageFetchError::Http { status: 401, .. })
                if !oauth::is_setup_token(&first.credentials) =>
            {
                let refreshed = self.freshen(identity, Some(token)).await?;
                let token = access_token(&refreshed.credentials)?;
                let data = self
                    .network
                    .fetch_usage(&token)
                    .await
                    .map_err(|error| RefreshCoordinatorError::Usage(classify_usage(error)))?;
                normalize_usage(data)
            }
            Err(error) => Err(RefreshCoordinatorError::Usage(classify_usage(error))),
        }
    }

    /// A login ready to use. `refused` is the access token the server just
    /// turned down; `None` means "before a switch".
    async fn freshen(
        &self,
        identity: &AccountIdentity,
        refused: Option<String>,
    ) -> Result<StoredGeneration, RefreshCoordinatorError> {
        let this = self.clone();
        let identity = identity.clone();
        run_to_completion(async move { this.freshen_in_task(&identity, refused).await })
            .await
            .map_err(RefreshCoordinatorError::PersistenceFailed)?
    }

    /// Run one store call on a blocking thread: it can wait for a file lock.
    async fn on_store<T: Send + 'static>(
        &self,
        identity: &AccountIdentity,
        call: impl FnOnce(&dyn GenerationStore, &AccountIdentity) -> Result<T, String> + Send + 'static,
    ) -> Result<T, RefreshCoordinatorError> {
        let store = Arc::clone(&self.store);
        let identity = identity.clone();
        tokio::task::spawn_blocking(move || call(store.as_ref(), &identity))
            .await
            .unwrap_or_else(|_| Err("the store task ended unexpectedly".to_string()))
            .map_err(RefreshCoordinatorError::PersistenceFailed)
    }

    /// The slot's stored login, unless it is missing or known to be dead.
    async fn current(
        &self,
        identity: &AccountIdentity,
    ) -> Result<StoredGeneration, RefreshCoordinatorError> {
        self.on_store(identity, |store, identity| {
            let Some(current) = store.read(identity)? else {
                return Ok(Err(RefreshCoordinatorError::Missing));
            };
            if store.is_rejected(identity, &current.credentials)? {
                return Ok(Err(RefreshCoordinatorError::ReloginRequired));
            }
            Ok(Ok(current))
        })
        .await?
    }

    /// Save the replacement for `spent` in its slot, or keep it aside. The old
    /// login is used up, so this is the only copy.
    async fn save_successor(
        &self,
        identity: &AccountIdentity,
        spent: &StoredGeneration,
        successor: String,
    ) -> Result<StoredGeneration, RefreshCoordinatorError> {
        let successor: Arc<str> = successor.into();
        let (spent_login, kept) = (spent.credentials.clone(), Arc::clone(&successor));
        let (spent, store) = (spent.clone(), Arc::clone(&self.store));
        let owner = identity.clone();
        let saved = tokio::task::spawn_blocking(move || {
            save_or_stash(store.as_ref(), &owner, &spent, &successor)
        })
        .await;
        // The blocking pool may be gone or the save may have panicked; keeping
        // the login aside needs neither a lock nor the pool.
        saved.unwrap_or_else(|_| {
            stash(self.store.as_ref(), identity, &spent_login, &kept);
            Err(RefreshCoordinatorError::PersistenceFailed(
                "the store task ended unexpectedly".to_string(),
            ))
        })
    }

    async fn freshen_in_task(
        &self,
        identity: &AccountIdentity,
        refused: Option<String>,
    ) -> Result<StoredGeneration, RefreshCoordinatorError> {
        let _lease = self
            .leases
            .acquire(&identity.refresh_key())
            .await
            .map_err(RefreshCoordinatorError::Lease)?;
        let Some(_held) = self
            .on_store(identity, |store, identity| store.hold_for_renewal(identity))
            .await?
        else {
            return Err(RefreshCoordinatorError::RefreshFailed(Some(
                RefreshError::Transient,
            )));
        };

        for _ in 0..3 {
            let adopted = self
                .on_store(identity, |store, identity| store.adopt_stashed(identity))
                .await;
            let current = self.current(identity).await?;
            let expired = credential_is_expired(&current.credentials, self.clock.now_ms())?;
            let refused_this =
                refused.is_some() && refused == oauth::extract_access_token(&current.credentials);
            if !expired && !refused_this {
                return Ok(current);
            }
            // Whether this login is already used up is unknown: don't spend it.
            adopted?;

            let login = current.credentials.clone();
            let live_holds = self
                .on_store(identity, move |store, _| Ok(store.live_login_holds(&login)))
                .await?;
            if live_holds != Some(false) {
                // Claude Code owns this login (or might), so it does the
                // renewing. A switch can still go ahead with it as it is.
                return match refused {
                    None => Ok(current),
                    Some(_) => Err(RefreshCoordinatorError::RefreshFailed(Some(
                        RefreshError::Transient,
                    ))),
                };
            }

            let Some(_permit) = RenewalPermit::begin() else {
                return Err(RefreshCoordinatorError::RefreshFailed(Some(
                    RefreshError::Transient,
                )));
            };
            let number = &identity.number;
            let login = oauth::short_fingerprint(&current.credentials);
            log::info!("Refresh starting for account {number} (login {login})");
            let outcome = self.network.refresh(&current.credentials).await;
            let Some(successor) = outcome.credentials else {
                log::info!(
                    "Refresh ended for account {number} (login {login}): no new login, {:?}",
                    outcome.error
                );
                if outcome.error == Some(RefreshError::InvalidGrant) {
                    let dead = current.clone();
                    let rejected = self
                        .on_store(identity, move |store, identity| {
                            store.reject_if_current(identity, &dead.generation, &dead.credentials)
                        })
                        .await?;
                    if rejected {
                        return Err(RefreshCoordinatorError::ReloginRequired);
                    }
                    continue;
                }
                return Err(RefreshCoordinatorError::RefreshFailed(outcome.error));
            };

            log::info!(
                "Refresh ended for account {number} (login {login}): new login {}",
                oauth::short_fingerprint(&successor)
            );
            return self.save_successor(identity, &current, successor).await;
        }
        Err(RefreshCoordinatorError::PersistenceFailed(
            "credential generation changed repeatedly".to_string(),
        ))
    }
}

fn save_or_stash(
    store: &dyn GenerationStore,
    identity: &AccountIdentity,
    spent: &StoredGeneration,
    successor: &str,
) -> Result<StoredGeneration, RefreshCoordinatorError> {
    let mut expected = spent.generation.clone();
    let mut saved = store.compare_and_store(identity, &expected, successor);
    for _ in 0..2 {
        // Same login, other bytes changed: it is still the one just used up.
        match &saved {
            Ok(CompareAndStore::Superseded(stored))
                if oauth::credential_fingerprint(&stored.credentials)
                    == oauth::credential_fingerprint(&spent.credentials) =>
            {
                expected = stored.generation.clone();
                saved = store.compare_and_store(identity, &expected, successor);
            }
            _ => break,
        }
    }
    match saved {
        Ok(CompareAndStore::Persisted(stored) | CompareAndStore::AlreadyCurrent(stored)) => {
            Ok(stored)
        }
        Ok(CompareAndStore::Superseded(stored)) => {
            stash(store, identity, &spent.credentials, successor);
            Ok(stored)
        }
        Ok(CompareAndStore::Missing) => {
            stash(store, identity, &spent.credentials, successor);
            Err(RefreshCoordinatorError::Missing)
        }
        Err(error) => {
            stash(store, identity, &spent.credentials, successor);
            Err(RefreshCoordinatorError::PersistenceFailed(error))
        }
    }
}

fn stash(store: &dyn GenerationStore, identity: &AccountIdentity, spent: &str, successor: &str) {
    let number = &identity.number;
    match store.stash_successor(identity, spent, successor) {
        Ok(()) => log::warn!("Account {number}: new login kept aside, its slot could not take it"),
        Err(_) => log::error!("Account {number}: new login could not be saved anywhere"),
    }
}

fn credential_is_expired(credentials: &str, now_ms: f64) -> Result<bool, RefreshCoordinatorError> {
    // Current cswap treats managed API-key slots as activation-ready: they do
    // not participate in OAuth expiry or refresh-token rotation.
    if crate::credentials::looks_like_api_key(Some(credentials)) {
        return Ok(false);
    }
    let oauth =
        oauth::extract_oauth_data(credentials).ok_or(RefreshCoordinatorError::InvalidCredential)?;
    let expires_at = oauth.get("expiresAt").and_then(serde_json::Value::as_f64);
    Ok(is_oauth_token_expired_at(expires_at, now_ms))
}

fn access_token(credentials: &str) -> Result<String, RefreshCoordinatorError> {
    oauth::extract_access_token(credentials).ok_or(RefreshCoordinatorError::InvalidCredential)
}

fn normalize_usage(data: serde_json::Value) -> Result<UsageResult, RefreshCoordinatorError> {
    oauth::normalize_usage_response(&data)
        .map_err(|error| RefreshCoordinatorError::Usage(UsageError::Other(error.to_string())))?
        .ok_or(RefreshCoordinatorError::Usage(UsageError::BadResponse))
}

fn classify_usage(error: UsageFetchError) -> UsageError {
    match error {
        UsageFetchError::Http { status, .. } => UsageError::Http(status),
        UsageFetchError::Timeout => UsageError::Timeout,
        UsageFetchError::Network => UsageError::Network,
        UsageFetchError::BadResponse => UsageError::BadResponse,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::oauth::{OAuthFuture, RefreshOutcome};
    use serde_json::{json, Value};
    use std::collections::VecDeque;
    use std::sync::Mutex;

    fn credentials(access: &str, refresh: &str, expires_at: f64) -> String {
        json!({"claudeAiOauth": {
            "accessToken": access,
            "refreshToken": refresh,
            "expiresAt": expires_at
        }})
        .to_string()
    }

    fn identity() -> AccountIdentity {
        AccountIdentity {
            number: "2".to_string(),
            email: "two@example.com".to_string(),
            stable_key: "org:two".to_string(),
        }
    }

    struct FakeStore {
        current: Mutex<Option<StoredGeneration>>,
        rejected_generation: Mutex<Option<String>>,
        fail_write: Mutex<bool>,
        supersede_before_cas: Mutex<Option<String>>,
        stashed: Mutex<Option<(String, String)>>,
        live_holds: Option<bool>,
    }

    impl Default for FakeStore {
        fn default() -> Self {
            Self {
                current: Mutex::default(),
                rejected_generation: Mutex::default(),
                fail_write: Mutex::default(),
                supersede_before_cas: Mutex::default(),
                stashed: Mutex::default(),
                live_holds: Some(false),
            }
        }
    }

    impl FakeStore {
        fn with(credentials: String) -> Self {
            Self {
                current: Mutex::new(Some(StoredGeneration::new(credentials))),
                ..Self::default()
            }
        }
    }

    impl GenerationStore for FakeStore {
        fn read(&self, _: &AccountIdentity) -> Result<Option<StoredGeneration>, String> {
            Ok(self.current.lock().unwrap().clone())
        }

        fn compare_and_store(
            &self,
            _: &AccountIdentity,
            expected_generation: &str,
            successor: &str,
        ) -> Result<CompareAndStore, String> {
            if *self.fail_write.lock().unwrap() {
                return Err("disk full".to_string());
            }
            let mut current = self.current.lock().unwrap();
            if let Some(winner) = self.supersede_before_cas.lock().unwrap().take() {
                *current = Some(StoredGeneration::new(winner));
            }
            let Some(existing) = current.clone() else {
                return Ok(CompareAndStore::Missing);
            };
            let successor = StoredGeneration::new(successor.to_string());
            if existing.generation == successor.generation {
                return Ok(CompareAndStore::AlreadyCurrent(existing));
            }
            if existing.generation != expected_generation {
                return Ok(CompareAndStore::Superseded(existing));
            }
            *current = Some(successor.clone());
            Ok(CompareAndStore::Persisted(successor))
        }

        fn is_rejected(&self, _: &AccountIdentity, credentials: &str) -> Result<bool, String> {
            Ok(self.rejected_generation.lock().unwrap().as_deref()
                == Some(credential_generation(credentials).as_str()))
        }

        fn reject_if_current(
            &self,
            _: &AccountIdentity,
            expected_generation: &str,
            _: &str,
        ) -> Result<bool, String> {
            let current = self.current.lock().unwrap();
            let matches = current
                .as_ref()
                .is_some_and(|stored| stored.generation == expected_generation);
            if matches {
                *self.rejected_generation.lock().unwrap() = Some(expected_generation.to_string());
            }
            Ok(matches)
        }

        fn stash_successor(
            &self,
            _: &AccountIdentity,
            spent: &str,
            successor: &str,
        ) -> Result<(), String> {
            *self.stashed.lock().unwrap() = Some((spent.to_string(), successor.to_string()));
            Ok(())
        }

        fn live_login_holds(&self, _: &str) -> Option<bool> {
            self.live_holds
        }
    }

    struct ScriptedNetwork {
        refreshes: Mutex<VecDeque<RefreshOutcome>>,
        usages: Mutex<VecDeque<Result<Value, UsageFetchError>>>,
        calls: Mutex<Vec<String>>,
    }

    impl OAuthNetwork for ScriptedNetwork {
        fn refresh<'a>(&'a self, credentials: &'a str) -> OAuthFuture<'a, RefreshOutcome> {
            Box::pin(async move {
                self.calls
                    .lock()
                    .unwrap()
                    .push(format!("refresh:{}", credential_generation(credentials)));
                self.refreshes.lock().unwrap().pop_front().unwrap()
            })
        }

        fn fetch_usage<'a>(
            &'a self,
            access_token: &'a str,
        ) -> OAuthFuture<'a, Result<Value, UsageFetchError>> {
            Box::pin(async move {
                self.calls
                    .lock()
                    .unwrap()
                    .push(format!("usage:{access_token}"));
                self.usages.lock().unwrap().pop_front().unwrap()
            })
        }
    }

    #[derive(Default)]
    struct NoopLease;
    struct Guard;
    impl RefreshLeaseProvider for NoopLease {
        fn acquire<'a>(
            &'a self,
            _: &'a str,
        ) -> OAuthFuture<'a, Result<Box<dyn LeaseGuard>, String>> {
            Box::pin(async { Ok(Box::new(Guard) as Box<dyn LeaseGuard>) })
        }
    }

    struct FixedClock(f64);
    impl Clock for FixedClock {
        fn now_ms(&self) -> f64 {
            self.0
        }
    }

    struct FailedLease;
    impl RefreshLeaseProvider for FailedLease {
        fn acquire<'a>(
            &'a self,
            _: &'a str,
        ) -> OAuthFuture<'a, Result<Box<dyn LeaseGuard>, String>> {
            Box::pin(async { Err("busy".to_string()) })
        }
    }

    fn coordinator(store: Arc<FakeStore>, network: Arc<ScriptedNetwork>) -> RefreshCoordinator {
        RefreshCoordinator::new(
            network,
            store,
            Arc::new(NoopLease),
            Arc::new(FixedClock(10_000.0)),
        )
    }

    #[tokio::test]
    async fn a_login_that_only_looks_expired_is_asked_first_and_never_used_up() {
        let old = credentials("a-old", "r-old", 1.0);
        let store = Arc::new(FakeStore::with(old.clone()));
        let network = Arc::new(ScriptedNetwork {
            refreshes: Mutex::new(VecDeque::new()),
            usages: Mutex::new(VecDeque::from([Ok(
                json!({"five_hour":{"utilization":15.0}}),
            )])),
            calls: Mutex::new(Vec::new()),
        });

        let usage = coordinator(Arc::clone(&store), Arc::clone(&network))
            .fetch_inactive_usage(&identity())
            .await
            .unwrap();
        assert_eq!(usage.five_hour.unwrap().pct, 15.0);
        assert_eq!(*network.calls.lock().unwrap(), vec!["usage:a-old"]);
        assert_eq!(store.read(&identity()).unwrap().unwrap().credentials, old);
    }

    #[tokio::test]
    async fn rotation_is_persisted_before_an_activation_is_validated() {
        let old = credentials("a-old", "r-old", 1.0);
        let new = credentials("a-new", "r-new", 9_999_999.0);
        let store = Arc::new(FakeStore::with(old));
        let network = Arc::new(ScriptedNetwork {
            refreshes: Mutex::new(VecDeque::from([RefreshOutcome {
                credentials: Some(new.clone()),
                error: None,
                token_account: None,
            }])),
            usages: Mutex::new(VecDeque::new()),
            calls: Mutex::new(Vec::new()),
        });

        let validated = coordinator(Arc::clone(&store), network)
            .freshen_for_activation(&identity())
            .await
            .unwrap();
        assert_eq!(validated.credentials, new);
        assert_eq!(store.read(&identity()).unwrap().unwrap().credentials, new);
    }

    #[tokio::test]
    async fn a_login_claude_code_holds_or_might_hold_is_never_used_up() {
        for live_holds in [Some(true), None] {
            let old = credentials("a-old", "r-old", 1.0);
            let store = Arc::new(FakeStore {
                live_holds,
                ..FakeStore::with(old.clone())
            });
            let network = Arc::new(ScriptedNetwork {
                refreshes: Mutex::new(VecDeque::new()),
                usages: Mutex::new(VecDeque::from([Err(UsageFetchError::Http {
                    status: 401,
                    retry_after_s: None,
                })])),
                calls: Mutex::new(Vec::new()),
            });
            let coordinator = coordinator(store, Arc::clone(&network));

            let ready = coordinator
                .freshen_for_activation(&identity())
                .await
                .unwrap();
            assert_eq!(ready.credentials, old);
            assert_eq!(
                coordinator
                    .fetch_inactive_usage(&identity())
                    .await
                    .unwrap_err(),
                RefreshCoordinatorError::RefreshFailed(Some(RefreshError::Transient))
            );
            assert_eq!(*network.calls.lock().unwrap(), vec!["usage:a-old"]);
        }
    }

    #[tokio::test]
    async fn persistence_failure_is_not_reported_as_healthy_usage() {
        let old = credentials("a-old", "r-old", 1.0);
        let new = credentials("a-new", "r-new", 9_999_999.0);
        let store = Arc::new(FakeStore::with(old.clone()));
        *store.fail_write.lock().unwrap() = true;
        let network = Arc::new(ScriptedNetwork {
            refreshes: Mutex::new(VecDeque::from([RefreshOutcome {
                credentials: Some(new.clone()),
                error: None,
                token_account: None,
            }])),
            usages: Mutex::new(VecDeque::from([Err(UsageFetchError::Http {
                status: 401,
                retry_after_s: None,
            })])),
            calls: Mutex::new(Vec::new()),
        });

        let error = coordinator(Arc::clone(&store), network)
            .fetch_inactive_usage(&identity())
            .await
            .unwrap_err();
        assert_eq!(
            error,
            RefreshCoordinatorError::PersistenceFailed("disk full".to_string())
        );
        assert_eq!(
            *store.stashed.lock().unwrap(),
            Some((old, new)),
            "the only copy of the new login must be kept aside"
        );
    }

    #[tokio::test]
    async fn invalid_grant_quarantines_only_the_still_current_generation() {
        let old = credentials("a-old", "r-old", 1.0);
        let store = Arc::new(FakeStore::with(old));
        let network = Arc::new(ScriptedNetwork {
            refreshes: Mutex::new(VecDeque::from([RefreshOutcome {
                credentials: None,
                error: Some(RefreshError::InvalidGrant),
                token_account: None,
            }])),
            usages: Mutex::new(VecDeque::new()),
            calls: Mutex::new(Vec::new()),
        });

        assert_eq!(
            coordinator(Arc::clone(&store), network)
                .freshen_for_activation(&identity())
                .await
                .unwrap_err(),
            RefreshCoordinatorError::ReloginRequired
        );
        let current = store.read(&identity()).unwrap().unwrap();
        assert!(store
            .is_rejected(&identity(), &current.credentials)
            .unwrap());
    }

    #[tokio::test]
    async fn usage_401_refreshes_persists_and_retries_once() {
        let old = credentials("a-old", "r-old", 9_999_999.0);
        let new = credentials("a-new", "r-new", 9_999_999.0);
        let store = Arc::new(FakeStore::with(old));
        let network = Arc::new(ScriptedNetwork {
            refreshes: Mutex::new(VecDeque::from([RefreshOutcome {
                credentials: Some(new.clone()),
                error: None,
                token_account: None,
            }])),
            usages: Mutex::new(VecDeque::from([
                Err(UsageFetchError::Http {
                    status: 401,
                    retry_after_s: None,
                }),
                Ok(json!({"seven_day":{"utilization":20.0}})),
            ])),
            calls: Mutex::new(Vec::new()),
        });

        let usage = coordinator(Arc::clone(&store), network)
            .fetch_inactive_usage(&identity())
            .await
            .unwrap();
        assert_eq!(usage.seven_day.unwrap().pct, 20.0);
        assert_eq!(store.read(&identity()).unwrap().unwrap().credentials, new);
    }

    #[tokio::test]
    async fn competing_rotation_wins_and_stale_successor_never_overwrites_it() {
        let old = credentials("a-old", "r-old", 1.0);
        let stale_successor = credentials("a-stale", "r-stale", 9_999_999.0);
        let winner = credentials("a-winner", "r-winner", 9_999_999.0);
        let store = Arc::new(FakeStore::with(old));
        *store.supersede_before_cas.lock().unwrap() = Some(winner.clone());
        let network = Arc::new(ScriptedNetwork {
            refreshes: Mutex::new(VecDeque::from([RefreshOutcome {
                credentials: Some(stale_successor),
                error: None,
                token_account: None,
            }])),
            usages: Mutex::new(VecDeque::new()),
            calls: Mutex::new(Vec::new()),
        });

        let validated = coordinator(Arc::clone(&store), network)
            .freshen_for_activation(&identity())
            .await
            .unwrap();
        assert_eq!(validated.credentials, winner);
        assert_eq!(
            store.read(&identity()).unwrap().unwrap().credentials,
            validated.credentials
        );
    }

    #[tokio::test]
    async fn missing_or_moved_slot_never_becomes_a_successful_validation() {
        let store = Arc::new(FakeStore::default());
        let network = Arc::new(ScriptedNetwork {
            refreshes: Mutex::new(VecDeque::new()),
            usages: Mutex::new(VecDeque::new()),
            calls: Mutex::new(Vec::new()),
        });
        assert_eq!(
            coordinator(store, network)
                .freshen_for_activation(&identity())
                .await
                .unwrap_err(),
            RefreshCoordinatorError::Missing
        );
    }

    #[tokio::test]
    async fn local_expiry_is_refresh_needed_not_quarantine_evidence() {
        let old = credentials("a-old", "r-old", 1.0);
        let store = Arc::new(FakeStore::with(old));
        let network = Arc::new(ScriptedNetwork {
            refreshes: Mutex::new(VecDeque::from([RefreshOutcome {
                credentials: None,
                error: Some(RefreshError::Transient),
                token_account: None,
            }])),
            usages: Mutex::new(VecDeque::new()),
            calls: Mutex::new(Vec::new()),
        });
        assert_eq!(
            coordinator(Arc::clone(&store), network)
                .freshen_for_activation(&identity())
                .await
                .unwrap_err(),
            RefreshCoordinatorError::RefreshFailed(Some(RefreshError::Transient))
        );
        let current = store.read(&identity()).unwrap().unwrap();
        assert!(!store
            .is_rejected(&identity(), &current.credentials)
            .unwrap());
    }

    #[tokio::test]
    async fn lease_failure_stops_before_read_or_network() {
        let store = Arc::new(FakeStore::with(credentials("a", "r", 1.0)));
        let network = Arc::new(ScriptedNetwork {
            refreshes: Mutex::new(VecDeque::new()),
            usages: Mutex::new(VecDeque::new()),
            calls: Mutex::new(Vec::new()),
        });
        let coordinator = RefreshCoordinator::new(
            network,
            store,
            Arc::new(FailedLease),
            Arc::new(FixedClock(10_000.0)),
        );
        assert_eq!(
            coordinator
                .freshen_for_activation(&identity())
                .await
                .unwrap_err(),
            RefreshCoordinatorError::Lease("busy".to_string())
        );
    }

    #[tokio::test]
    async fn managed_api_key_is_validated_without_oauth_network_io() {
        let api_key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz".to_string();
        let store = Arc::new(FakeStore::with(api_key.clone()));
        let network = Arc::new(ScriptedNetwork {
            refreshes: Mutex::new(VecDeque::new()),
            usages: Mutex::new(VecDeque::new()),
            calls: Mutex::new(Vec::new()),
        });

        let validated = coordinator(store, Arc::clone(&network))
            .freshen_for_activation(&identity())
            .await
            .unwrap();

        assert_eq!(validated.credentials, api_key);
        assert!(network.calls.lock().unwrap().is_empty());
    }
}
