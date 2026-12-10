//! TCP + TLS connections for IMAP, using the operating system's certificate trust store.

use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::task::{Context, Poll};
use std::time::Duration;

use rustls::pki_types::ServerName;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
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

/// A connection that is either plain (local test servers only) or TLS.
#[derive(Debug)]
pub enum MailStream {
    Plain(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

impl AsyncRead for MailStream {
    fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            MailStream::Plain(s) => Pin::new(s).poll_read(cx, buf),
            MailStream::Tls(s) => Pin::new(s.as_mut()).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for MailStream {
    fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            MailStream::Plain(s) => Pin::new(s).poll_write(cx, buf),
            MailStream::Tls(s) => Pin::new(s.as_mut()).poll_write(cx, buf),
        }
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            MailStream::Plain(s) => Pin::new(s).poll_flush(cx),
            MailStream::Tls(s) => Pin::new(s.as_mut()).poll_flush(cx),
        }
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            MailStream::Plain(s) => Pin::new(s).poll_shutdown(cx),
            MailStream::Tls(s) => Pin::new(s.as_mut()).poll_shutdown(cx),
        }
    }
}

async fn tcp(host: &str, port: u16) -> Result<TcpStream> {
    let stream = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((host, port)))
        .await
        .map_err(|_| Error::Connect { host: host.into(), message: "timed out".into() })?
        .map_err(|e| Error::Connect { host: host.into(), message: e.to_string() })?;
    let _ = stream.set_nodelay(true);
    Ok(stream)
}

async fn upgrade(host: &str, stream: TcpStream) -> Result<MailStream> {
    let name = ServerName::try_from(host.to_string())
        .map_err(|_| Error::Invalid(format!("invalid server name '{host}'")))?;
    let tls = tokio::time::timeout(CONNECT_TIMEOUT, tls_connector()?.connect(name, stream))
        .await
        .map_err(|_| Error::Connect { host: host.into(), message: "TLS handshake timed out".into() })?
        .map_err(|e| Error::Connect { host: host.into(), message: format!("TLS: {e}") })?;
    Ok(MailStream::Tls(Box::new(tls)))
}

/// Opens an IMAP connection. For STARTTLS the greeting and the upgrade happen here, so the
/// returned stream is ready for authentication and `greeting_consumed` is true.
pub async fn connect_imap(host: &str, port: u16, security: Security) -> Result<(MailStream, bool)> {
    let stream = tcp(host, port).await?;
    match security {
        Security::Tls => Ok((upgrade(host, stream).await?, false)),
        Security::None => Ok((MailStream::Plain(stream), false)),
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
