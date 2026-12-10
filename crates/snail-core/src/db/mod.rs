//! SQLite access.
//!
//! All writes go through one dedicated writer thread, so sync batches never contend with each
//! other for the write lock. User actions are queued with [`Priority::High`] and jump ahead of
//! background sync batches. Reads use a small pool of read-only connections on blocking threads,
//! so a long search never freezes the thread list. Nothing here blocks the async runtime.

mod migrations;

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

use rusqlite::{Connection, OpenFlags};
use tokio::sync::oneshot;

use crate::error::{Error, Result};

const READERS: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Priority {
    /// Something the user is waiting for (an action, a settings change).
    High,
    /// Background sync work.
    Low,
}

type Job = Box<dyn FnOnce(&mut Connection) + Send>;

#[derive(Default)]
struct WriteQueue {
    high: VecDeque<Job>,
    low: VecDeque<Job>,
    closed: bool,
}

struct Inner {
    path: PathBuf,
    queue: Mutex<WriteQueue>,
    queue_cv: Condvar,
    readers: Mutex<Vec<Connection>>,
    readers_cv: Condvar,
}

/// Cheap to clone handle to the database.
#[derive(Clone)]
pub struct Db {
    inner: Arc<Inner>,
}

impl Db {
    /// Opens (creating if needed) the database, runs migrations and starts the writer thread.
    pub fn open(path: &Path) -> Result<Self> {
        let mut writer = open_connection(path, false)?;
        migrations::run(&mut writer)?;

        let mut readers = Vec::with_capacity(READERS);
        for _ in 0..READERS {
            readers.push(open_connection(path, true)?);
        }

        let inner = Arc::new(Inner {
            path: path.to_path_buf(),
            queue: Mutex::new(WriteQueue::default()),
            queue_cv: Condvar::new(),
            readers: Mutex::new(readers),
            readers_cv: Condvar::new(),
        });

        let thread_inner = Arc::clone(&inner);
        std::thread::Builder::new()
            .name("snail-db-writer".into())
            .spawn(move || writer_loop(thread_inner, writer))
            .map_err(Error::Io)?;

        Ok(Self { inner })
    }

    /// An in-memory-like database in a temporary file, for tests.
    #[cfg(test)]
    pub fn open_temp() -> (Self, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tempdir");
        let db = Self::open(&dir.path().join("test.db")).expect("open db");
        (db, dir)
    }

    pub fn path(&self) -> &Path {
        &self.inner.path
    }

    /// Runs `f` inside one write transaction on the writer thread.
    pub async fn write<T, F>(&self, priority: Priority, f: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T> + Send + 'static,
    {
        let (tx, rx) = oneshot::channel();
        self.enqueue(priority, move |conn| {
            let _ = tx.send(run_in_transaction(conn, f));
        })?;
        rx.await.map_err(|_| Error::Other("database writer stopped".into()))?
    }

    /// Blocking variant of [`Self::write`] for non-async callers (tests, the CLI's setup code).
    pub fn write_blocking<T, F>(&self, priority: Priority, f: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T> + Send + 'static,
    {
        let (tx, rx) = std::sync::mpsc::channel();
        self.enqueue(priority, move |conn| {
            let _ = tx.send(run_in_transaction(conn, f));
        })?;
        rx.recv().map_err(|_| Error::Other("database writer stopped".into()))?
    }

    /// Runs `f` with a pooled read-only connection on a blocking thread.
    pub async fn read<T, F>(&self, f: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T> + Send + 'static,
    {
        let inner = Arc::clone(&self.inner);
        tokio::task::spawn_blocking(move || read_with(&inner, f)).await?
    }

    pub fn read_blocking<T, F>(&self, f: F) -> Result<T>
    where
        F: FnOnce(&Connection) -> Result<T>,
    {
        read_with(&self.inner, f)
    }

    fn enqueue(&self, priority: Priority, job: impl FnOnce(&mut Connection) + Send + 'static) -> Result<()> {
        let mut q = self.inner.queue.lock().expect("db queue poisoned");
        if q.closed {
            return Err(Error::Other("database is closed".into()));
        }
        match priority {
            Priority::High => q.high.push_back(Box::new(job)),
            Priority::Low => q.low.push_back(Box::new(job)),
        }
        drop(q);
        self.inner.queue_cv.notify_one();
        Ok(())
    }

    /// Stops accepting writes; queued writes still run. Used on app exit.
    pub fn close(&self) {
        let mut q = self.inner.queue.lock().expect("db queue poisoned");
        q.closed = true;
        drop(q);
        self.inner.queue_cv.notify_all();
    }
}

fn run_in_transaction<T>(conn: &mut Connection, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let value = f(&tx)?;
    tx.commit()?;
    Ok(value)
}

fn read_with<T>(inner: &Inner, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    let conn = {
        let mut pool = inner.readers.lock().expect("reader pool poisoned");
        loop {
            if let Some(c) = pool.pop() {
                break c;
            }
            pool = inner.readers_cv.wait(pool).expect("reader pool poisoned");
        }
    };
    // Return the connection to the pool even if `f` panics.
    struct Guard<'a> {
        inner: &'a Inner,
        conn: Option<Connection>,
    }
    impl Drop for Guard<'_> {
        fn drop(&mut self) {
            if let Some(c) = self.conn.take() {
                self.inner.readers.lock().expect("reader pool poisoned").push(c);
                self.inner.readers_cv.notify_one();
            }
        }
    }
    let guard = Guard { inner, conn: Some(conn) };
    f(guard.conn.as_ref().expect("connection present"))
}

fn writer_loop(inner: Arc<Inner>, mut conn: Connection) {
    loop {
        let job = {
            let mut q = inner.queue.lock().expect("db queue poisoned");
            loop {
                if let Some(job) = q.high.pop_front() {
                    break Some(job);
                }
                if let Some(job) = q.low.pop_front() {
                    break Some(job);
                }
                if q.closed {
                    break None;
                }
                q = inner.queue_cv.wait(q).expect("db queue poisoned");
            }
        };
        match job {
            Some(job) => job(&mut conn),
            None => break,
        }
    }
    let _ = conn.execute_batch("PRAGMA optimize;");
}

fn open_connection(path: &Path, read_only: bool) -> Result<Connection> {
    let flags = if read_only {
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX | OpenFlags::SQLITE_OPEN_URI
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_URI
    };
    let conn = Connection::open_with_flags(path, flags)?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    if !read_only {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;",
        )?;
    }
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -16000;",
    )?;
    Ok(conn)
}

/// Current time as unix seconds.
pub fn now_ts() -> i64 {
    jiff::Timestamp::now().as_second()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "multi_thread")]
    async fn writes_are_visible_to_readers() {
        let (db, _dir) = Db::open_temp();
        db.write(Priority::Low, |c| {
            c.execute("INSERT INTO settings(key, value) VALUES ('a', '1')", [])?;
            Ok(())
        })
        .await
        .unwrap();
        let v: String = db
            .read(|c| Ok(c.query_row("SELECT value FROM settings WHERE key = 'a'", [], |r| r.get(0))?))
            .await
            .unwrap();
        assert_eq!(v, "1");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn failed_write_rolls_back() {
        let (db, _dir) = Db::open_temp();
        let res: Result<()> = db
            .write(Priority::High, |c| {
                c.execute("INSERT INTO settings(key, value) VALUES ('b', '1')", [])?;
                Err(Error::Invalid("boom".into()))
            })
            .await;
        assert!(res.is_err());
        let n: i64 = db
            .read(|c| Ok(c.query_row("SELECT COUNT(*) FROM settings WHERE key = 'b'", [], |r| r.get(0))?))
            .await
            .unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn fts5_is_available() {
        let (db, _dir) = Db::open_temp();
        db.read_blocking(|c| {
            let n: i64 = c.query_row("SELECT COUNT(*) FROM message_fts", [], |r| r.get(0))?;
            assert_eq!(n, 0);
            Ok(())
        })
        .unwrap();
    }
}
