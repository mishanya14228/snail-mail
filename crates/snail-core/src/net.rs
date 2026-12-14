//! TCP + TLS connections for IMAP, using the operating system's certificate trust store.

use std::pin::Pin;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::task::{Context, Poll};
use std::time::Duration;

use rustls::pki_types::ServerName;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio::time::Sleep;
use tokio_rustls::client::TlsStream;

use crate::error::{Error, Result};
use crate::models::Security;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

fn tls_connector() -> Result<TlsConnector> {
    static CONFIG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    if let Some(cfg) = CONFIG.get() {
        return Ok(TlsConnector::from(Arc::clone(cfg)));
    }
    crate::install_crypto_provider();
    use rustls_platform_verifier::ConfigVerifierExt;
    let config = rustls::ClientConfig::with_platform_verifier()
        .map_err(|e| Error::Other(format!("TLS setup failed: {e}")))?;
    let cfg = CONFIG.get_or_init(|| Arc::new(config));
    Ok(TlsConnector::from(Arc::clone(cfg)))
}

/// A read or write that makes no progress for this long fails: the server or the network went
/// away without closing the connection (Wi-Fi changed, the Mac slept), and waiting longer would
/// stall the account's sync for good.
pub const STALL_TIMEOUT: Duration = Duration::from_secs(90);

/// TCP keepalive: probe a quiet connection after a minute, give up after four missed probes.
const KEEPALIVE_AFTER: Duration = Duration::from_secs(60);
const KEEPALIVE_EVERY: Duration = Duration::from_secs(15);
const KEEPALIVE_PROBES: u32 = 4;

/// Turns the stall timeout off while IDLE waits for the server to push something, which
/// legitimately takes many minutes. Shared with the stream it came from.
#[derive(Debug, Clone, Default)]
pub struct StallGuard(Arc<AtomicBool>);

impl StallGuard {
    pub fn pause(&self, paused: bool) {
        self.0.store(paused, Ordering::Relaxed);
    }

    fn paused(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

#[derive(Debug)]
enum Inner {
    Plain(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

/// A connection that is either plain (local test servers only) or TLS, and that fails reads and
/// writes stuck for longer than [`STALL_TIMEOUT`].
#[derive(Debug)]
pub struct MailStream {
    inner: Inner,
    stall: StallGuard,
    read_timer: Option<Pin<Box<Sleep>>>,
    write_timer: Option<Pin<Box<Sleep>>>,
}

impl MailStream {
    fn new(inner: Inner) -> Self {
        Self { inner, stall: StallGuard::default(), read_timer: None, write_timer: None }
    }

    pub fn stall_guard(&self) -> StallGuard {
        self.stall.clone()
    }
}

/// Passes `r` through, failing with `TimedOut` once the operation has been pending for
/// [`STALL_TIMEOUT`] since it last made progress.
fn watch_stall<T>(
    timer: &mut Option<Pin<Box<Sleep>>>,
    stall: &StallGuard,
    cx: &mut Context<'_>,
    r: Poll<std::io::Result<T>>,
) -> Poll<std::io::Result<T>> {
    if r.is_ready() || stall.paused() {
        *timer = None;
        return r;
    }
    let t = timer.get_or_insert_with(|| Box::pin(tokio::time::sleep(STALL_TIMEOUT)));
    if t.as_mut().poll(cx).is_ready() {
        *timer = None;
        return Poll::Ready(Err(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            "the mail server stopped responding",
        )));
    }
    Poll::Pending
}

impl AsyncRead for MailStream {
    fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        let this = self.get_mut();
        let r = match &mut this.inner {
            Inner::Plain(s) => Pin::new(s).poll_read(cx, buf),
            Inner::Tls(s) => Pin::new(s.as_mut()).poll_read(cx, buf),
        };
        watch_stall(&mut this.read_timer, &this.stall, cx, r)
    }
}

impl AsyncWrite for MailStream {
    fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        let this = self.get_mut();
        let r = match &mut this.inner {
            Inner::Plain(s) => Pin::new(s).poll_write(cx, buf),
            Inner::Tls(s) => Pin::new(s.as_mut()).poll_write(cx, buf),
        };
        if r.is_ready() {
            // A new command starts here: a read timer left by an abandoned read must not count
            // against its reply.
            this.read_timer = None;
        }
        watch_stall(&mut this.write_timer, &this.stall, cx, r)
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        let this = self.get_mut();
        let r = match &mut this.inner {
            Inner::Plain(s) => Pin::new(s).poll_flush(cx),
            Inner::Tls(s) => Pin::new(s.as_mut()).poll_flush(cx),
        };
        watch_stall(&mut this.write_timer, &this.stall, cx, r)
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match &mut self.get_mut().inner {
            Inner::Plain(s) => Pin::new(s).poll_shutdown(cx),
            Inner::Tls(s) => Pin::new(s.as_mut()).poll_shutdown(cx),
        }
    }
}

async fn tcp(host: &str, port: u16) -> Result<TcpStream> {
    let stream = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((host, port)))
        .await
        .map_err(|_| Error::Connect { host: host.into(), message: "timed out".into() })?
        .map_err(|e| Error::Connect { host: host.into(), message: e.to_string() })?;
    let _ = stream.set_nodelay(true);
    let keepalive = socket2::TcpKeepalive::new()
        .with_time(KEEPALIVE_AFTER)
        .with_interval(KEEPALIVE_EVERY)
        .with_retries(KEEPALIVE_PROBES);
    if let Err(e) = socket2::SockRef::from(&stream).set_tcp_keepalive(&keepalive) {
        tracing::debug!("could not turn on TCP keepalive: {e}");
    }
    Ok(stream)
}

async fn upgrade(host: &str, stream: TcpStream) -> Result<MailStream> {
    let name = ServerName::try_from(host.to_string())
        .map_err(|_| Error::Invalid(format!("invalid server name '{host}'")))?;
    let tls = tokio::time::timeout(CONNECT_TIMEOUT, tls_connector()?.connect(name, stream))
        .await
        .map_err(|_| Error::Connect { host: host.into(), message: "TLS handshake timed out".into() })?
        .map_err(|e| Error::Connect { host: host.into(), message: format!("TLS: {e}") })?;
    Ok(MailStream::new(Inner::Tls(Box::new(tls))))
}

/// Opens an IMAP connection. For STARTTLS the greeting and the upgrade happen here, so the
/// returned stream is ready for authentication and `greeting_consumed` is true.
pub async fn connect_imap(host: &str, port: u16, security: Security) -> Result<(MailStream, bool)> {
    let stream = tcp(host, port).await?;
    match security {
        Security::Tls => Ok((upgrade(host, stream).await?, false)),
        Security::None => Ok((MailStream::new(Inner::Plain(stream)), false)),
        Security::Starttls => {
            let mut reader = BufReader::new(stream);
            let mut line = String::new();
            read_line(&mut reader, &mut line, host).await?;
            if !line.starts_with("* OK") && !line.starts_with("* PREAUTH") {
                return Err(Error::Connect { host: host.into(), message: format!("unexpected greeting: {}", line.trim()) });
            }
            reader.get_mut().write_all(b"s0 STARTTLS\r\n").await?;
            loop {
                line.clear();
                read_line(&mut reader, &mut line, host).await?;
                if line.starts_with("s0 ") {
                    if line.starts_with("s0 OK") {
                        break;
                    }
                    return Err(Error::Connect {
                        host: host.into(),
                        message: format!("server refused STARTTLS: {}", line.trim()),
                    });
                }
            }
            Ok((upgrade(host, reader.into_inner()).await?, true))
        }
    }
}

async fn read_line(reader: &mut BufReader<TcpStream>, line: &mut String, host: &str) -> Result<()> {
    let n = tokio::time::timeout(CONNECT_TIMEOUT, reader.read_line(line))
        .await
        .map_err(|_| Error::Connect { host: host.into(), message: "server did not respond".into() })??;
    if n == 0 {
        return Err(Error::Connect { host: host.into(), message: "connection closed".into() });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    /// A server that accepts the connection and then never says anything.
    async fn silent_server() -> (MailStream, TcpStream) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (client, server) = tokio::join!(connect_imap("127.0.0.1", port, Security::None), listener.accept());
        (client.unwrap().0, server.unwrap().0)
    }

    #[tokio::test]
    async fn a_silent_server_fails_the_read_instead_of_hanging() {
        let (mut stream, _server) = silent_server().await;
        tokio::time::pause();
        let mut buf = [0u8; 16];
        let err = stream.read(&mut buf).await.unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
    }

    #[tokio::test]
    async fn idle_can_wait_longer_than_the_stall_timeout() {
        let (mut stream, _server) = silent_server().await;
        stream.stall_guard().pause(true);
        tokio::time::pause();
        let mut buf = [0u8; 16];
        let r = tokio::time::timeout(STALL_TIMEOUT * 3, stream.read(&mut buf)).await;
        assert!(r.is_err(), "the read should still be waiting, got {r:?}");
    }

    #[tokio::test]
    async fn data_that_keeps_arriving_is_not_a_stall() {
        use std::sync::atomic::AtomicUsize;
        use tokio::io::AsyncWriteExt;
        let (mut stream, mut server) = silent_server().await;
        tokio::time::pause();
        let received = Arc::new(AtomicUsize::new(0));
        let feeder = {
            let received = Arc::clone(&received);
            tokio::spawn(async move {
                for round in 1..=4 {
                    tokio::time::sleep(STALL_TIMEOUT * 2 / 3).await;
                    server.write_all(b"* x\r\n").await.unwrap();
                    // Stay busy until the bytes arrive, so the paused clock cannot jump ahead
                    // while they are on their way through the real socket.
                    while received.load(Ordering::SeqCst) < round {
                        tokio::task::yield_now().await;
                    }
                }
                server
            })
        };
        let mut buf = [0u8; 16];
        for _ in 0..4 {
            assert!(stream.read(&mut buf).await.unwrap() > 0);
            received.fetch_add(1, Ordering::SeqCst);
        }
        let _server = feeder.await.unwrap();
    }
}
