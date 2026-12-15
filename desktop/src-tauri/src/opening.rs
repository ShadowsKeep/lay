//! Opening lay's page only once its server answers.
//!
//! lay prints its ready line as soon as it listens, but on a large project it can then be busy for many seconds
//! before it serves a single page. A window sent there at once keeps showing the old start page, which looks like
//! nothing is happening, and if the project is opened again meanwhile the window lands on the browser's own
//! "refused to connect" page. So the window stays on the start page (with a loader) until the server answers.

use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::thread::sleep;
use std::time::{Duration, Instant};

/// How often `keep_waiting` is asked, and how long to rest after a refused or dropped connection.
const TICK: Duration = Duration::from_millis(250);
/// Connecting to this computer is instant, or refused.
const CONNECT: Duration = Duration::from_millis(500);

/// What waiting for the server came to.
#[derive(Debug, PartialEq)]
pub enum Wait {
    /// The server answered an HTTP request: its page can be opened.
    Answered,
    /// `keep_waiting` said no: the server was stopped or replaced meanwhile.
    Stopped,
    /// The time ran out with no answer.
    TimedOut,
}

/// Waits until the server on this computer's `port` answers an HTTP request, for at most `limit`.
/// `keep_waiting` is asked about four times a second and ends the wait when it says no.
pub fn wait_for_answer(port: u16, limit: Duration, mut keep_waiting: impl FnMut() -> bool) -> Wait {
    let until = Instant::now() + limit;
    loop {
        if !keep_waiting() {
            return Wait::Stopped;
        }
        if Instant::now() >= until {
            return Wait::TimedOut;
        }
        match ask(port, until, &mut keep_waiting) {
            Some(outcome) => return outcome,
            // refused, dropped or not HTTP: the server may not be up yet, or may be another program's
            None => sleep(TICK),
        }
    }
}

/// One connection: sends the request and waits on it, so that a busy server is asked once and not over and over.
/// None: try again on a new connection.
fn ask(port: u16, until: Instant, keep_waiting: &mut impl FnMut() -> bool) -> Option<Wait> {
    let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), CONNECT).ok()?;
    stream.set_read_timeout(Some(TICK)).ok()?;
    // The Host header is lay's own address: lay refuses any other.
    let request = format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).ok()?;
    let mut head = [0u8; 5];
    let mut got = 0;
    while got < head.len() {
        match stream.read(&mut head[got..]) {
            Ok(0) => return None,
            Ok(n) => got += n,
            // a read that timed out says "still busy" (WouldBlock elsewhere, TimedOut on Windows)
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                if !keep_waiting() {
                    return Some(Wait::Stopped);
                }
                if Instant::now() >= until {
                    return Some(Wait::TimedOut);
                }
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
    (&head == b"HTTP/").then_some(Wait::Answered)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread::{self, sleep, JoinHandle};
    use std::time::Instant;

    const OK: &str = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n";
    /// A reply that never comes within a test's time.
    const NEVER: Duration = Duration::from_secs(30);

    /// A server on a free port that takes one connection, waits `delay`, then sends `reply`. The thread returns
    /// what it was asked.
    fn server(reply: &'static str, delay: Duration) -> (u16, JoinHandle<String>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        (port, answer_one(listener, reply, delay))
    }

    fn answer_one(listener: TcpListener, reply: &'static str, delay: Duration) -> JoinHandle<String> {
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut asked = [0u8; 1024];
            let n = stream.read(&mut asked).unwrap_or(0);
            sleep(delay);
            let _ = stream.write_all(reply.as_bytes());
            String::from_utf8_lossy(&asked[..n]).into_owned()
        })
    }

    #[test]
    fn answered_once_the_server_replies_even_when_it_is_slow() {
        let (port, _server) = server(OK, Duration::from_millis(900));
        let started = Instant::now();
        assert_eq!(wait_for_answer(port, Duration::from_secs(10), || true), Wait::Answered);
        assert!(started.elapsed() >= Duration::from_millis(800), "did not wait for the reply");
    }

    #[test]
    fn asks_the_way_lay_is_asked_for_a_page() {
        let (port, server) = server(OK, Duration::ZERO);
        assert_eq!(wait_for_answer(port, Duration::from_secs(10), || true), Wait::Answered);
        let asked = server.join().unwrap();
        // lay refuses a Host header that is not its own address, so a wrong one would never be answered
        assert!(asked.starts_with("GET / HTTP/1.1\r\n"), "{asked}");
        assert!(asked.contains(&format!("Host: 127.0.0.1:{port}\r\n")), "{asked}");
    }

    #[test]
    fn waits_for_a_server_that_is_not_listening_yet() {
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        let later = thread::spawn(move || {
            sleep(Duration::from_millis(700));
            answer_one(TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap(), OK, Duration::ZERO).join().unwrap()
        });
        assert_eq!(wait_for_answer(port, Duration::from_secs(10), || true), Wait::Answered);
        later.join().unwrap();
    }

    #[test]
    fn stops_when_told_to() {
        let (port, _server) = server(OK, NEVER);
        let mut asked = 0;
        let started = Instant::now();
        let outcome = wait_for_answer(port, Duration::from_secs(60), || {
            asked += 1;
            asked <= 3
        });
        assert_eq!(outcome, Wait::Stopped);
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn gives_up_after_the_limit() {
        let (port, _server) = server(OK, NEVER);
        let started = Instant::now();
        assert_eq!(wait_for_answer(port, Duration::from_millis(900), || true), Wait::TimedOut);
        assert!(started.elapsed() >= Duration::from_millis(800) && started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_reply_that_is_not_http_is_not_an_answer() {
        // another program may hold the port
        let (port, _server) = server("SSH-2.0-OpenSSH_9.9\r\n", Duration::ZERO);
        assert_eq!(wait_for_answer(port, Duration::from_millis(900), || true), Wait::TimedOut);
    }

    #[test]
    fn nothing_listening_is_waited_out_not_reported_as_an_answer() {
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        assert_eq!(wait_for_answer(port, Duration::from_millis(700), || true), Wait::TimedOut);
    }
}
