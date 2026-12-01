//! One run at a time: a file lock beside the database, held for the whole
//! run, so the daily timer and a refresh from the web app never brief the
//! same window twice.

use std::{
    ffi::OsString,
    fs::{File, OpenOptions, TryLockError},
    path::PathBuf,
};

use super::store::Store;
use crate::prelude::*;

/// The run lock, held until dropped.
#[derive(Debug)]
pub(crate) struct RunLock {
    /// The locked file; closing it releases the lock.
    _file: File,
}

impl RunLock {
    /// Takes the lock beside the database at `database`, or answers [`None`]
    /// when another run holds it.
    ///
    /// # Errors
    ///
    /// Returns an [`Error`] if the lock file cannot be opened or locked.
    pub(crate) fn try_take(database: Option<PathBuf>) -> Result<Option<Self>> {
        let file = Self::open(database)?;
        match file.try_lock() {
            Ok(()) => Ok(Some(Self { _file: file })),
            Err(TryLockError::WouldBlock) => Ok(None),
            Err(TryLockError::Error(error)) => Err(error.into()),
        }
    }

    /// Takes the lock, waiting for a run that holds it to finish.
    ///
    /// # Errors
    ///
    /// Returns an [`Error`] if the lock file cannot be opened or locked.
    pub(crate) fn take(database: Option<PathBuf>) -> Result<Self> {
        if let Some(lock) = Self::try_take(database.clone())? {
            return Ok(lock);
        }
        tracing::info!("Another run is going: waiting for it to finish");
        let file = Self::open(database)?;
        file.lock()?;
        Ok(Self { _file: file })
    }

    /// Opens `<database>.lock`, creating it and its folder as needed.
    fn open(database: Option<PathBuf>) -> Result<File> {
        let database = Store::path(database)?;
        if let Some(dir) = database.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut path = OsString::from(database);
        path.push(".lock");
        Ok(OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A database path no other test uses.
    fn database(name: &str) -> PathBuf {
        std::env::temp_dir()
            .join(format!("skimmer-test-{}", std::process::id()))
            .join(format!("{name}.db"))
    }

    #[test]
    fn a_second_run_waits_for_the_first() {
        let db = database("lock");
        let first = RunLock::try_take(Some(db.clone())).unwrap();
        assert!(first.is_some());
        assert!(RunLock::try_take(Some(db.clone())).unwrap().is_none());
        drop(first);
        assert!(RunLock::try_take(Some(db)).unwrap().is_some());
    }
}
